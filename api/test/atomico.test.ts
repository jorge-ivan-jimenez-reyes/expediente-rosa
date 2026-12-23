// PR-08: cada evento de /api/sync se aplica entero o no se aplica, y reenviarlo no
// cambia nada. Valkey real en la DB 7 (se limpia).
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import Valkey from 'iovalkey';
import { inyectar, paciente, estudio, visita, alta, est, vis, act, conOtraLlave, type Ev } from './fallas';

const URL_PRUEBA = process.env.VALKEY_URL_TEST_ATOMICO ?? new URL('/7', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
if (!/^rediss?:\/\/[^/?#]+\/7$/.test(URL_PRUEBA)) throw new Error('estas pruebas limpian la base: la URL debe terminar en /7'); // nunca borrar la DB de la demo
process.env.VALKEY_URL = URL_PRUEBA;
delete process.env.CLAVE_DATOS; // en claro: así dos corridas se pueden comparar byte por byte

const { default: app, valkey, cerrar, preparar } = await import('../src/index');
const { comoRol } = await import('./ayuda');
const coord = comoRol(app, valkey, 'coordinacion'), patologa = comoRol(app, valkey, 'patologia');
const otro = new Valkey(URL_PRUEBA); // segunda conexión, sin las fallas inyectadas

// Reloj fijo: dos corridas del mismo caso dejan las mismas fechas.
vi.setSystemTime(new Date(process.env.RELOJ || '2026-12-01T18:00:00Z'));
vi.spyOn(console, 'error').mockImplementation(() => {}); // los 500 de las caídas inyectadas

const mandar = (eventos: object[]) => coord.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispositivo: 'tel-1', eventos }) });
async function sync(...eventos: object[]) {
  const r = await mandar(eventos);
  expect(r.status).toBe(200);
  const j = await r.json() as any;
  expect(j.aplicados + j.repetidos).toBe(eventos.length); // lo que el teléfono exige para borrar su cola
  return j;
}
const get = async (ruta: string) => (await coord.request(ruta)).json() as Promise<any>;
const post = (quien: typeof coord, ruta: string, body: object) => quien.request(ruta, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const { enviarOriginal, caerEn, foto, bitacoraDe, vaciar } = inyectar(valkey, otro);
beforeEach(vaciar);
afterAll(async () => { await otro.flushdb(); await otro.quit(); await cerrar(); });

// Un caso por tipo de evento, elegido para que toque todas sus escrituras.
const vecina = paciente({ nombre: 'María Guadalupe', apellidoPaterno: 'Hernández', apellidoMaterno: 'Velázquez', nacimiento: '1979-03-02' });
const suPar = paciente({ nombre: 'Ma. Lupe', apellidoPaterno: 'Hdz', apellidoMaterno: 'Belasquez', nacimiento: '1979-03-02' });
// `aplicados` y `bitacora`: lo que cuenta la respuesta y las entradas con su llave, si no son 1.
const masto = estudio(vecina.id, { nota: 'sin cambios' }), dia = visita(vecina.id), corrige = act(vecina.id, { edad: 46 });
const casos: { nombre: string; antes: Ev[]; ev: Ev; aplicados?: number; bitacora?: number; revisar: () => Promise<void> }[] = [
  {
    nombre: 'alta con posible duplicada', antes: [alta(vecina)], ev: alta(suPar),
    revisar: async () => {
      expect(await otro.zcard('duplicados')).toBe(1);
      expect(await get('/api/jornada/Tuxpan')).toMatchObject({ altas: 2, duplicados: 1 });
    },
  },
  {
    // En laboratorio y además anormal por Bethesda: cola de patología, seguimiento y tablero.
    nombre: 'estudio anormal en laboratorio', antes: [alta(vecina)], ev: est(estudio(vecina.id, { tipo: 'papanicolaou', resultado: 'pendiente', etapa: 'en-laboratorio', clasificacion: 'Bethesda: HSIL' })),
    revisar: async () => {
      expect(await otro.zcard('seguimiento')).toBe(1);
      expect(await otro.zcard('patologia:pendientes')).toBe(1);
      expect(await otro.llen(`paciente:${vecina.id}:estudios`)).toBe(1);
      expect(await get('/api/jornada/Tuxpan')).toMatchObject({ estudios: 1 });
    },
  },
  {
    nombre: 'visita', antes: [alta(vecina)], ev: vis(visita(vecina.id)),
    revisar: async () => { expect(await otro.zcard(`paciente:${vecina.id}:visitas`)).toBe(1); },
  },
  {
    nombre: 'corrección que se aplica', antes: [alta(vecina)], ev: act(vecina.id, { apellidoPaterno: 'Zamora', comunidad: 'Naupan' }),
    revisar: async () => {
      expect(await get(`/api/pacientes/${vecina.id}`)).toMatchObject({ version: 2, apellidoPaterno: 'Zamora' });
      expect((await get('/api/pacientes?comunidad=naupan')).map((p: any) => p.id)).toEqual([vecina.id]);
      expect(await get('/api/pacientes?comunidad=tuxpan')).toEqual([]);
    },
  },
  {
    nombre: 'corrección que choca', antes: [alta(vecina), act(vecina.id, { edad: 46 })], ev: act(vecina.id, { edad: 47 }, 1, 'enf-2'),
    revisar: async () => { expect(await get('/api/conflictos')).toHaveLength(1); },
  },
  ...([
    ['alta', alta(vecina), alta({ ...vecina, nombre: 'Otra' })],
    ['estudio', est(masto), est({ ...masto, resultado: 'anormal', nota: 'masa espiculada' })],
    ['visita', vis(dia), vis({ ...dia, comunidad: 'Naupan' })],
    ['corrección con llave usada', corrige, { ...corrige, actualizacion: { ...(corrige.actualizacion as object), campos: { edad: 50 } } }],
  ] as [string, Ev, Ev][]).map(([nombre, original, ev]) => ({
    nombre: `${nombre}: mismo id, otro contenido`, antes: nombre === 'alta' ? [original] : [alta(vecina), original], ev,
    aplicados: 0, bitacora: original.llave === ev.llave ? 2 : 1,
    revisar: async () => { expect(await get('/api/conflictos')).toMatchObject([{ motivo: 'contenido-distinto' }]); },
  })),
];

describe.each(casos)('caída a la mitad · $nombre', ({ antes, ev, revisar, aplicados = 1, bitacora = 1 }) => {
  const limpia = async () => { await vaciar(); await sync(...antes); await sync(ev); return foto(); };

  it('en cualquier punto de escritura, el reintento deja lo mismo que una corrida limpia', async () => {
    const esperado = await limpia();
    await revisar();
    let n = 1;
    for (; ; n++) {
      await vaciar();
      await sync(...antes);
      const revivir = caerEn(n);
      const r = await mandar([ev]);
      if (!revivir()) break; // ya no hay n-ésima escritura
      expect(r.status, `caída en la escritura ${n}`).toBe(500);
      await sync(ev);
      expect(await foto(), `caída en la escritura ${n}`).toEqual(esperado);
      expect(await bitacoraDe(ev.llave)).toHaveLength(bitacora);
    }
    expect(n).toBeGreaterThan(1);
  });

  it('Valkey aplicó pero la respuesta se perdió y la conexión reenvía el comando', async () => {
    const esperado = await limpia();
    // El cliente de Valkey reenvía solo lo que quedó sin respuesta al reconectar:
    // cada escritura del evento, por turno, llega dos veces.
    let n = 1;
    for (; ; n++) {
      await vaciar();
      await sync(...antes);
      let vistas = 0;
      (valkey as any).sendCommand = (cmd: any, stream: any) => {
        if (!['set', 'eval', 'evalsha'].includes(cmd.name) || ++vistas !== n) return enviarOriginal(cmd, stream);
        (otro as any).call(cmd.name, ...cmd.args).then(() => enviarOriginal(cmd, stream));
        return cmd.promise;
      };
      try { await sync(ev); } finally { (valkey as any).sendCommand = enviarOriginal; }
      if (vistas < n) break;
      expect(await foto(), `escritura ${n} repetida`).toEqual(esperado);
    }
    expect(n).toBeGreaterThan(1);
  });

  it('dos o más peticiones simultáneas con el mismo evento dejan un solo efecto', async () => {
    const esperado = await limpia();
    await vaciar();
    await sync(...antes);
    const rs = await Promise.all(Array.from({ length: 8 }, () => sync(ev)));
    expect(rs.reduce((n, r) => n + r.aplicados, 0)).toBe(aplicados);
    expect(await foto()).toEqual(esperado);
  });
});

describe('reenvío con otra llave', () => {
  it('un alta de una paciente que ya existe no cambia nada, ni después de una corrección', async () => {
    const ev = alta(vecina);
    await sync(ev, act(vecina.id, { nombre: 'Guadalupe', comunidad: 'Naupan' }));
    const antes = await foto();
    expect(await sync(conOtraLlave(ev))).toMatchObject({ aplicados: 0, repetidos: 1 });
    expect(await foto()).toEqual(antes);
    expect(await get(`/api/pacientes/${vecina.id}`)).toMatchObject({ version: 2, nombre: 'Guadalupe' });
  });

  it('un estudio ya visto no se duplica ni vuelve a seguimiento después de atenderse', async () => {
    const e = est(estudio(vecina.id, { clasificacion: 'BI-RADS 4' }));
    await sync(alta(vecina), e);
    await post(coord, `/api/seguimiento/${(e.estudio as any).id}/atendido`, { autor: 'med-1' });
    const antes = await foto();
    expect(await sync(conOtraLlave(e))).toMatchObject({ aplicados: 0, repetidos: 1 });
    expect(await foto()).toEqual(antes);
  });

  it('tampoco si la paciente se fusionó: ni el estudio ni la visita vuelven a la ficha que se cerró', async () => {
    const e = est(estudio(suPar.id, { resultado: 'anormal' })), v = vis(visita(suPar.id)), a = alta(suPar);
    await sync(alta(vecina), a, v, e);
    await post(coord, '/api/duplicados/resolver', { a: vecina.id, b: suPar.id, decision: 'unir', autor: 'coord' });
    const antes = await foto();
    expect(await sync(conOtraLlave(a), conOtraLlave(v), conOtraLlave(e))).toMatchObject({ aplicados: 0, repetidos: 3 });
    expect(await foto()).toEqual(antes);
  });

  it('el mismo evento en paralelo con llaves distintas deja un solo efecto', async () => {
    const e = est(estudio(vecina.id, { resultado: 'anormal' }));
    const rs = await Promise.all(Array.from({ length: 8 }, () => sync(conOtraLlave(alta(vecina)))));
    expect(rs.reduce((n, r) => n + r.aplicados, 0)).toBe(1);
    await Promise.all(Array.from({ length: 8 }, () => sync(conOtraLlave(e))));
    expect(await otro.llen(`paciente:${vecina.id}:estudios`)).toBe(1);
    expect(await otro.xlen('eventos')).toBe(2);
    expect(await get('/api/jornada/Tuxpan')).toMatchObject({ altas: 1, estudios: 1, anormales: 1 });
  });

  it('dos altas de la misma señora a la vez dejan un solo par y lo cuentan una vez', async () => {
    await Promise.all([sync(alta(vecina)), sync(alta(suPar))]);
    expect(await otro.zcard('duplicados')).toBe(1);
    expect(await get('/api/jornada/Tuxpan')).toMatchObject({ altas: 2, duplicados: 1 });
  });
});

describe('id repetido con otro contenido', () => {
  const v1 = async (...eventos: object[]) => (await (await post(coord, '/api/sync', { protocolo: 1, dispositivo: 'tel-1', eventos })).json()).resultados as any[];
  const deciden = (id: string, decision: string) => post(coord, `/api/conflictos/${id}/resolver`, { decision });
  const cambiados: [string, () => [Ev, Ev]][] = [
    ['alta', () => [alta(vecina), alta({ ...vecina, nombre: 'Otra', comunidad: 'Naupan' })]],
    ['estudio', () => { const e = estudio(vecina.id); return [est(e), est({ ...e, resultado: 'anormal', nota: 'masa espiculada' })]; }],
    ['visita', () => { const v = visita(vecina.id); return [vis(v), vis({ ...v, comunidad: 'Naupan' })]; }],
  ];
  it.each(cambiados)('%s: no pisa lo guardado; lo propuesto queda completo en un conflicto, y la bitácora sin datos clínicos', async (tipo, hacer) => {
    const [original, distinto] = hacer();
    if (tipo !== 'alta') await sync(alta(vecina));
    await sync(original);
    const { eventos: _, ...antes } = await foto();
    const [r] = await v1(distinto);
    expect(r).toEqual({ llave: distinto.llave, estado: 'conflicto', conflictoId: expect.any(String) });
    // Reenviar ese contenido, con su llave o con otra, trae el mismo conflicto y no deja nada nuevo.
    const guardado = await foto();
    expect((await v1(distinto, conOtraLlave(distinto))).map((x) => x.conflictoId)).toEqual([r.conflictoId, r.conflictoId]);
    expect(await sync(distinto)).toMatchObject({ aplicados: 0, repetidos: 1 });
    expect(await foto()).toEqual(guardado);
    const { eventos, conflictos: _c, 'conflicto:conflicto-0': _h, ...despues } = guardado;
    const anotado = Object.keys(despues.huellas).filter((k) => k.startsWith('distinto:'));
    expect(anotado).toHaveLength(1);
    delete despues.huellas[anotado[0]];
    expect(despues).toEqual(antes);
    const [cf] = await get('/api/conflictos');
    expect(cf).toMatchObject({ id: r.conflictoId, tipo, motivo: 'contenido-distinto', pacienteId: vecina.id, paciente: { id: vecina.id }, dispositivo: 'tel-1', propuesto: distinto.paciente ?? distinto[tipo] });
    if (tipo === 'alta') {
      expect(cf.campos).toEqual([
        { campo: 'nombre', propuesto: 'Otra', actual: 'María Guadalupe', alRecibir: 'María Guadalupe' },
        { campo: 'comunidad', propuesto: 'Naupan', actual: 'Tuxpan', alRecibir: 'Tuxpan' },
      ]);
    } else {
      expect(cf.campos).toEqual([]);
      expect(cf.actual).toMatchObject(original[tipo] as object);
    }
    const rastro = await bitacoraDe(distinto.llave);
    expect(rastro).toHaveLength(1);
    expect(JSON.stringify(rastro)).not.toMatch(/anormal|espiculada|Otra|Naupan/);
    expect((await get(`/api/bitacora?pacienteId=${vecina.id}`))[0]).toMatchObject({ tipo: 'conflicto', conflictoId: r.conflictoId, dispositivo: 'tel-1' });
    // El original, reenviado, sigue siendo un repetido sin rastro nuevo.
    expect((await v1(conOtraLlave(original)))[0].estado).toBe('repetido');
    expect((await foto()).eventos).toEqual(eventos);
  });

  it('un tercer contenido es otro conflicto', async () => {
    const e = estudio(vecina.id);
    await sync(alta(vecina), est(e));
    const rs = await v1(est({ ...e, nota: 'dos' }), est({ ...e, nota: 'tres' }), est({ ...e, nota: 'dos' }));
    expect(new Set(rs.map((r) => r.conflictoId)).size).toBe(2);
    expect(rs[2].conflictoId).toBe(rs[0].conflictoId);
    expect(await get('/api/conflictos')).toHaveLength(2);
  });

  it('un rastro de antes, que no guardó el contenido, se vuelve conflicto cuando el teléfono lo reenvía', async () => {
    const e = estudio(vecina.id), ev = est({ ...e, nota: 'dos' });
    await sync(alta(vecina), est(e), ev);
    const [cf] = await get('/api/conflictos');
    const campo = Object.keys(await otro.hgetall('huellas')).find((k) => k.startsWith('distinto:'))!;
    await otro.multi().del(`conflicto:${cf.id}`).del('conflictos').hset('huellas', campo, 1).exec();
    const [r] = await v1(ev);
    expect(r.estado).toBe('conflicto');
    expect(await get('/api/conflictos')).toMatchObject([{ id: r.conflictoId, propuesto: { nota: 'dos' } }]);
  });

  it('guardado antes de las huellas: igual es repetido; distinto es conflicto', async () => {
    const e = estudio(vecina.id, { nota: 'uno' }), v = visita(vecina.id);
    await sync(alta(vecina), est(e), vis(v));
    await otro.del('huellas');
    expect((await v1(alta(vecina), est(e), vis(v)).then((rs) => rs.map((r) => r.estado)))).toEqual(['repetido', 'repetido', 'repetido']);
    expect((await v1(alta({ ...vecina, edad: 60 }), est({ ...e, nota: 'dos' }), vis({ ...v, motivo: 'otro' })).then((rs) => rs.map((r) => r.estado)))).toEqual(['conflicto', 'conflicto', 'conflicto']);
  });

  it('aceptar un alta aplica solo lo que se puede corregir y venía distinto', async () => {
    await sync(alta(vecina));
    // Solo cambió algo que no se corrige: coordinación lo ve, y aceptar no toca la ficha.
    const [soloFolio, r] = await v1(alta({ ...vecina, folio: 'F-10' }), alta({ ...vecina, nombre: 'Otra', folio: 'F-9' }));
    expect((await get('/api/conflictos')).find((x: any) => x.id === soloFolio.conflictoId)).toMatchObject({ campos: [], propuesto: { folio: 'F-10' }, actual: { folio: vecina.folio } });
    expect(await (await deciden(soloFolio.conflictoId, 'aceptar')).json()).toEqual({ ok: true });
    expect(await get(`/api/pacientes/${vecina.id}`)).toMatchObject({ folio: vecina.folio, version: 1 });
    await sync(act(vecina.id, { apellidoPaterno: 'Zamora' })); // llegó después del choque: aceptar no lo deshace
    expect(await (await deciden(r.conflictoId, 'aceptar')).json()).toEqual({ ok: true, version: 3 });
    expect(await get(`/api/pacientes/${vecina.id}`)).toMatchObject({ nombre: 'Otra', apellidoPaterno: 'Zamora', folio: vecina.folio, version: 3 });
  });

  it('aceptar un estudio o una visita lo agrega con id nuevo y no toca al que estaba', async () => {
    const e = estudio(vecina.id), v = visita(vecina.id);
    await sync(alta(vecina), est(e), vis(v));
    const [ce, cv] = await v1(est({ ...e, clasificacion: 'BI-RADS 4', nota: 'dos' }), vis({ ...v, motivo: 'otro' }));
    for (const c of [ce, cv]) expect((await deciden(c.conflictoId, 'aceptar')).status).toBe(200);
    const f = await get(`/api/pacientes/${vecina.id}`);
    expect(f.estudios).toMatchObject([e, { ...e, id: ce.conflictoId, clasificacion: 'BI-RADS 4', nota: 'dos' }]);
    expect(f.estudios[0].nota).toBeUndefined();
    expect(f.visitas.map((x: any) => [x.id, x.motivo]).sort()).toEqual([[v.id, undefined], [cv.conflictoId, 'otro']].sort());
    expect((await get('/api/seguimiento')).map((x: any) => x.estudioId)).toEqual([ce.conflictoId]);
    expect((await get('/api/bitacora')).filter((x: any) => x.tipo === 'conflicto-aceptar').map((x: any) => x.pacienteId)).toEqual([vecina.id, vecina.id]);
    // El reenvío sigue diciendo lo mismo, y no lo vuelve a poner en la cola.
    expect((await v1(est({ ...e, clasificacion: 'BI-RADS 4', nota: 'dos' })))[0].conflictoId).toBe(ce.conflictoId);
    expect(await get('/api/conflictos')).toEqual([]);
  });

  it.each(['aceptar', 'rechazar'])('%s conserva lo propuesto, sin fecha de caducidad', async (decision) => {
    const e = estudio(vecina.id);
    await sync(alta(vecina), est(e));
    const [c] = await v1(est({ ...e, nota: 'dos' }));
    expect((await deciden(c.conflictoId, decision)).status).toBe(200);
    expect((await deciden(c.conflictoId, decision)).status).toBe(404);
    expect(await otro.ttl(`conflicto:${c.conflictoId}`)).toBe(-1);
    expect(await otro.hgetall(`conflicto:${c.conflictoId}`)).toMatchObject({ estado: decision, propuesto: expect.stringContaining('dos') });
    expect((await get(`/api/pacientes/${vecina.id}`)).estudios).toHaveLength(decision === 'aceptar' ? 2 : 1);
  });

  // Cada tipo de conflicto y cada decisión: una caída, un comando repetido o dos personas a la vez.
  const montar: [string, () => Ev[]][] = [
    ...cambiados.map(([tipo, hacer]) => [tipo, () => (tipo === 'alta' ? hacer() : [alta(vecina), ...hacer()])] as [string, () => Ev[]]),
    ['correccion', () => [alta(vecina), act(vecina.id, { edad: 46 }), act(vecina.id, { edad: 80 }, 1, 'enf-2')]],
  ];
  const decisiones = montar.flatMap(([tipo, hacer]) => ['aceptar', 'rechazar'].map((decision) => ({ tipo, hacer, decision })));
  // El conflicto resuelto ya no está en la cola: aquí se cambia su id, que es aleatorio, por uno fijo.
  const estado = async (id: string) => {
    const f = JSON.parse(JSON.stringify(await foto()).replaceAll(id, 'conflicto-0'));
    f[`paciente:${vecina.id}:visitas`]?.sort(); // las del mismo día van por id
    for (const tipo of ['estudio', 'visita']) if (f.huellas[`${tipo}:conflicto-0`]) f.huellas[`${tipo}:conflicto-0`] = 'cambia con el id';
    if (f['sync:envio:conflicto:conflicto-0']) f['sync:envio:conflicto:conflicto-0'] = 'cambia con el id';
    return f;
  };
  it.each(decisiones)('$decision un conflicto de $tipo: una caída en cualquier escritura deja todo o nada', async ({ hacer, decision }) => {
    const eventos = hacer();
    const preparado = async () => { await vaciar(); await sync(...eventos); return (await get('/api/conflictos'))[0].id as string; };
    let id = await preparado();
    const nada = await estado(id);
    expect((await deciden(id, decision)).status).toBe(200);
    const todo = await estado(id);
    expect(todo).not.toEqual(nada);
    let n = 1;
    for (; ; n++) {
      id = await preparado();
      const revivir = caerEn(n);
      const r = await deciden(id, decision);
      if (!revivir()) break;
      expect(r.status).toBe(500);
      expect([nada, todo], `caída en la escritura ${n}`).toContainEqual(await estado(id));
      expect([200, 404]).toContain((await deciden(id, decision)).status);
      expect(await estado(id), `caída en la escritura ${n}`).toEqual(todo);
    }
    expect(n).toBeGreaterThan(1);
    // La conexión reenvía el comando ya aplicado: responde 200 y queda un solo efecto.
    id = await preparado();
    let listo = false;
    (valkey as any).sendCommand = (cmd: any, stream: any) => {
      if (listo || cmd.name !== 'eval') return enviarOriginal(cmd, stream);
      listo = true;
      (otro as any).call(cmd.name, ...cmd.args).then(() => enviarOriginal(cmd, stream));
      return cmd.promise;
    };
    try { expect((await deciden(id, decision)).status).toBe(200); } finally { (valkey as any).sendCommand = enviarOriginal; }
    expect(await estado(id)).toEqual(todo);
  });

  it.each(montar)('aceptar y rechazar a la vez un conflicto de %s: vale una sola', async (_, hacer) => {
    await sync(...hacer());
    const [{ id }] = await get('/api/conflictos');
    const antes = await foto();
    const estados = (await Promise.all(['aceptar', 'rechazar', 'aceptar', 'rechazar'].map((d) => deciden(id, d)))).map((r) => r.status);
    const { estado: final } = await otro.hgetall(`conflicto:${id}`);
    for (const [i, d] of ['aceptar', 'rechazar', 'aceptar', 'rechazar'].entries()) if (d !== final) expect(estados[i]).toBe(404);
    expect(estados).toContain(200);
    expect((await get('/api/bitacora')).filter((x: any) => /^conflicto-/.test(x.tipo)).map((x: any) => x.tipo)).toEqual([`conflicto-${final}`]);
    if (final === 'rechazar') expect((await foto())[`paciente:${vecina.id}`]).toEqual(antes[`paciente:${vecina.id}`]);
  });

  it('si Valkey no puede guardar el conflicto, el teléfono conserva el evento', async () => {
    const e = estudio(vecina.id), ev = est({ ...e, nota: 'dos' });
    await sync(alta(vecina), est(e));
    await otro.set('conflictos', 'dañada');
    expect((await v1(ev))[0]).toMatchObject({ estado: 'rechazado', motivo: 'error-interno', reintentable: true });
    expect(await otro.keys('conflicto:*')).toEqual([]);
    expect(await bitacoraDe(ev.llave)).toEqual([]);
    await otro.del('conflictos');
    expect((await v1(ev))[0].estado).toBe('conflicto');
  });

  it('una llave reusada para otra paciente no se traga el alta', async () => {
    const uno = alta(vecina);
    await sync(uno);
    expect(await sync({ ...alta(suPar), llave: uno.llave })).toMatchObject({ aplicados: 1 });
    expect(await otro.scard('pacientes')).toBe(2);
  });
});

describe('conflictos', () => {
  it('si se pierde la respuesta, el reintento vuelve a decir que chocó y no duplica el conflicto', async () => {
    const choca = act(vecina.id, { edad: 47, municipio: 'Tuxpan' }, 1, 'enf-2');
    await sync(alta(vecina), act(vecina.id, { edad: 46 }));
    const primera = await sync(choca), reintento = await sync(choca);
    expect(primera).toMatchObject({ aplicados: 1, conflictos: [{ pacienteId: vecina.id, campos: ['edad', 'municipio'] }] });
    expect(reintento).toMatchObject({ aplicados: 0, repetidos: 1, conflictos: primera.conflictos });
    expect(await get('/api/conflictos')).toHaveLength(1);
  });

  it('otra corrección con la misma llave es otro conflicto, y no borra el aviso de la original', async () => {
    const choca = act(vecina.id, { edad: 47 }, 1, 'enf-2');
    const distinta = { ...choca, actualizacion: { ...(choca.actualizacion as object), campos: { edad: 50 } } };
    await sync(alta(vecina), act(vecina.id, { edad: 46 }), choca);
    await sync(distinta);
    expect(await sync(choca)).toMatchObject({ repetidos: 1, conflictos: [{ pacienteId: vecina.id, campos: ['edad'] }] });
    await sync(distinta);
    expect((await bitacoraDe(choca.llave)).filter((c) => c.includes('conflicto'))).toHaveLength(2);
    expect((await get('/api/conflictos')).map((x: any) => [x.motivo, x.campos[0].propuesto]).sort()).toEqual([['contenido-distinto', 50], ['version-distinta', 47]]);
  });

  it('un alta con la llave de una corrección no pisa su marca', async () => {
    const choca = act(vecina.id, { edad: 47 }, 1, 'enf-2');
    await sync(alta(vecina), act(vecina.id, { edad: 46 }), choca);
    expect(await sync({ ...alta(suPar), llave: choca.llave })).toMatchObject({ aplicados: 1 });
    expect(await otro.ttl(`sync:envio:${choca.llave}`)).toBe(-1);
    expect(await sync(choca)).toMatchObject({ repetidos: 1, conflictos: [{ pacienteId: vecina.id, campos: ['edad'] }] });
  });

  it('la marca de una corrección no caduca: es lo único que distingue un reintento de un choque', async () => {
    const ev = act(vecina.id, { edad: 46 });
    await sync(alta(vecina), ev);
    expect(await otro.ttl(`sync:envio:${ev.llave}`)).toBe(-1);
  });

  it('correcciones simultáneas desde la misma versión: una se aplica, las demás chocan y los índices quedan bien', async () => {
    await sync(alta(vecina));
    const nombres = ['Zamora', 'Quiroz', 'Olvera', 'Bautista', 'Islas'];
    await Promise.all(nombres.map((apellidoPaterno, i) => sync(act(vecina.id, { apellidoPaterno, comunidad: `C${i}` }, 1, `enf-${i}`))));
    const p = await get(`/api/pacientes/${vecina.id}`);
    expect(p.version).toBe(2);
    expect(await get('/api/conflictos')).toHaveLength(4);
    const enComunidad = (await otro.keys('pacientes:comunidad:*'));
    expect(enComunidad).toEqual([`pacientes:comunidad:${p.comunidad.toLowerCase()}`]);
    expect((await otro.keys('bloque:ap:*'))).toHaveLength(1);
  });
});

describe('caídas de verdad', () => {
  it.each(['redis://127.0.0.1:1/0', 'redis://127.0.0.1:1?x=/6', 'redis://127.0.0.1:1/0/6', 'redis://127.0.0.1:1/16'])('no se conecta ni borra si la base no es la 6: %s', async (url) => {
    const { correrCaidas } = await import('../scripts/caidas');
    await expect(correrCaidas({ url })).rejects.toThrow('usa la DB 6');
  }, 2_000);

  // Versión corta de `pnpm caidas`: la API en otro proceso y kill -9 a mitad de los envíos.
  it('6 kill -9 con el teléfono reintentando: nada perdido, duplicado ni a medias', async () => {
    const { correrCaidas, fallas } = await import('../scripts/caidas');
    const r = await correrCaidas({ url: new URL('/6', URL_PRUEBA).href, caidas: 6, semilla: 3 });
    expect(r.caidas).toBe(6);
    expect(Object.entries(fallas(r)).filter(([, n]) => n > 0)).toEqual([]);
  }, 60_000);
});

describe('búsqueda de duplicados pendiente', () => {
  it('si la API cae después del alta y nadie reintenta, preparar() completa la cola al arrancar', async () => {
    await sync(alta(vecina));
    const revivir = caerEn(2); // la primera escritura es el alta entera; la segunda, el par
    expect((await mandar([alta(suPar)])).status).toBe(500);
    expect(revivir()).toBe(true);
    expect(await otro.exists(`paciente:${suPar.id}`)).toBe(1);
    expect(await otro.zcard('duplicados')).toBe(0);
    await preparar();
    expect(await otro.zcard('duplicados')).toBe(1);
    await preparar();
    expect(await get('/api/jornada/Tuxpan')).toMatchObject({ duplicados: 1 });
  });

  it('el reintento avisa del posible duplicado que la primera respuesta no alcanzó a dar', async () => {
    await sync(alta(vecina));
    const ev = alta(suPar), revivir = caerEn(2);
    await mandar([ev]);
    revivir();
    expect(await sync(ev)).toMatchObject({ repetidos: 1, posiblesDuplicados: [{ pacienteId: suPar.id, con: vecina.id }] });
  });
});

describe('fallas que no son caídas', () => {
  it('si Valkey rechaza una escritura, el estudio no queda a medias ni el reintento lo da por hecho', async () => {
    await sync(alta(vecina));
    await otro.set('seguimiento', 'dañada'); // el ZADD de seguimiento va a fallar por tipo
    const ev = est(estudio(vecina.id, { clasificacion: 'BI-RADS 4' }));
    expect((await mandar([ev])).status).toBe(500);
    expect((await mandar([ev])).status).toBe(500); // el teléfono lo conserva
    await otro.del('seguimiento');
    expect(await sync(ev)).toMatchObject({ aplicados: 1 });
    expect(await otro.zcard('seguimiento')).toBe(1);
    expect(await otro.llen(`paciente:${vecina.id}:estudios`)).toBe(1);
    expect(await bitacoraDe(ev.llave)).toHaveLength(1);
  });

  // Rompe una clave, manda el evento, la repara: nada a medias y el reintento lo aplica entero.
  const HOY = `jornada:tuxpan:${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date())}`;
  const romper: Record<string, (campo: string) => Promise<() => Promise<unknown>>> = {
    'la bitácora tiene otro tipo': async () => {
      await otro.rename('eventos', 'aparte');
      await otro.set('eventos', 'dañada');
      return async () => { await otro.del('eventos'); await otro.rename('aparte', 'eventos'); };
    },
    ...Object.fromEntries(['x', '01', '9223372036854775807'].map((malo) => [`el contador del tablero vale ${malo}`, async (campo: string) => {
      const antes = await otro.hget(HOY, campo);
      await otro.hset(HOY, campo, malo);
      return () => (antes == null ? otro.hdel(HOY, campo) : otro.hset(HOY, campo, antes));
    }])),
  };
  const combinaciones = casos.flatMap((c) => Object.keys(romper).map((falla) => ({ ...c, falla })))
    .filter((c) => c.falla.includes('bitácora') || (c.aplicados !== 0 && ['alta', 'estudio'].includes(c.ev.tipo)));
  it.each(combinaciones)('$nombre, y $falla: no escribe nada y el reintento lo completa', async ({ antes, ev, falla, aplicados = 1 }) => {
    await sync(...antes); await sync(ev);
    const esperado = await foto();
    await vaciar();
    await sync(...antes);
    const reparar = await romper[falla](ev.tipo === 'alta' ? 'altas' : 'estudios');
    const rota = await foto();
    expect((await mandar([ev])).status).toBe(500);
    expect(await foto()).toEqual(rota);
    await reparar();
    expect(await sync(ev)).toMatchObject({ aplicados });
    expect(await foto()).toEqual(esperado);
  });

  const PAR = `duplicado:${[vecina.id, suPar.id].sort().join('|')}`;
  it.each([
    ['la cola de duplicados', async () => { await otro.set('duplicados', 'x'); return () => otro.del('duplicados'); }],
    ['el par', async () => { await otro.set(PAR, 'x'); return () => otro.del(PAR); }],
    ['el contador de duplicados', async () => { await otro.hset(HOY, 'duplicados', 'x'); return () => otro.hdel(HOY, 'duplicados'); }],
  ])('si falla encolar el par por %s, la búsqueda sigue pendiente y repetirla no cuenta doble', async (_, daniar) => {
    const ev = alta(suPar);
    await sync(alta(vecina));
    const reparar = await daniar();
    expect((await mandar([ev])).status).toBe(500);
    expect((await mandar([ev])).status).toBe(500);
    expect(await otro.smembers('duplicados:por-buscar')).toEqual([suPar.id]);
    await reparar();
    expect((await sync(ev)).posiblesDuplicados).toMatchObject([{ con: vecina.id }]);
    await preparar();
    expect(await otro.exists('duplicados:por-buscar')).toBe(0);
    expect(await otro.zcard('duplicados')).toBe(1);
    expect(await otro.hget(PAR, 'puntaje')).not.toBeNull();
    expect(await otro.hget(HOY, 'duplicados')).toBe('1');
  });

  it('una corrección con la misma llave y otro contenido no se aplica: queda completa en un conflicto', async () => {
    const ev = act(vecina.id, { edad: 46 });
    await sync(alta(vecina), ev);
    expect(await sync({ ...ev, actualizacion: { ...(ev.actualizacion as object), campos: { edad: 50 } } })).toMatchObject({ aplicados: 0, repetidos: 1, conflictos: [{ pacienteId: vecina.id, campos: ['edad'] }] });
    expect(await get(`/api/pacientes/${vecina.id}`)).toMatchObject({ edad: 46, version: 2 });
    expect(await get('/api/conflictos')).toMatchObject([{ tipo: 'correccion', motivo: 'contenido-distinto', campos: [{ campo: 'edad', propuesto: 50, actual: 46 }] }]);
    expect((await bitacoraDe(ev.llave)).map((c) => c.includes('conflicto'))).toEqual([false, true]);
  });
});

describe('resultado del patólogo', () => {
  const pap = estudio(vecina.id, { tipo: 'papanicolaou', resultado: 'pendiente' });
  const interpretar = () => post(patologa, `/api/estudios/${pap.id}/interpretacion`, { resultado: 'anormal', clasificacion: 'HSIL' });
  const avisar = () => post(coord, `/api/estudios/${pap.id}/avisado`, {});
  const pasos = [
    { nombre: 'interpretación anormal', antes: async () => { await sync(alta(vecina), est(pap)); }, paso: interpretar, tipo: 'interpretacion' },
    { nombre: 'aviso a la paciente', antes: async () => { await sync(alta(vecina), est(pap)); await interpretar(); }, paso: avisar, tipo: 'avisado' },
  ];
  const sinLlaves = async () => { const f = await foto(); return { ...f, eventos: f.eventos.map((x: string) => x.replace(/llave \S+/, '')), ...Object.fromEntries(Object.keys(f).filter((k) => k.startsWith('sync:envio')).map((k) => [k, undefined])) }; };

  it.each(pasos)('$nombre: una caída en cualquier escritura deja todo o nada', async ({ antes, paso }) => {
    await antes();
    const nada = await sinLlaves();
    expect((await paso()).status).toBe(200);
    const todo = await sinLlaves();
    expect(await otro.zcard('seguimiento')).toBe(1);
    expect(await otro.zcard('patologia:pendientes')).toBe(0);
    let n = 1;
    for (; ; n++) {
      await vaciar();
      await antes();
      const revivir = caerEn(n);
      const r = await paso();
      if (!revivir()) break;
      expect(r.status).toBe(500);
      expect([JSON.stringify(nada), JSON.stringify(todo)], `caída en la escritura ${n}`).toContain(JSON.stringify(await sinLlaves()));
      expect([200, 409]).toContain((await paso()).status);
      expect(await sinLlaves(), `caída en la escritura ${n}`).toEqual(todo);
    }
    expect(n).toBeGreaterThan(1);
  });

  it.each(pasos)('$nombre: si la bitácora no acepta la entrada, el estudio no cambia', async ({ antes, paso }) => {
    await antes();
    const intacto = await foto();
    await otro.rename('eventos', 'aparte');
    await otro.set('eventos', 'dañada');
    expect((await paso()).status).toBe(500);
    await otro.del('eventos');
    await otro.rename('aparte', 'eventos');
    expect(await foto()).toEqual(intacto);
    expect((await paso()).status).toBe(200);
  });

  it.each(pasos)('$nombre: si la conexión reenvía el comando ya aplicado responde 200, no «ya estaba»', async ({ antes, paso, tipo }) => {
    await antes();
    let listo = false;
    (valkey as any).sendCommand = (cmd: any, stream: any) => {
      if (listo || cmd.name !== 'eval') return enviarOriginal(cmd, stream);
      listo = true;
      (otro as any).call(cmd.name, ...cmd.args).then(() => enviarOriginal(cmd, stream));
      return cmd.promise;
    };
    try { expect((await paso()).status).toBe(200); } finally { (valkey as any).sendCommand = enviarOriginal; }
    expect((await get('/api/bitacora')).filter((x: any) => x.tipo === tipo)).toHaveLength(1);
  });
});

describe('respuesta perdida de un alta', () => {
  it('el reintento repite el aviso mientras el par siga en la cola, y deja de darlo al resolverse', async () => {
    const ev = alta(suPar);
    await sync(alta(vecina));
    const primera = await sync(ev);
    expect(primera.posiblesDuplicados).toHaveLength(1);
    const { con, razones } = primera.posiblesDuplicados[0];
    expect((await sync(ev)).posiblesDuplicados).toMatchObject([{ pacienteId: suPar.id, con, razones }]);
    await post(coord, '/api/duplicados/resolver', { a: vecina.id, b: suPar.id, decision: 'separar' });
    expect((await sync(ev)).posiblesDuplicados).toEqual([]);
  });
});

describe('datos de antes de este cambio', () => {
  // La versión anterior guardaba el dispositivo como valor y marcaba antes de aplicar.
  const marcaVieja = (ev: Ev) => otro.set(`sync:envio:${ev.llave}`, 'tel-1', 'EX', 2_592_000);

  it('marca vieja sin datos: el evento que se había perdido ahora sí entra', async () => {
    const a = alta(vecina), e = est(estudio(vecina.id, { resultado: 'anormal' })), v = vis(visita(vecina.id)), c = act(vecina.id, { edad: 46 });
    for (const ev of [a, e, v, c]) await marcaVieja(ev);
    await sync(a, v, e, c);
    expect(await get(`/api/pacientes/${vecina.id}`)).toMatchObject({ version: 2, edad: 46, estudios: [{ resultado: 'anormal' }], visitas: [{}] });
    expect(await otro.zcard('seguimiento')).toBe(1);
  });

  it('marca vieja de una corrección que sí se aplicó: repetida, sin conflicto falso', async () => {
    const c = act(vecina.id, { edad: 46 });
    await sync(alta(vecina), c);
    await marcaVieja(c);
    expect(await sync(c)).toMatchObject({ aplicados: 0, repetidos: 1, conflictos: [] });
    expect(await get('/api/conflictos')).toEqual([]);
  });

  it('marca vieja de un alta que se guardó sin buscar duplicados: el reintento completa la cola', async () => {
    const a = alta(suPar);
    await sync(alta(vecina), a);
    await otro.del('duplicados', `duplicado:${[vecina.id, suPar.id].sort().join('|')}`, 'huellas');
    await marcaVieja(a);
    expect(await sync(a)).toMatchObject({ aplicados: 0, repetidos: 1 });
    expect(await otro.zcard('duplicados')).toBe(1);
  });

  it('estudio guardado sin índice por id: no se duplica, tampoco si la paciente se fusionó después', async () => {
    const e = estudio(suPar.id), e2 = estudio(suPar.id);
    await sync(alta(vecina), alta(suPar));
    await otro.rpush(`paciente:${suPar.id}:estudios`, JSON.stringify(e));
    expect(await sync(est(e))).toMatchObject({ repetidos: 1 });
    expect(await otro.llen(`paciente:${suPar.id}:estudios`)).toBe(1);

    await otro.rpush(`paciente:${suPar.id}:estudios`, JSON.stringify(e2));
    await post(coord, '/api/duplicados/resolver', { a: vecina.id, b: suPar.id, decision: 'unir' });
    await otro.del('estudios:paciente');
    expect(await sync(est(e2), est(e))).toMatchObject({ repetidos: 2 });
    expect(await otro.llen(`paciente:${vecina.id}:estudios`)).toBe(2);
    expect(await otro.exists(`paciente:${suPar.id}:estudios`)).toBe(0);
  });
});
