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
const { comoRol } = await import('./ayuda');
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
  if (enV1(eventos)) for (const [cuenta, estado] of [['aplicados', 'aplicado'], ['repetidos', 'repetido']] as const) j[cuenta] = j.resultados.filter((x: any) => x.estado === estado).length;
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
const casos: { nombre: string; antes: Ev[]; ev: Ev; revisar: () => Promise<void> }[] = [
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
];

describe.each(casos)('caída a la mitad · $nombre', ({ antes, ev, revisar }) => {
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
      expect(await bitacoraDe(ev.llave)).toHaveLength(1);
    }
    expect(n).toBeGreaterThan(1);
  });

  it('Valkey aplicó pero la respuesta se perdió y la conexión reenvía el comando', async () => {
    const esperado = await limpia();
    await vaciar();
    await sync(...antes);
    // El cliente de Valkey reenvía solo lo que quedó sin respuesta al reconectar:
    // la primera escritura del evento llega dos veces.
    let listo = false;
    (valkey as any).sendCommand = (cmd: any, stream: any) => {
      if (listo || !['set', 'eval', 'evalsha'].includes(cmd.name)) return enviarOriginal(cmd, stream);
      listo = true;
      (otro as any).call(cmd.name, ...cmd.args).then(() => enviarOriginal(cmd, stream));
      return cmd.promise;
    };
    try { await sync(ev); } finally { (valkey as any).sendCommand = enviarOriginal; }
    expect(listo).toBe(true);
    expect(await foto()).toEqual(esperado);
  });

  it('dos o más peticiones simultáneas con el mismo evento dejan un solo efecto', async () => {
    const esperado = await limpia();
    await vaciar();
    await sync(...antes);
    const rs = await Promise.all(Array.from({ length: 8 }, () => sync(ev)));
    expect(rs.reduce((n, r) => n + r.aplicados, 0)).toBe(1);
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
  it.each([
    ['alta', () => [alta(vecina), alta({ ...vecina, nombre: 'Otra', comunidad: 'Naupan' })]],
    ['estudio', () => { const e = estudio(vecina.id); return [est(e), est({ ...e, resultado: 'anormal', nota: 'masa espiculada' })]; }],
    ['visita', () => { const v = visita(vecina.id); return [vis(v), vis({ ...v, comunidad: 'Naupan' })]; }],
    ['consentimiento', () => { const c = consentimiento(vecina.id); return [con(c), con({ ...c, firma: { metodo: 'mouse', trazos: [[[0, 0], [1, 1]]] } })]; }],
  ])('%s: no pisa lo guardado y deja una entrada en la bitácora, sin datos clínicos', async (tipo, hacer) => {
    const [original, distinto] = hacer();
    if (tipo !== 'alta') await sync(alta(vecina));
    await sync(original);
    const { eventos: _, ...antes } = await foto();
    expect(await sync(distinto)).toMatchObject({ aplicados: 0, repetidos: 1 });
    await sync(distinto); // el reintento no deja otra
    const { eventos, [`sync:envio:${distinto.llave}`]: __, ...despues } = await foto();
    // Lo único nuevo: la anotación de que ese contenido ya dejó su rastro.
    const anotado = Object.keys(despues.huellas).filter((k) => k.startsWith('distinto:'));
    expect(anotado).toHaveLength(1);
    delete despues.huellas[anotado[0]];
    expect(despues).toEqual(antes);
    const rastro = await bitacoraDe(distinto.llave);
    expect(rastro).toHaveLength(1);
    expect(rastro[0]).toContain('reenvio-distinto');
    expect(rastro[0]).toContain(vecina.id);
    expect(JSON.stringify(rastro)).not.toMatch(/anormal|espiculada|Otra|Naupan/);
    expect((await get(`/api/bitacora?pacienteId=${vecina.id}`))[0]).toMatchObject({ tipo: 'reenvio-distinto', dispositivo: 'tel-1' });
    // El original, reenviado, sigue siendo un repetido sin rastro nuevo.
    await sync(conOtraLlave(original));
    expect((await foto()).eventos).toEqual(eventos);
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

  it('otra corrección con la misma llave no borra el aviso de la original', async () => {
    const choca = act(vecina.id, { edad: 47 }, 1, 'enf-2');
    const distinta = { ...choca, actualizacion: { ...(choca.actualizacion as object), campos: { edad: 50 } } };
    await sync(alta(vecina), act(vecina.id, { edad: 46 }), choca);
    await sync(distinta);
    expect(await sync(choca)).toMatchObject({ repetidos: 1, conflictos: [{ pacienteId: vecina.id, campos: ['edad'] }] });
    await sync(distinta);
    expect((await bitacoraDe(choca.llave)).filter((c) => c.includes('reenvio-distinto'))).toHaveLength(1);
    expect(await get('/api/conflictos')).toHaveLength(1);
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
    .filter((c) => c.falla.includes('bitácora') || ['alta', 'estudio'].includes(c.ev.tipo));
  it.each(combinaciones)('$nombre, y $falla: no escribe nada y el reintento lo completa', async ({ antes, ev, falla }) => {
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
    expect(await sync(ev)).toMatchObject({ aplicados: 1 });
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

  it('una corrección con la misma llave y otro contenido no se vuelve a evaluar: deja rastro, no un conflicto falso', async () => {
    const ev = act(vecina.id, { edad: 46 });
    await sync(alta(vecina), ev);
    expect(await sync({ ...ev, actualizacion: { ...(ev.actualizacion as object), campos: { edad: 50 } } })).toMatchObject({ aplicados: 0, repetidos: 1, conflictos: [] });
    expect(await get('/api/conflictos')).toEqual([]);
    expect((await bitacoraDe(ev.llave)).map((c) => c.includes('reenvio-distinto'))).toEqual([false, true]);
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
    let n = 1;
    for (; ; n++) {
      await montar();
      const revivir = caerEn(n);
      const r = await preparar().then(() => 'bien', () => 'cayó');
      if (!revivir()) break;
      if (r === 'cayó') expect(await otro.exists('migracion:edad-v1'), `caída en la escritura ${n}`).toBe(0);
      await preparar();
      expect(await foto(), `caída en la escritura ${n}`).toEqual(esperado);
    }
    expect(n).toBeGreaterThan(6);
  }, 120_000); // arranca la API dos veces por cada escritura

  it('una corrección que entra a media migración no se pisa', async () => {
    await montar();
    let cruzo = false;
    (valkey as any).sendCommand = (cmd: any, stream: any) => {
      if (cruzo || cmd.name !== 'eval' || !cmd.args.some((x: unknown) => String(x) === `paciente:${sinFecha.id}`)) return enviarOriginal(cmd, stream);
      cruzo = true;
      sync(act(sinFecha.id, { edad: 50, edadEn: '2026-11-30', nombre: 'Amelia' })).then(() => enviarOriginal(cmd, stream), (e) => cmd.reject(e));
      return cmd.promise;
    };
    try { await preparar(); } finally { (valkey as any).sendCommand = enviarOriginal; }
    expect(cruzo).toBe(true);
    expect(await otro.hgetall(`paciente:${sinFecha.id}`)).toMatchObject({ edad: '50', edadEn: '2026-11-30', nombre: 'Amelia', idExterno: 'X-1', version: '2' });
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
