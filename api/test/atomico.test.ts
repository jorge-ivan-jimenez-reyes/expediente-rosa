// PR-08: cada evento de /api/sync se aplica entero o no se aplica, y reenviarlo no
// cambia nada. Valkey real en la DB 7 (se limpia).
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import Valkey from 'iovalkey';
import { huellaDe } from '../src/cifrado';
import { inyectar, paciente, estudio, visita, alta, est, vis, act, con, consentimiento, conOtraLlave, type Ev } from './fallas';

const URL_PRUEBA = process.env.VALKEY_URL_TEST_ATOMICO ?? new URL('/7', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
if (!/^rediss?:\/\/[^/?#]+\/7$/.test(URL_PRUEBA)) throw new Error('estas pruebas limpian la base: la URL debe terminar en /7'); // nunca borrar la DB de la demo
process.env.VALKEY_URL = URL_PRUEBA;
delete process.env.CLAVE_DATOS; // en claro: así dos corridas se pueden comparar byte por byte

const { default: app, valkey, cerrar, preparar } = await import('../src/index');
const { aceptar, atender: atenderLoQueSeVe, comoRol } = await import('./ayuda');
const coord = comoRol(app, valkey, 'coordinacion'), patologa = comoRol(app, valkey, 'patologia');
const otro = new Valkey(URL_PRUEBA); // segunda conexión, sin las fallas inyectadas

// Reloj fijo: dos corridas del mismo caso dejan las mismas fechas.
vi.setSystemTime(new Date(process.env.RELOJ || '2026-12-01T18:00:00Z'));
vi.spyOn(console, 'error').mockImplementation(() => {}); // los 500 de las caídas inyectadas

// El consentimiento solo existe en el protocolo 1.
const enV1 = (eventos: object[]) => eventos.some((e) => (e as Ev).tipo === 'consentimiento');
const mandar = (eventos: object[]) => coord.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...(enV1(eventos) ? { protocolo: 1 } : {}), dispositivo: 'tel-1', eventos }) });
async function sync(...eventos: object[]) {
  const r = await mandar(eventos);
  expect(r.status).toBe(200);
  const j = await r.json() as any;
  // Sin protocolo, lo que quedó en un conflicto cuenta como repetido.
  if (enV1(eventos)) for (const [cuenta, estados] of [['aplicados', ['aplicado']], ['repetidos', ['repetido', 'conflicto']]] as const) j[cuenta] = j.resultados.filter((x: any) => (estados as readonly string[]).includes(x.estado)).length;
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
    nombre: 'consentimiento con su firma', antes: [alta(vecina)], ev: con(consentimiento(vecina.id)),
    revisar: async () => {
      expect(await otro.zcard(`paciente:${vecina.id}:consentimientos`)).toBe(1);
      expect(await get(`/api/pacientes/${vecina.id}/consentimientos`)).toMatchObject([{ pacienteId: vecina.id, firma: { metodo: 'dedo' } }]);
      await otro.xtrim('eventos', 'MAXLEN', 2); // sin la consulta que se acaba de hacer
    },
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
  const deciden = async (id: string, decision: string) => post(coord, `/api/conflictos/${id}/resolver`, decision === 'aceptar' ? await aceptar(coord, id) : { decision });
  const cambiados: [string, () => [Ev, Ev]][] = [
    ['alta', () => [alta(vecina), alta({ ...vecina, nombre: 'Otra', comunidad: 'Naupan' })]],
    ['estudio', () => { const e = estudio(vecina.id); return [est(e), est({ ...e, resultado: 'anormal', nota: 'masa espiculada' })]; }],
    ['visita', () => { const v = visita(vecina.id); return [vis(v), vis({ ...v, comunidad: 'Naupan' })]; }],
    ['consentimiento', () => { const c = consentimiento(vecina.id); return [con(c), con({ ...c, firma: { metodo: 'mouse', trazos: [[[0, 0], [1, 1]]] } })]; }],
  ];
  // Coordinación ve que hay firma, no sus trazos.
  const visto = (tipo: string, dato: any) => (tipo === 'consentimiento' ? { ...dato, firma: { metodo: dato.firma.metodo } } : dato);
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
    // El conflicto nombra a la paciente en la bitácora, así que su índice gana ese renglón.
    const sinIndice = (f: Record<string, unknown>) => Object.fromEntries(Object.entries(f).filter(([k]) => !k.startsWith('bitacora:paciente:')));
    expect(sinIndice(despues)).toEqual(sinIndice(antes));
    expect(despues[`bitacora:paciente:${vecina.id}`]).toEqual([...antes[`bitacora:paciente:${vecina.id}`], eventos.length - 1]);
    const [cf] = await get('/api/conflictos');
    expect(cf).toMatchObject({ id: r.conflictoId, tipo, motivo: 'contenido-distinto', pacienteId: vecina.id, paciente: { id: vecina.id }, dispositivo: 'tel-1', propuesto: visto(tipo, distinto.paciente ?? distinto[tipo]) });
    if (tipo === 'alta') {
      expect(cf.campos).toEqual([
        { campo: 'nombre', propuesto: 'Otra', actual: 'María Guadalupe', alRecibir: 'María Guadalupe' },
        { campo: 'comunidad', propuesto: 'Naupan', actual: 'Tuxpan', alRecibir: 'Tuxpan' },
      ]);
    } else {
      expect(cf.campos).toEqual([]);
      expect(cf.actual).toMatchObject(visto(tipo, original[tipo]));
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

  it('aceptar la edad de un alta conserva el día en que se preguntó, no el de hoy', async () => {
    const vieja = { ...vecina, creada: '2025-03-01T10:00:00-06:00' };
    await sync(alta(vieja));
    const [r] = await v1(alta({ ...vieja, edad: 60 }));
    expect((await deciden(r.conflictoId, 'aceptar')).status).toBe(200);
    expect(await get(`/api/pacientes/${vecina.id}`)).toMatchObject({ edad: 60, edadEn: '2025-03-01' });
  });

  it('aceptar otro consentimiento lo agrega; el que estaba queda igual, y los trazos no salen en la cola', async () => {
    const c = consentimiento(vecina.id);
    await sync(alta(vecina), con(c));
    const [r] = await v1(con({ ...c, registradoPor: 'enf-9' }));
    expect(JSON.stringify(await get('/api/conflictos'))).not.toContain('trazos');
    expect((await deciden(r.conflictoId, 'aceptar')).status).toBe(200);
    const firmas = await get(`/api/pacientes/${vecina.id}/consentimientos`);
    expect(firmas.map((x: any) => [x.id, x.registradoPor, x.firma])).toEqual(expect.arrayContaining([[c.id, (c as any).registradoPor, (c as any).firma], [r.conflictoId, 'enf-9', (c as any).firma]]));
    expect(firmas).toHaveLength(2);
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
    for (const que of ['visitas', 'consentimientos']) f[`paciente:${vecina.id}:${que}`]?.sort(); // las del mismo momento van por id
    for (const tipo of ['estudio', 'visita', 'consentimiento']) if (f.huellas[`${tipo}:conflicto-0`]) f.huellas[`${tipo}:conflicto-0`] = 'cambia con el id';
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
    const r = await mandar([ev]);
    // Con protocolo 1 el lote sigue y el que falló lo dice; sin él, se reenvía el lote entero.
    if (enV1([ev])) expect(((await r.json()) as any).resultados).toMatchObject([{ estado: 'rechazado', motivo: 'error-interno', reintentable: true }]);
    else expect(r.status).toBe(500);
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
    expect(await get('/api/conflictos')).toMatchObject([{ tipo: 'correccion', motivo: 'contenido-distinto', campos: [{ campo: 'edad', propuesto: 50, actual: 46 }, { campo: 'edadEn' }] }]);
    expect((await bitacoraDe(ev.llave)).map((c) => c.includes('conflicto'))).toEqual([false, true]);
  });
});

describe('resultado del patólogo', () => {
  const pap = estudio(vecina.id, { tipo: 'papanicolaou', resultado: 'pendiente' });
  const interpretar = () => post(patologa, `/api/estudios/${pap.id}/interpretacion`, { pacienteId: pap.pacienteId, resultado: 'anormal', clasificacion: 'HSIL' });
  const avisar = () => post(coord, `/api/estudios/${pap.id}/avisado`, { pacienteId: pap.pacienteId });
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

// Fichas como las guardaba la versión anterior: edad sin fecha, `idEira`, y la paciente en el bloque
// del año en que se guardó. Preparar() las pone al día sin perder ni inventar nada.
describe('migración a edadEn e idExterno', () => {
  const sinFecha = paciente({ id: 'vieja-sin-fecha', nombre: 'Amalia', apellidoPaterno: 'Zurita', apellidoMaterno: 'Peña', edad: 47, creada: '2024-03-10T18:00:00Z' });
  const conNacimiento = paciente({ id: 'vieja-con-fecha', nombre: 'Berta', apellidoPaterno: 'Zurita', nacimiento: '1980-05-05' });
  const unida = paciente({ id: 'vieja-ya-unida', nombre: 'Carla', apellidoPaterno: 'Zurita', edad: 60, creada: '2024-03-10T18:00:00Z' });
  const sinEdad = paciente({ id: 'vieja-sin-edad', nombre: 'Dora', apellidoPaterno: 'Yáñez' });
  const altas = [sinFecha, conNacimiento, unida, sinEdad].map(alta);
  const LISTAS = ['seguimiento-v1', 'vectores-v1', 'patologia-v1', 'comunidades-v1'].map((x) => `migracion:${x}`);
  const anios = async () => Object.fromEntries((await Promise.all((await otro.keys('bloque:ap-anio:*')).sort().map(async (k) => [k, (await otro.smembers(k)).sort()] as const))));

  async function montar() {
    await vaciar();
    for (const k of LISTAS) await otro.set(k, 'ya'); // solo se prueba esta
    await sync(...altas);
    for (const [id, ext] of [[sinFecha.id, 'X-1'], [conNacimiento.id, 'X-2'], [unida.id, 'X-3']]) await otro.multi().hdel(`paciente:${id}`, 'edadEn', 'idExterno', 'version').hset(`paciente:${id}`, 'idEira', ext!).exec();
    await otro.multi().hset(`paciente:${unida.id}`, 'fusionadaEn', sinFecha.id).srem('pacientes', unida.id).exec();
    // Sincronizada en 2026 y corregida en 2027: quedaba en los bloques de esos años, no en el suyo.
    for (const k of await otro.keys('bloque:ap-anio:*')) await otro.multi().del(k).exec();
    await otro.sadd('bloque:ap-anio:sur:1979', sinFecha.id, unida.id);
    await otro.sadd('bloque:ap-anio:sur:1980', sinFecha.id, conNacimiento.id, 'ya-no-existe');
    await otro.hset('conflicto:c-viejo', {
      id: 'c-viejo', pacienteId: sinFecha.id, autor: 'enf-1', dispositivo: 'tel-1', versionBase: '1', versionActual: '2', motivo: 'version-distinta', creado: '2025-07-01T18:00:00.000Z',
      propuesto: JSON.stringify({ edad: 48, idEira: 'X-9' }), actual: JSON.stringify({ edad: 47, idEira: 'X-1' }),
    });
    await otro.zadd('conflictos', 1, 'c-viejo');
  }

  it('fecha la edad el día del alta, renombra el campo y rehace los bloques sin huérfanas', async () => {
    await montar();
    // Antes de migrar ya se lee bien.
    expect(await get(`/api/pacientes/${sinFecha.id}`)).toMatchObject({ edad: 47, edadEn: '2024-03-10', idExterno: 'X-1', version: 1 });
    await preparar();
    const f = await foto();
    expect(f[`paciente:${sinFecha.id}`]).toMatchObject({ edad: '47', edadEn: '2024-03-10', idExterno: 'X-1', version: '1' });
    expect(f[`paciente:${unida.id}`]).toMatchObject({ edad: '60', edadEn: '2024-03-10', idExterno: 'X-3', fusionadaEn: sinFecha.id });
    expect(f[`paciente:${conNacimiento.id}`]).toMatchObject({ nacimiento: '1980-05-05', idExterno: 'X-2' });
    for (const p of [conNacimiento, sinEdad]) expect(f[`paciente:${p.id}`]).not.toHaveProperty('edadEn');
    expect(JSON.stringify(f)).not.toContain('"idEira"');
    expect(await anios()).toEqual({ 'bloque:ap-anio:sur:1977': [sinFecha.id], 'bloque:ap-anio:sur:1980': [conNacimiento.id] });
    expect((await get('/api/conflictos'))[0].campos).toEqual([
      { campo: 'edad', propuesto: 48, actual: 47, alRecibir: 47 }, { campo: 'idExterno', propuesto: 'X-9', actual: 'X-1', alRecibir: 'X-1' },
      { campo: 'edadEn', propuesto: '2025-07-01', actual: '2024-03-10', alRecibir: null },
    ]);
    // Repetirla, también sin su bandera, no cambia nada.
    await preparar();
    await otro.del('migracion:edad-v1');
    await preparar();
    expect(await foto()).toEqual(f);
  });

  it('una caída en cualquier escritura se completa al volver a arrancar', async () => {
    await montar();
    await preparar();
    const esperado = await foto();
    let n = 1, sinMarca = 0;
    for (; ; n++) {
      await montar();
      const revivir = caerEn(n);
      const r = await preparar().then(() => 'bien', () => 'cayó');
      if (!revivir()) break;
      // La marca se pone al final de la migración. Después de ella solo queda rehacer las sumas del resumen,
      // que se rehacen en cada arranque: una caída ahí ya encuentra la marca.
      const migrada = await otro.exists('migracion:edad-v1');
      if (r === 'cayó' && !migrada) expect(++sinMarca, `caída en la escritura ${n}`).toBe(n);
      await preparar();
      expect(await foto(), `caída en la escritura ${n}`).toEqual(esperado);
    }
    expect(sinMarca).toBeGreaterThan(6);
  }, 120_000); // arranca la API dos veces por cada escritura

  it('las migraciones de antes también se completan si la API cae a la mitad', async () => {
    const eventos = [alta(vecina), est(estudio(vecina.id, { id: 'viejo-anormal', resultado: 'anormal' })), est(estudio(vecina.id, { id: 'viejo-pap', tipo: 'papanicolaou', etapa: 'en-laboratorio', resultado: undefined }))];
    const montarViejas = async () => {
      await vaciar();
      await sync(...eventos);
      const seg = await otro.keys('seguimiento*'), vec = await otro.keys('buscar:paciente:*'), pat = await otro.keys('patologia*'), mapa = await otro.keys('estudio*paciente*');
      expect([seg, vec, pat, mapa].map((x) => x.length > 0)).toEqual([true, true, true, true]);
      await otro.multi().del(...seg, ...vec, ...pat, ...mapa).exec();
    };
    await montarViejas();
    await preparar();
    const esperado = await foto();
    expect(Object.keys(esperado)).toEqual(expect.arrayContaining(['seguimiento', 'patologia:pendientes']));
    let n = 1;
    for (; ; n++) {
      await montarViejas();
      const revivir = caerEn(n);
      await preparar().catch(() => {});
      if (!revivir()) break;
      await preparar();
      expect(await foto(), `caída en la escritura ${n}`).toEqual(esperado);
    }
    expect(n).toBeGreaterThan(8);
  }, 120_000);

  it('una corrección que entra a media migración no se pisa', async () => {
    await montar();
    let cruzo = false;
    (valkey as any).sendCommand = (cmd: any, stream: any) => {
      if (cruzo || cmd.name !== 'eval' || !cmd.args.some((x: unknown) => String(x) === `paciente:${sinFecha.id}`)) return enviarOriginal(cmd, stream);
      cruzo = true;
      sync(act(sinFecha.id, { edad: 50, edadEn: '2026-11-20', nombre: 'Amelia' })).then(() => enviarOriginal(cmd, stream), (e) => cmd.reject(e));
      return cmd.promise;
    };
    try { await preparar(); } finally { (valkey as any).sendCommand = enviarOriginal; }
    expect(cruzo).toBe(true);
    expect(await otro.hgetall(`paciente:${sinFecha.id}`)).toMatchObject({ edad: '50', edadEn: '2026-11-20', nombre: 'Amelia', idExterno: 'X-1', version: '2' });
    expect(await anios()).toEqual({ 'bloque:ap-anio:sur:1976': [sinFecha.id], 'bloque:ap-anio:sur:1980': [conNacimiento.id] });
  });

  it('reenviar lo que se mandó antes del cambio cuenta como repetido, con el nombre y la fecha que sea', async () => {
    const p = { ...sinFecha, idEira: 'X-1' }, { idEira: _, ...resto } = p;
    await sync(alta(p), act(p.id, { edad: 48, idEira: 'X-2' }));
    // Lo que anotaba la versión anterior, campo por campo y en su orden.
    const vieja = (o: object) => huellaDe(JSON.stringify(o));
    const anterior = { id: p.id, folio: p.folio, nombre: p.nombre, apellidoPaterno: p.apellidoPaterno, apellidoMaterno: p.apellidoMaterno, edad: p.edad, comunidad: p.comunidad, consentimiento: p.consentimiento, creadaPor: p.creadaPor, creada: p.creada, idEira: 'X-1' };
    expect(await otro.hget('huellas', `alta:${p.id}`)).toBe(vieja(anterior));
    const c = act(p.id, { apellidoMaterno: 'Paz', idEira: 'X-3' }, 2);
    await sync(c);
    expect(await otro.get(`sync:envio:${c.llave}`)).toContain(`v2:${vieja({ pacienteId: p.id, campos: { apellidoMaterno: 'Paz', idEira: 'X-3' }, versionBase: 2, autor: 'enf-1' })}:`);

    const antes = await foto();
    const v1 = async (...eventos: Ev[]) => ((await (await post(coord, '/api/sync', { protocolo: 1, dispositivo: 'tel-1', eventos })).json()) as any).resultados.map((r: any) => r.estado);
    expect(await sync(alta(p))).toMatchObject({ aplicados: 0, repetidos: 1 });
    expect(await v1(alta({ ...resto, idExterno: 'X-1' }), alta({ ...resto, idExterno: 'X-1', edadEn: '2024-03-10' }), { ...c, actualizacion: { ...(c.actualizacion as object), campos: { apellidoMaterno: 'Paz', idExterno: 'X-3' } } })).toEqual(['repetido', 'repetido', 'repetido']);
    expect(await foto()).toEqual(antes); // ni un rastro de «contenido distinto»
    // Otra fecha sí es otro contenido.
    await v1(alta({ ...resto, idExterno: 'X-1', edadEn: '2025-03-10' }));
    expect(Object.keys((await foto()).huellas).filter((k) => k.startsWith('distinto:'))).toHaveLength(1);
  });
});

// Hallazgos de la revisión independiente (Codex y otro agente, 23-dic). Cada uno se vio fallar antes de corregirlo.
describe('revisión independiente', () => {
  const v1 = async (eventos: Ev[], q = coord) => (await (await post(q, '/api/sync', { protocolo: 1, dispositivo: 'tel-1', eventos })).json()) as any;
  const estados = (r: any) => r.resultados.map((x: any) => x.estado);
  const rosa = (o: object = {}) => paciente({ nombre: 'Rosa', apellidoPaterno: 'Suriano', apellidoMaterno: 'Paz', edad: 50, edadEn: '2026-11-21', ...o });
  const incompletos = () => get('/api/seguimiento/incompletos');

  it.each(['1970-01-01', '2096-01-01'])('un reloj en %s no esconde que la señora ya estaba', async (dia) => {
    const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date()), p = rosa({ edadEn: hoy });
    await v1([alta(p)]);
    const mal = rosa({ edadEn: dia, creada: `${dia}T10:00:00Z` }), { edadEn: _, ...sinDia } = rosa({ creada: `${dia}T10:00:00Z` }) as any;
    expect((await v1([alta(mal)])).posiblesDuplicados).toMatchObject([{ con: p.id }]);
    expect((await sync(alta(sinDia))).posiblesDuplicados).toHaveLength(2); // sin protocolo ni edadEn
    expect((await get(`/api/pacientes/${mal.id}`)).edadEn).toBe(hoy); // el día en que llegó
    expect(estados(await v1([alta(mal)]))).toEqual(['repetido']);
  });

  it('una firma con el reloj adelantado no tapa a la vigente', async () => {
    const p = rosa();
    await v1([alta(p), con(consentimiento(p.id, { version: 'vieja', aceptado: '2099-01-01' }))]);
    expect((await get(`/api/pacientes/${p.id}`)).consentimientoVersion).toBe('vieja');
    await v1([con(consentimiento(p.id, { version: 'nueva' }))]);
    expect((await get(`/api/pacientes/${p.id}`)).consentimientoVersion).toBe('nueva');
  });

  it('un resultado que pide seguimiento y quedó en conflicto se ve en incompletos hasta que alguien decide', async () => {
    const p = rosa(), e = estudio(p.id, { resultado: 'pendiente' });
    await v1([alta(p), est(e), est({ ...e, nota: 'otra' })]);
    expect(await incompletos()).toEqual([]); // un conflicto sin nada anormal no va aquí
    const r = await v1([est({ ...e, resultado: 'anormal', clasificacion: 'BI-RADS 5' })]);
    expect(estados(r)).toEqual(['conflicto']);
    expect(await incompletos()).toMatchObject([{ estudioId: e.id, motivo: 'en-conflicto', paciente: { id: p.id } }]);
    expect((await post(coord, `/api/conflictos/${r.resultados[0].conflictoId}/resolver`, await aceptar(coord, r.resultados[0].conflictoId))).status).toBe(200);
    expect(await incompletos()).toEqual([]);
    expect(await otro.zcard('seguimiento')).toBe(1);
  });

  it('reenviar lo mismo después de encender el cifrado es repetido, y con otra llave la API no arranca', async () => {
    const { reiniciarLlave } = await import('../src/cifrado');
    const conLlave = (k?: string) => { if (k) process.env.CLAVE_DATOS = k; else delete process.env.CLAVE_DATOS; reiniciarLlave(); };
    const una = Buffer.alloc(32, 1).toString('base64'), otra = Buffer.alloc(32, 2).toString('base64');
    const p = rosa(), lote = [alta(p), est(estudio(p.id, { nota: 'algo' })), vis(visita(p.id)), con(consentimiento(p.id))];
    await v1(lote);
    try {
      conLlave(una);
      expect(estados(await v1(lote))).toEqual(Array(4).fill('repetido'));
      await expect(preparar()).resolves.toBeDefined();
      await v1([alta(rosa({ nombre: 'Elena' }))]);
      for (const k of [otra, undefined]) { conLlave(k); await expect(preparar(), String(k)).rejects.toThrow(/CLAVE_DATOS/); }
    } finally { conLlave(); }
  });

  it('la migración fecha la edad el día en que se corrigió, no el del alta', async () => {
    const { edadEn: _, ...p } = rosa({ edad: 48, creada: '2024-03-10T10:00:00Z' }) as any;
    await sync(alta(p), act(p.id, { edad: 50 }));
    await otro.hdel(`paciente:${p.id}`, 'edadEn');
    await otro.del('migracion:edad-v1');
    await preparar();
    // La bitácora lleva el reloj de Valkey, no el fijo de estas pruebas.
    const [[sid]] = await otro.xrevrange('eventos', '+', '-', 'COUNT', 1), corregida = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(Number(sid.split('-')[0]));
    expect(await get(`/api/pacientes/${p.id}`)).toMatchObject({ edad: 50, edadEn: corregida });
    expect(await otro.sismember(`bloque:ap-anio:sur:${Number(corregida.slice(0, 4)) - 50}`, p.id)).toBe(1);
  });

  it('nada se guarda sin paciente', async () => {
    const r = await v1([est(estudio('')), vis(visita('')), act('', { nombre: 'X' }), est(estudio('p', { id: '' }))]);
    expect(r.resultados.map((x: any) => x.motivo)).toEqual(['dato-invalido:estudio.pacienteId', 'dato-invalido:visita.pacienteId', 'dato-invalido:actualizacion.pacienteId', 'dato-invalido:estudio.id']);
    expect((await mandar([est(estudio(''))])).status).toBe(400);
    expect((await otro.keys('paciente:*')).length).toBe(0);
  });

  it('patología no ve ni interpreta una mastografía aunque diga que está en laboratorio', async () => {
    const p = rosa(), e = estudio(p.id, { resultado: 'pendiente', etapa: 'en-laboratorio' });
    await v1([alta(p), est(e)]);
    await otro.zadd('patologia:pendientes', 1, e.id); // como la dejaba la versión anterior
    expect(await (await patologa.request('/api/patologia')).json()).toEqual([]);
    expect((await post(patologa, `/api/estudios/${e.id}/interpretacion`, { pacienteId: e.pacienteId, resultado: 'anormal' })).status).toBe(404);
    expect((await get(`/api/pacientes/${p.id}`)).estudios[0].resultado).toBe('pendiente');
    const otraMasto = estudio(p.id, { resultado: 'pendiente', etapa: 'en-laboratorio' });
    await v1([est(otraMasto)]);
    expect(await otro.zscore('patologia:pendientes', otraMasto.id)).toBeNull();
  });

  it('no se separan fichas que no existen', async () => {
    const p = rosa(), antes = (await v1([alta(p)]), await foto());
    for (const [a, b] of [['nadie-01', 'nadie-02'], [p.id, 'nadie-01']]) expect((await post(coord, '/api/duplicados/resolver', { a, b, decision: 'separar' })).status).toBe(404);
    expect(await foto()).toEqual(antes);
  });

  it('quien decide sobre dos fichas dice cuáles vio: si una cambió, no se unen ni se separan', async () => {
    const [a, b] = [rosa(), rosa({ nombre: 'Rosita' })];
    await v1([alta(a), alta(b), act(b.id, { comunidad: 'Naupan' })]);
    const antes = await foto(), decidir = async (decision: string, versiones?: object) => (await post(coord, '/api/duplicados/resolver', { a: a.id, b: b.id, decision, versiones })).status;
    for (const d of ['unir', 'separar']) expect(await decidir(d, { a: 1, b: 1 }), d).toBe(409);
    expect(await foto()).toEqual(antes);
    expect(await decidir('unir', { a: 1, b: 2 })).toBe(200);
    expect(await decidir('unir', { a: 1, b: 2 })).toBe(200); // se perdió la respuesta: repetirla no estorba
  });

  it('con los apellidos volteados, la señora aparece al buscarla y al darla de alta', async () => {
    const [a, b] = [rosa({ nombre: 'Leticia', apellidoPaterno: 'Ramírez', apellidoMaterno: 'Ortiz', edad: undefined, nacimiento: '1986-08-01' }), rosa({ nombre: 'Leticia', apellidoPaterno: 'Ortiz', apellidoMaterno: 'Ramírez', edad: undefined, nacimiento: '1986-08-01' })];
    await v1([alta(a)]);
    const r = await get(`/api/buscar?${new URLSearchParams({ nombre: b.nombre, apellidoPaterno: b.apellidoPaterno, apellidoMaterno: b.apellidoMaterno!, nacimiento: '1986-08-01', comunidad: b.comunidad })}`) as any;
    expect(r.resultados.map((x: any) => x.paciente.id)).toEqual([a.id]);
    await v1([alta(b)]);
    expect((await get('/api/duplicados') as any).pares).toHaveLength(1);
  });

  it('un alta sin constancia de cuándo aceptó, sin quién la capturó o sin fecha no entra', async () => {
    for (const falta of [{ consentimiento: '' }, { consentimiento: 'sí' }, { creadaPor: '' }, { creada: '' }]) {
      const [ev] = (await v1([alta(rosa(falta))])).resultados;
      expect(ev, JSON.stringify(falta)).toMatchObject({ estado: 'rechazado', motivo: `dato-invalido:paciente.${Object.keys(falta)[0]}` });
    }
  });
});

// Segunda vuelta de Codex, ya sobre todo junto (23-dic). Igual: cada uno se vio fallar antes.
describe('segunda revisión independiente', () => {
  const v1 = async (...eventos: Ev[]) => ((await (await post(coord, '/api/sync', { protocolo: 1, dispositivo: 'tel-1', eventos })).json()) as any).resultados as any[];
  const rosa = (o: object = {}) => paciente({ nombre: 'Rosa', apellidoPaterno: 'Suriano', apellidoMaterno: 'Paz', edad: 50, edadEn: '2026-11-21', ...o });
  const ana = () => paciente({ nombre: 'Ana', apellidoPaterno: 'Quiroz', edad: 61, edadEn: '2026-11-21' });
  const incompletos = () => get('/api/seguimiento/incompletos');
  const seguimiento = () => get('/api/seguimiento');
  const atender = (id: string, visto?: object) => (visto ? post(coord, `/api/seguimiento/${id}/atendido`, visto) : atenderLoQueSeVe(coord, id));

  it('un resultado anormal que chocó con el id del estudio de otra señora no se pierde', async () => {
    const a = rosa(), b = ana(), c = paciente({ nombre: 'Celia', apellidoPaterno: 'Nava' }), e = estudio(a.id, { resultado: 'anormal' });
    await v1(alta(a), alta(b), alta(c), est(e));
    for (const p of [b, c]) expect((await v1(est({ ...e, pacienteId: p.id, clasificacion: 'BI-RADS 5' })))[0].estado).toBe('conflicto');
    expect((await seguimiento()).map((x: any) => x.paciente.id)).toEqual([a.id]);
    expect((await incompletos()).map((x: any) => [x.paciente.id, x.motivo]).sort()).toEqual([b, c].map((p) => [p.id, 'en-conflicto']).sort());
  });

  it('el conflicto dice de quién es lo que ya estaba, y si lo que cambia es la firma', async () => {
    const a = rosa(), b = ana(), e = estudio(a.id), k = consentimiento(a.id);
    await v1(alta(a), alta(b), est(e), con(k));
    await v1(est({ ...e, pacienteId: b.id }));
    expect(await get('/api/conflictos')).toMatchObject([{ paciente: { id: b.id }, pacienteActual: { id: a.id, folio: a.folio } }]);
    await vaciar(); await v1(alta(a), con(k), con({ ...k, firma: { ...k.firma, trazos: [[[0, 0], [1, 1]]] } }));
    const [cf] = await get('/api/conflictos');
    expect(cf).toMatchObject({ firmaDistinta: true });
    expect(cf).not.toHaveProperty('pacienteActual');
    expect(JSON.stringify(cf)).not.toContain('trazos');
  });

  it('aceptar un conflicto exige la ficha que se vio: si cambió o se unió a otra, no se guarda nada', async () => {
    const a = rosa(), b = ana();
    await v1(alta(a), alta(b), act(b.id, { edad: 62 }), act(b.id, { apellidoPaterno: 'Quirós' }));
    const [cf] = await get('/api/conflictos'), acepta = (visto?: object) => post(coord, `/api/conflictos/${cf.id}/resolver`, { decision: 'aceptar', visto });
    const visto = { pacienteId: cf.pacienteId, version: cf.versionActual };
    expect((await acepta()).status).toBe(400);
    await v1(act(b.id, { apellidoPaterno: 'Quirarte' }, 2));
    const antes = await foto(), r = await acepta(visto);
    expect([r.status, ((await r.json()) as any).motivo]).toEqual([409, 'cambio']);
    expect((await post(coord, '/api/duplicados/resolver', { a: a.id, b: b.id, decision: 'unir' })).status).toBe(200);
    expect((await acepta({ ...visto, version: 3 })).status).toBe(409); // la ficha viva ya es la de a
    expect((await get(`/api/pacientes/${a.id}`)).apellidoPaterno).toBe('Suriano');
    expect(antes.conflictos).toEqual((await foto()).conflictos);
    const [hoy] = await get('/api/conflictos');
    expect((await acepta({ pacienteId: hoy.pacienteId, version: hoy.versionActual })).status).toBe(200);
  });

  it.each([
    ['alta', () => { const p = rosa({ municipio: 'Naupan' }); return [alta(p), (({ municipio: _, ...x }) => alta(x))(p as any)]; }],
    ['estudio', () => { const e = estudio(vecina.id, { nota: 'Revisar antecedente familiar' }); return [est(e), est({ ...e, nota: undefined })]; }],
    ['visita', () => { const v = visita(vecina.id, { motivo: 'Dolor' }); return [vis(v), vis({ ...v, motivo: undefined })]; }],
  ] as [string, () => Ev[]][])('%s: el mismo id sin un dato que ya se había guardado es otro contenido', async (tipo, hacer) => {
    const [completo, sinDato] = hacer();
    await v1(alta(vecina), completo);
    expect(await v1(sinDato, conOtraLlave(completo))).toMatchObject([{ estado: 'conflicto' }, { estado: 'repetido' }]);
    const [cf] = await get('/api/conflictos');
    if (tipo === 'alta') expect(cf.campos).toMatchObject([{ campo: 'municipio', actual: 'Naupan' }]);
    // Aceptarlo no borra el dato que faltaba.
    expect((await post(coord, `/api/conflictos/${cf.id}/resolver`, { decision: 'aceptar', visto: { pacienteId: cf.pacienteId, version: cf.versionActual } })).status).toBe(200);
    expect(JSON.stringify(await get(`/api/pacientes/${cf.pacienteId}`))).toMatch(/Naupan|antecedente familiar|Dolor/);
  });

  it('una marca vieja no da por guardada una corrección que se perdió, aunque otra haya subido la versión', async () => {
    const p = rosa(), perdida = act(p.id, { apellidoPaterno: 'Soriano' });
    await sync(alta(p));
    await otro.set(`sync:envio:${perdida.llave}`, 'tel-1'); // la API de antes marcó y se cayó
    await sync(act(p.id, { comunidad: 'Naupan' }));
    expect((await v1(perdida))[0].estado).toBe('conflicto');
    expect(await get('/api/conflictos')).toMatchObject([{ campos: [{ campo: 'apellidoPaterno', propuesto: 'Soriano' }] }]);
  });

  it('atender es todo o nada: si no se puede anotar en la bitácora, sigue pendiente', async () => {
    const p = rosa(), e = estudio(p.id, { resultado: 'anormal' });
    await v1(alta(p), est(e));
    await otro.rename('eventos', 'eventos-aparte'); await otro.set('eventos', 'x');
    expect((await atender(e.id)).status).toBe(500);
    await otro.del('eventos'); await otro.rename('eventos-aparte', 'eventos');
    expect(await seguimiento()).toHaveLength(1);
    expect((await atender(e.id)).status).toBe(200);
    expect(await seguimiento()).toEqual([]);
    expect((await atender(e.id)).status).toBe(404);
  });

  it('lo que patología interpreta mientras se atiende lo anterior sigue en la lista', async () => {
    const p = rosa(), e = estudio(p.id, { tipo: 'papanicolaou', resultado: 'pendiente', conducta: 'referencia' });
    await v1(alta(p), est(e));
    const [visto] = await seguimiento();
    expect((await post(patologa, `/api/estudios/${e.id}/interpretacion`, { pacienteId: e.pacienteId, resultado: 'anormal', clasificacion: 'HSIL' })).status).toBe(200);
    const r = await atender(e.id, { pacienteId: p.id, fechaLimite: visto.fechaLimite, resultado: visto.resultado });
    expect([r.status, ((await r.json()) as any).motivo]).toEqual([409, 'cambio']);
    const [ahora] = await seguimiento();
    expect(ahora.estudioId).toBe(e.id);
    expect((await atender(e.id, { pacienteId: p.id, fechaLimite: ahora.fechaLimite, resultado: ahora.resultado, interpretadoEn: ahora.interpretadoEn })).status).toBe(200);
    // Un renglón al que una caída vieja le dejó solo la fecha también se ve.
    await otro.zadd('seguimiento', 1, e.id);
    expect(await seguimiento()).toMatchObject([{ estudioId: e.id, paciente: { id: p.id } }]);
  });

  it.each([['Negativa'], [undefined]])('interpretar (%s) guarda aparte la clasificación que traía', async (clasificacion) => {
    const p = rosa(), e = estudio(p.id, { tipo: 'papanicolaou', resultado: 'pendiente', etapa: 'en-laboratorio', clasificacion: 'HSIL' });
    await v1(alta(p), est(e));
    expect((await post(patologa, `/api/estudios/${e.id}/interpretacion`, { pacienteId: e.pacienteId, resultado: 'normal', clasificacion })).status).toBe(200);
    const [x] = (await get(`/api/pacientes/${p.id}`)).estudios;
    expect(x).toMatchObject({ resultado: 'normal', declarado: { clasificacion: 'HSIL' } });
    expect(x.clasificacion).toBe(clasificacion);
  });

  it('no arranca con otra llave aunque las altas estén en claro y lo cifrado sea otra cosa', async () => {
    const { reiniciarLlave } = await import('../src/cifrado');
    const conLlave = (n?: number) => { if (n) process.env.CLAVE_DATOS = Buffer.alloc(32, n).toString('base64'); else delete process.env.CLAVE_DATOS; reiniciarLlave(); };
    const p = rosa();
    await v1(alta(p));
    try {
      const cifrados: [string, () => Promise<unknown>][] = [
        ['nota', () => v1(est(estudio(p.id, { nota: 'algo' })))],
        ['firma', () => v1(con(consentimiento(p.id)))],
        ['conflicto', async () => { const v = visita(p.id); await v1(vis(v)); await v1(vis({ ...v, motivo: 'otro' })); }],
      ];
      for (const [que, guardar] of cifrados) {
        await vaciar(); conLlave(); await v1(alta(p));
        conLlave(1); await guardar();
        conLlave(2); await expect(preparar(), que).rejects.toThrow(/CLAVE_DATOS/);
        conLlave(1); await preparar();
      }
      // Encendida la llave, vale desde el primer arranque: no hace falta que haya algo cifrado.
      await vaciar(); conLlave(1); await preparar();
      conLlave(2); await expect(preparar()).rejects.toThrow(/CLAVE_DATOS/);
      conLlave(); await expect(preparar()).rejects.toThrow(/CLAVE_DATOS/);
    } finally { conLlave(); }
  });

  it('un cursor que no existe se rechaza aunque haya decisiones después', async () => {
    const a = rosa(), b = ana(), c = paciente({ nombre: 'Celia', apellidoPaterno: 'Nava' });
    await v1(alta(a), alta(b), alta(c));
    await post(coord, '/api/duplicados/resolver', { a: a.id, b: b.id, decision: 'separar' });
    await post(coord, '/api/duplicados/resolver', { a: a.id, b: c.id, decision: 'separar' });
    const { decisiones: [primera, segunda] } = await get('/api/decisiones');
    expect((await get(`/api/decisiones?desde=${primera.cursor}`)).decisiones).toEqual([segunda]);
    await otro.xdel('decisiones', primera.cursor);
    const r = await coord.request(`/api/decisiones?desde=${primera.cursor}`);
    expect([r.status, ((await r.json()) as any).reiniciar]).toEqual([400, true]);
  });

  it('un BI-RADS 0 sigue en incompletos mientras la otra imagen no tenga resultado', async () => {
    const p = rosa(), cero = estudio(p.id, { resultado: 'pendiente', clasificacion: 'BI-RADS 0', fecha: '2026-11-19' }), otra = { tipo: 'ultrasonido', fecha: '2026-11-20' };
    await v1(alta(p), est(cero), est(estudio(p.id, { ...otra, resultado: 'pendiente' })));
    expect(await incompletos()).toMatchObject([{ estudioId: cero.id }]);
    await v1(est(estudio(p.id, { ...otra, resultado: 'normal' })));
    expect(await incompletos()).toEqual([]);
  });

  it('un estudio con fecha que no es fecha se rechaza, y una futura no regala días', async () => {
    const p = rosa(), e = estudio(p.id, { resultado: 'anormal' });
    await v1(alta(p));
    for (const fecha of ['', 'sin fecha']) expect((await v1(est({ ...e, fecha })))[0]).toMatchObject({ estado: 'rechazado', motivo: 'dato-invalido:estudio.fecha' });
    await v1(est({ ...e, fecha: '2099-01-01' }));
    expect(Date.parse((await seguimiento())[0].fechaLimite)).toBeLessThan(Date.now() + 60 * 86_400_000);
  });

  it('dice cuándo el resultado de un papanicolaou quedó por confirmar, también al repetirlo', async () => {
    const enf = comoRol(app, valkey, 'enfermeria'), p = rosa(), pap = (o: object) => est(estudio(p.id, { tipo: 'papanicolaou', ...o }));
    const subir = async (...eventos: Ev[]) => ((await (await post(enf, '/api/sync', { protocolo: 1, dispositivo: 'tel-1', eventos })).json()) as any).resultados as any[];
    const con = pap({ resultado: 'anormal' }), sin = pap({ resultado: 'pendiente', nota: 'algo' });
    expect((await subir(alta(p), con, sin)).map((r) => r.porConfirmar)).toEqual([undefined, true, undefined]);
    expect((await subir(conOtraLlave(con)))[0]).toMatchObject({ estado: 'repetido', porConfirmar: true });
    await post(patologa, `/api/estudios/${(con.estudio as any).id}/interpretacion`, { pacienteId: (con.estudio as any).pacienteId, resultado: 'normal' });
    expect((await subir(con))[0]).not.toHaveProperty('porConfirmar');
  });

  it.each([
    ['estudio', (id: string) => { const e = estudio(id); return [est(e), est({ ...e, nota: 'otra' })]; }],
    ['visita', (id: string) => { const v = visita(id); return [vis(v), vis({ ...v, motivo: 'otro' })]; }],
    ['consentimiento', (id: string) => { const k = consentimiento(id); return [con(k), con({ ...k, registradoPor: 'Otra' })]; }],
    ['alta', (id: string) => [alta(rosa({ id })), alta(rosa({ id, folio: 'OTRO-FOLIO' }))]],
  ] as [string, (id: string) => Ev[]][])('aceptar %s: si la ficha se corrigió después de verla, hay que volver a mirar', async (tipo, hacer) => {
    const p = rosa(), [primero, distinto] = hacer(p.id);
    await v1(tipo === 'alta' ? primero : alta(p), ...(tipo === 'alta' ? [] : [primero]), distinto);
    const [cf] = await get('/api/conflictos'), acepta = (version: number) => post(coord, `/api/conflictos/${cf.id}/resolver`, { decision: 'aceptar', visto: { pacienteId: p.id, version } });
    await v1(act(p.id, { nombre: 'Beatriz' }));
    const r = await acepta(cf.versionActual);
    expect([r.status, ((await r.json()) as any).motivo]).toEqual([409, 'cambio']);
    expect(await get('/api/conflictos')).toHaveLength(1);
    expect((await acepta(cf.versionActual + 1)).status).toBe(200);
    expect(await get('/api/conflictos')).toEqual([]);
  });

  it('un resultado urgente que chocó con uno a seis meses de la misma paciente se ve', async () => {
    const p = rosa(), e = estudio(p.id, { resultado: 'normal', clasificacion: 'BI-RADS 3' }), urgente = estudio(p.id, { resultado: 'anormal' });
    await v1(alta(p), est(e), est(urgente));
    await v1(est({ ...e, resultado: 'anormal', clasificacion: 'BI-RADS 5' }), est({ ...urgente, nota: 'otra' }));
    // El segundo ya se sigue con el mismo plazo: no hace falta repetirlo.
    expect(await incompletos()).toMatchObject([{ estudioId: e.id, motivo: 'en-conflicto' }]);
    expect(await incompletos()).toHaveLength(1);
  });

  it('atender exige decir qué se vio: de quién y con qué plazo', async () => {
    const a = rosa(), b = ana(), e = estudio(b.id, { resultado: 'anormal' });
    await v1(alta(a), alta(b), est(e));
    const [visto] = await seguimiento(), { fechaLimite, resultado } = visto;
    for (const body of [{}, { fechaLimite }, { pacienteId: b.id }]) expect((await post(coord, `/api/seguimiento/${e.id}/atendido`, body)).status).toBe(400);
    expect((await coord.request(`/api/seguimiento/${e.id}/atendido`, { method: 'POST', body: '{"fechaLimite":', headers: { 'content-type': 'application/json' } })).status).toBe(400);
    expect((await post(coord, '/api/duplicados/resolver', { a: a.id, b: b.id, decision: 'unir' })).status).toBe(200);
    for (const mal of [{ pacienteId: b.id, fechaLimite, resultado }, { pacienteId: a.id, fechaLimite }]) expect((await atender(e.id, mal)).status).toBe(409);
    expect(await seguimiento()).toHaveLength(1);
    expect((await atender(e.id, { pacienteId: a.id, fechaLimite, resultado })).status).toBe(200);
  });

  it('un seguimiento al que le falta su renglón dice bien por qué y queda en la bitácora de la paciente', async () => {
    const p = rosa(), e = estudio(p.id, { resultado: 'normal', clasificacion: 'BI-RADS 3' });
    await v1(alta(p), est(e));
    await otro.del(`seguimiento:estudio:${e.id}`);
    expect(await seguimiento()).toMatchObject([{ motivo: 'BI-RADS 3', paciente: { id: p.id } }]);
    expect((await atender(e.id)).status).toBe(200);
    expect((await get(`/api/bitacora?pacienteId=${p.id}`))[0]).toMatchObject({ tipo: 'seguimiento-atendido', estudioId: e.id });
  });

  it('al aceptar una visita con el id de la de otra paciente, sus estudios la siguen, también los que llegan después', async () => {
    const a = rosa(), b = ana(), v = visita(a.id), deB = visita(b.id, { id: v.id, comunidad: 'Naupan' });
    const [antes, despues] = [estudio(b.id, { visitaId: v.id }), estudio(b.id, { visitaId: v.id })], deA = estudio(a.id, { visitaId: v.id });
    await v1(alta(a), alta(b), vis(v), est(deA), vis(deB), est(antes));
    const [cf] = await get('/api/conflictos');
    expect((await post(coord, `/api/conflictos/${cf.id}/resolver`, await aceptar(coord, cf.id))).status).toBe(200);
    await v1(est(despues));
    const ficha = await get(`/api/pacientes/${b.id}`);
    expect(ficha.visitas).toMatchObject([{ id: cf.id, comunidad: 'Naupan' }]);
    expect(ficha.visitas[0]).not.toHaveProperty('visitaOriginal');
    expect(ficha.estudios.map((x: any) => x.visitaId)).toEqual([cf.id, cf.id]);
    expect((await get(`/api/pacientes/${a.id}`)).estudios[0].visitaId).toBe(v.id);
    expect((await v1(est(antes)))[0].estado).toBe('repetido');
  });

  it('una fecha que no existe en el calendario, o sin día, se rechaza', async () => {
    const p = rosa(), e = estudio(p.id);
    await v1(alta(p));
    for (const fecha of ['2026-02-31', '2026-02-31T10:00:00Z', '2026', '2026-11', '20 nov 2026'])
      expect((await v1(est({ ...e, fecha })))[0], fecha).toMatchObject({ estado: 'rechazado', motivo: 'dato-invalido:estudio.fecha' });
    for (const fecha of ['2024-02-29', '2026-10-31T23:30:00-06:00']) expect((await v1(est(estudio(p.id, { fecha }))))[0].estado, fecha).toBe('aplicado');
  });

  it('una conducta de rutina no es un resultado por confirmar', async () => {
    const enf = comoRol(app, valkey, 'enfermeria'), p = rosa(), pap = (conducta: string) => est(estudio(p.id, { tipo: 'papanicolaou', resultado: 'pendiente', conducta }));
    const r = ((await (await post(enf, '/api/sync', { protocolo: 1, dispositivo: 'tel-1', eventos: [alta(p), pap('rutina-1-anio'), pap('referencia')] })).json()) as any).resultados;
    expect(r.map((x: any) => x.porConfirmar)).toEqual([undefined, undefined, true]);
    expect(await incompletos()).toHaveLength(1);
  });

  it('un texto que parece cifrado no impide arrancar, y si la base mezcla llaves lo dice', async () => {
    const { reiniciarLlave } = await import('../src/cifrado');
    const conLlave = (n?: number) => { if (n) process.env.CLAVE_DATOS = Buffer.alloc(32, n).toString('base64'); else delete process.env.CLAVE_DATOS; reiniciarLlave(); };
    const p = rosa({ municipio: 'Referencia enc:v1:ABC' }), dicho = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await v1(alta(p)); await v1(est(estudio(p.id, { nota: 'vi enc:v1:ABC en la hoja' })));
      conLlave(1); await preparar();
      await otro.del('migracion:llave');
      await v1(est(estudio(p.id, { nota: 'con la uno' })));
      conLlave(2); await v1(est(estudio(p.id, { nota: 'con la dos' })));
      dicho.mockClear();
      await preparar();
      expect(dicho.mock.calls.flat().join(' ')).toMatch(/1 de 2 datos cifrados no se abren/);
    } finally { conLlave(); dicho.mockRestore(); }
  });

  it('cuando no se puede unir, dice por qué', async () => {
    const a = rosa(), b = ana(), c = paciente({ nombre: 'Celia', apellidoPaterno: 'Nava' });
    await v1(alta(a), alta(b), alta(c));
    const resolver = async (x: any, y: any, decision: string, versiones?: object) => { const r = await post(coord, '/api/duplicados/resolver', { a: x.id, b: y.id, decision, versiones }); return [r.status, ((await r.json()) as any).motivo]; };
    expect(await resolver(a, b, 'unir', { a: 1, b: 9 })).toEqual([409, 'cambio']);
    expect(await resolver(a, c, 'separar')).toEqual([200, undefined]);
    expect(await resolver(a, c, 'unir')).toEqual([409, 'distintas']);
    expect(await resolver(a, b, 'unir', { a: 1, b: 1 })).toEqual([200, undefined]);
    expect(await resolver(a, b, 'separar')).toEqual([409, 'ya-unida']);
  });

  it('unir las fichas no deshace la visita que coordinación ya acomodó', async () => {
    const a = rosa(), b = ana(), v = visita(a.id), deB = visita(b.id, { id: v.id, comunidad: 'Naupan' }), deA = estudio(a.id, { visitaId: v.id }), e = estudio(b.id, { visitaId: v.id });
    await v1(alta(a), alta(b), vis(v), est(deA), vis(deB), est(e));
    const [cf] = await get('/api/conflictos');
    await post(coord, `/api/conflictos/${cf.id}/resolver`, await aceptar(coord, cf.id));
    expect((await post(coord, '/api/duplicados/resolver', { a: a.id, b: b.id, decision: 'unir' })).status).toBe(200);
    const de = Object.fromEntries((await get(`/api/pacientes/${a.id}`)).estudios.map((x: any) => [x.id, x.visitaId]));
    expect(de).toEqual({ [deA.id]: v.id, [e.id]: cf.id });
  });

  it('dos visitas aceptadas con el mismo id de teléfono: cada estudio queda en la de su día', async () => {
    const a = rosa(), b = ana(), v = visita(a.id), el = (dia: string) => `2026-11-${dia}T16:00:00Z`;
    const [e1, e2] = [estudio(b.id, { visitaId: v.id, fecha: el('01') }), estudio(b.id, { visitaId: v.id, fecha: el('15') })];
    await v1(alta(a), alta(b), vis(v));
    const ids = [];
    for (const [dia, e] of [['01', e1], ['15', e2]] as const) {
      await v1(vis(visita(b.id, { id: v.id, fecha: el(dia) })), est(e));
      const [cf] = await get('/api/conflictos');
      expect((await post(coord, `/api/conflictos/${cf.id}/resolver`, await aceptar(coord, cf.id))).status).toBe(200);
      ids.push(cf.id);
    }
    const de = Object.fromEntries((await get(`/api/pacientes/${b.id}`)).estudios.map((x: any) => [x.id, x.visitaId]));
    expect(de).toEqual({ [e1.id]: ids[0], [e2.id]: ids[1] });
  });

  it('aceptar otra visita no se lleva los estudios de otro día que ya estaban en la primera', async () => {
    const a = rosa(), b = ana(), v = visita(a.id), el = (dia: string) => `2026-11-${dia}T16:00:00Z`, e = estudio(b.id, { visitaId: v.id, fecha: el('10') });
    await v1(alta(a), alta(b), vis(v), est(e));
    const ids = [];
    for (const dia of ['01', '11']) {
      await v1(vis(visita(b.id, { id: v.id, fecha: el(dia) })));
      const [cf] = await get('/api/conflictos');
      expect((await post(coord, `/api/conflictos/${cf.id}/resolver`, await aceptar(coord, cf.id))).status).toBe(200);
      ids.push(cf.id);
    }
    const ficha = await get(`/api/pacientes/${b.id}`);
    expect(ficha.estudios[0].visitaId).toBe(ids[0]);
    expect(Object.keys(ficha.visitas[1])).not.toContain('noSon');
  });

  it('avisar exige decir a quién: si la ficha se unió, hay que volver a mirar', async () => {
    const a = rosa(), b = ana(), e = estudio(b.id, { resultado: 'anormal' });
    await v1(alta(a), alta(b), est(e));
    expect((await post(coord, `/api/estudios/${e.id}/avisado`, {})).status).toBe(400);
    await post(coord, '/api/duplicados/resolver', { a: a.id, b: b.id, decision: 'unir' });
    const r = await post(coord, `/api/estudios/${e.id}/avisado`, { pacienteId: b.id });
    expect([r.status, ((await r.json()) as any).motivo]).toEqual([409, 'cambio']);
    expect((await get(`/api/pacientes/${a.id}`)).estudios[0].etapa).toBe('interpretado');
    expect((await post(coord, `/api/estudios/${e.id}/avisado`, { pacienteId: a.id })).status).toBe(200);
  });

  it('no se atiende con lo que se veía antes de que patología diera el resultado', async () => {
    const p = rosa(), e = estudio(p.id, { tipo: 'papanicolaou', resultado: 'pendiente', conducta: 'referencia' });
    await v1(alta(p), est(e));
    const [{ fechaLimite, resultado }] = await seguimiento();
    expect(resultado).toBe('pendiente');
    expect((await post(patologa, `/api/estudios/${e.id}/interpretacion`, { pacienteId: e.pacienteId, resultado: 'normal', nota: 'revisar en un año' })).status).toBe(200);
    expect((await post(coord, `/api/seguimiento/${e.id}/atendido`, { pacienteId: p.id, fechaLimite, resultado })).status).toBe(409);
    expect(await seguimiento()).toMatchObject([{ estudioId: e.id, resultado: 'normal' }]);
    expect((await atender(e.id)).status).toBe(200);
  });

  it('tampoco si patología confirmó el mismo resultado', async () => {
    const p = rosa(), e = estudio(p.id, { tipo: 'papanicolaou', resultado: 'normal', etapa: 'en-laboratorio', conducta: 'referencia' });
    await v1(alta(p), est(e));
    const [{ fechaLimite, resultado }] = await seguimiento(), visto = { pacienteId: p.id, fechaLimite, resultado };
    expect((await post(patologa, `/api/estudios/${e.id}/interpretacion`, { pacienteId: e.pacienteId, resultado: 'normal', clasificacion: 'Negativa', nota: 'nueva' })).status).toBe(200);
    expect((await post(coord, `/api/seguimiento/${e.id}/atendido`, visto)).status).toBe(409);
    expect((await atender(e.id)).status).toBe(200);
  });

  it('una llave que abre la minoría de los datos no se queda con la base', async () => {
    const { reiniciarLlave } = await import('../src/cifrado');
    const conLlave = (n?: number) => { if (n) process.env.CLAVE_DATOS = Buffer.alloc(32, n).toString('base64'); else delete process.env.CLAVE_DATOS; reiniciarLlave(); };
    const p = rosa();
    try {
      conLlave(1); await v1(alta(p), est(estudio(p.id, { nota: 'uno' })), est(estudio(p.id, { nota: 'dos' })));
      conLlave(2); await v1(est(estudio(p.id, { nota: 'tres' })));
      await otro.del('migracion:llave');
      await expect(preparar()).rejects.toThrow('CLAVE_DATOS no es la');
      expect(await otro.exists('migracion:llave')).toBe(0);
      conLlave(1); await preparar();
      expect(await otro.exists('migracion:llave')).toBe(1);
    } finally { conLlave(); }
  });

  it('aceptar un conflicto cuyo id ya usa otro registro sí lo guarda', async () => {
    const p = rosa(), e = estudio(p.id);
    await v1(alta(p), est(e)); await v1(est({ ...e, resultado: 'anormal' }));
    const [cf] = await get('/api/conflictos');
    await v1(est(estudio(p.id, { id: cf.id, tipo: 'ultrasonido' })));
    expect((await post(coord, `/api/conflictos/${cf.id}/resolver`, await aceptar(coord, cf.id))).status).toBe(200);
    expect(await get('/api/conflictos')).toEqual([]);
    expect((await get(`/api/pacientes/${p.id}`)).estudios.map((x: any) => x.resultado)).toEqual(['normal', 'normal', 'anormal']);
  });

  it('una fecha de nacimiento que no existe se rechaza, en el alta y al corregir', async () => {
    const p = rosa();
    for (const mal of [{ nacimiento: '1980-02-31' }, { nacimiento: '1980-13-01' }, { nacimiento: undefined, edad: 42, edadEn: '2026-02-31' }])
      expect((await v1(alta(rosa(mal))))[0], JSON.stringify(mal)).toMatchObject({ estado: 'rechazado', motivo: `dato-invalido:paciente.${mal.nacimiento ? 'nacimiento' : 'edadEn'}` });
    await v1(alta(p));
    expect((await v1(act(p.id, { nacimiento: '1980-02-31' })))[0].estado).toBe('rechazado');
    expect((await v1(act(p.id, { nacimiento: '1980-02-29' })))[0].estado).toBe('aplicado');
  });

  it('un alta que esta llave no puede abrir no se acepta a ciegas', async () => {
    const { reiniciarLlave } = await import('../src/cifrado');
    const conLlave = (n?: number) => { if (n) process.env.CLAVE_DATOS = Buffer.alloc(32, n).toString('base64'); else delete process.env.CLAVE_DATOS; reiniciarLlave(); };
    const p = rosa();
    try {
      conLlave(1); await v1(alta(p)); await v1(alta({ ...p, folio: 'ER-OTRO1' }));
      conLlave(2);
      const [cf] = await get('/api/conflictos');
      expect((await post(coord, `/api/conflictos/${cf.id}/resolver`, await aceptar(coord, cf.id))).status).toBe(503);
      expect(await get('/api/conflictos')).toHaveLength(1);
    } finally { conLlave(); }
  });

  it('entre dos propuestas del mismo estudio se ve la más urgente', async () => {
    const p = rosa(), e = estudio(p.id, { fecha: '2026-11-10T16:00:00Z' });
    await v1(alta(p), est(e));
    await v1(est({ ...e, clasificacion: 'BI-RADS 3' }));
    await v1(est({ ...e, fecha: '2026-11-12T16:00:00Z', resultado: 'anormal', clasificacion: 'BI-RADS 5' }));
    expect(await incompletos()).toMatchObject([{ estudioId: e.id, fecha: '2026-11-12T16:00:00Z', motivo: 'en-conflicto' }]);
  });

  it('un toque no es una firma', async () => {
    const p = rosa(), firma = (...trazos: number[][][]) => con(consentimiento(p.id, { firma: { metodo: 'dedo', trazos } }));
    await v1(alta(p));
    expect((await v1(firma([[0.5, 0.5], [0.505, 0.505]], [[0.9, 0.9]])))[0]).toMatchObject({ estado: 'rechazado', motivo: 'dato-invalido:consentimiento.firma.trazos' });
    expect((await v1(firma([[0.5, 0.5], [0.52, 0.5]])))[0].estado).toBe('aplicado');
  });

  it('enfermería recibe de qué ficha venía cada estudio y visita', async () => {
    const a = rosa(), b = ana();
    await v1(alta(a), alta(b), est(estudio(b.id)), vis(visita(b.id)));
    await post(coord, '/api/duplicados/resolver', { a: a.id, b: b.id, decision: 'unir' });
    const x = await (await comoRol(app, valkey, 'enfermeria').request(`/api/pacientes/${a.id}`)).json() as any;
    expect([x.estudios[0].fichaOriginal, x.visitas[0].fichaOriginal]).toEqual([b.id, b.id]);
  });

  it('una imagen con resultado se puede avisar aunque el teléfono la dejara en «tomado»', async () => {
    const p = rosa(), e = estudio(p.id, { resultado: 'anormal', etapa: 'tomado' });
    await v1(alta(p), est(e));
    expect((await get(`/api/pacientes/${p.id}`)).estudios[0].etapa).toBe('interpretado');
    expect(await (await comoRol(app, valkey, 'enfermeria').request('/api/seguimiento')).json()).toMatchObject([{ estudioId: e.id }]);
    expect((await post(coord, `/api/estudios/${e.id}/avisado`, { pacienteId: p.id })).status).toBe(200);
  });
});
