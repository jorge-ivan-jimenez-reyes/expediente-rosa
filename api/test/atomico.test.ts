// PR-08: cada evento de /api/sync se aplica entero o no se aplica, y reenviarlo no
// cambia nada. Valkey real en la DB 7 (se limpia).
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import Valkey from 'iovalkey';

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

const paciente = (o: Record<string, unknown>) => ({
  id: randomUUID(), folio: 'F-1', consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-1', creada: '2026-11-21T10:00:00Z', comunidad: 'Tuxpan', ...o,
});
const estudio = (pacienteId: string, o: Record<string, unknown> = {}) => ({
  id: randomUUID(), pacienteId, tipo: 'mastografia', fecha: '2026-11-21', resultado: 'normal', registradoPor: 'med-1', ...o,
});
const visita = (pacienteId: string, o: Record<string, unknown> = {}) => ({
  id: randomUUID(), pacienteId, fecha: '2026-11-21T09:00:00-06:00', comunidad: 'Tuxpan', registradaPor: 'enf-1', ...o,
});
type Ev = { llave: string; tipo: string } & Record<string, unknown>;
const alta = (p: object): Ev => ({ llave: randomUUID(), tipo: 'alta', paciente: p });
const est = (e: object): Ev => ({ llave: randomUUID(), tipo: 'estudio', estudio: e });
const vis = (v: object): Ev => ({ llave: randomUUID(), tipo: 'visita', visita: v });
const act = (pacienteId: string, campos: object, versionBase = 1, autor = 'enf-1'): Ev => ({ llave: randomUUID(), tipo: 'actualizacion', actualizacion: { pacienteId, campos, versionBase, autor } });
const conOtraLlave = (ev: Ev): Ev => ({ ...ev, llave: randomUUID() });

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

// --- Caída inyectada: la n-ésima escritura y todo lo que sigue ya no llegan a Valkey,
// como si el proceso hubiera muerto justo antes. Un MULTI cuenta como una escritura.
const ESCRIBE = new Set(['set', 'hset', 'hsetnx', 'hincrby', 'sadd', 'srem', 'zadd', 'zrem', 'rpush', 'xadd', 'expire', 'publish', 'multi', 'eval', 'evalsha']);
const enviarOriginal = valkey.sendCommand.bind(valkey);
function caerEn(n: number) {
  let cuenta = 0, muerto = false, enMulti = false;
  (valkey as any).sendCommand = (cmd: any, stream: any) => {
    const deLaSesion = String(cmd.args[0]).startsWith('sesion:'); // renovar la sesión no es del evento
    if (!enMulti && !deLaSesion && ESCRIBE.has(cmd.name) && ++cuenta === n) muerto = true;
    if (cmd.name === 'multi') enMulti = true;
    if (cmd.name === 'exec') enMulti = false;
    if (muerto) { cmd.reject(new Error('caída inyectada')); return cmd.promise; }
    return enviarOriginal(cmd, stream);
  };
  return () => { (valkey as any).sendCommand = enviarOriginal; return muerto; };
}

// Todo lo que hay en la base, comparable entre corridas: sin ids del stream y con el
// id de cada conflicto (aleatorio) cambiado por su posición.
async function foto() {
  const out: Record<string, unknown> = {};
  for (const k of (await otro.keys('*')).sort()) {
    if (/^(usuario|sesion|dispositivo|limite):/.test(k)) continue; // de quien entra, no del evento
    const t = await otro.type(k);
    if (t === 'string') out[k] = await otro.get(k);
    else if (t === 'hash') out[k] = Object.fromEntries(Object.entries(await otro.hgetallBuffer(k)).map(([c, v]) => [c, c === 'v' ? v.toString('hex') : v.toString()]).sort());
    else if (t === 'set') out[k] = (await otro.smembers(k)).sort();
    else if (t === 'list') out[k] = await otro.lrange(k, 0, -1);
    else if (t === 'zset') out[k] = await otro.zrange(k, 0, -1, 'WITHSCORES');
    else if (t === 'stream') out[k] = ((await otro.xrange(k, '-', '+')) as [string, string[]][]).map(([, campos]) => campos.join(' '));
    else throw new Error(`tipo ${t} sin comparar`);
  }
  let texto = JSON.stringify(out, null, 1);
  for (const [i, id] of (await otro.zrange('conflictos', 0, -1)).entries()) texto = texto.replaceAll(id, `conflicto-${i}`);
  return JSON.parse(texto);
}
const bitacoraDe = async (llave: string) => ((await otro.xrange('eventos', '-', '+')) as [string, string[]][]).filter(([, c]) => c.includes(llave)).map(([, c]) => c);

// La base 0 (la de la demo) la rechaza test/preparar.ts antes de cargar este archivo.
// Vacía la base pero conserva las cuentas y sesiones: entrar de nuevo cuesta un scrypt cada vez.
async function vaciar() {
  const llaves = (await otro.keys('*')).filter((k) => /^(usuario|sesion):/.test(k));
  const copias = await Promise.all(llaves.map(async (k) => [k, await otro.dumpBuffer(k), await otro.pttl(k)] as const));
  await otro.flushdb();
  for (const [k, copia, ttl] of copias) await otro.restore(k, Math.max(0, ttl), copia!);
}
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
    expect((await mandar([ev])).status).toBe(500);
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
