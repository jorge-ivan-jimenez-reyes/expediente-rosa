// Lecturas largas con escrituras en medio, índices rotos y arranque: lo que se contesta es de antes o de
// después de cada cambio, nunca una mezcla. Valkey real en la DB 8 (se limpia).
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Valkey from 'iovalkey';
import { reiniciarLlave } from '../src/cifrado';
import { inyectar, paciente, estudio, visita, alta, est, vis, act, con, consentimiento } from './fallas';

const URL_PRUEBA = process.env.VALKEY_URL_TEST_CRUCES ?? new URL('/8', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
if (!/^rediss?:\/\/[^/?#]+\/8$/.test(URL_PRUEBA)) throw new Error('estas pruebas limpian la base: la URL debe terminar en /8'); // nunca borrar la DB de la demo
process.env.VALKEY_URL = URL_PRUEBA;
delete process.env.CLAVE_DATOS;

const { default: app, valkey, cerrar, preparar, esperarLlave } = await import('../src/index');
const { comoRol } = await import('./ayuda');
const coord = comoRol(app, valkey, 'coordinacion'), medico = comoRol(app, valkey, 'medico'), enfermera = comoRol(app, valkey, 'enfermeria'), patologa = comoRol(app, valkey, 'patologia');
const otro = new Valkey(URL_PRUEBA);
const { enviarOriginal, restaurar: reconectar, vaciar } = inyectar(valkey, otro);
const lotes: Record<string, (...a: unknown[]) => any> = { pipeline: valkey.pipeline.bind(valkey) as any, multi: valkey.multi.bind(valkey) as any };
const restaurar = () => { reconectar(); Object.assign(valkey, lotes); };

vi.spyOn(console, 'error').mockImplementation(() => {});
beforeEach(vaciar);
afterEach(restaurar);
afterAll(async () => { await otro.flushdb(); await otro.quit(); await cerrar(); });

type Quien = typeof coord;
type Ficha = { id: string };
const post = (ruta: string, body: object, quien: Quien = coord) => quien.request(ruta, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function get(ruta: string, quien: Quien = coord): Promise<any> {
  const r = await quien.request(ruta);
  expect(r.status, ruta).toBe(200);
  return r.json();
}
async function sync(...eventos: object[]) {
  const r = await post('/api/sync', { protocolo: 1, dispositivo: 'tel-1', eventos });
  expect(r.status).toBe(200);
  const j = await r.json() as any;
  expect(j.resultados.map((x: any) => x.estado)).not.toContain('rechazado');
  return j;
}
const unir = async (a: Ficha, b: Ficha) => expect((await post('/api/duplicados/resolver', { a: a.id, b: b.id, decision: 'unir' })).status).toBe(200);
const ids = (xs: Ficha[]) => xs.map((x) => x.id);

/** Una vez (o siempre), antes de que salga el comando que cumple `cual`, corre `hacer` completo. Si va en un pipeline, antes de todo el pipeline. */
function antesDe(cual: (nombre: string, args: string[]) => boolean, hacer: () => Promise<unknown>, siempre = false) {
  let veces = 0, dentro = false;
  const toca = (cmds: any[]) => !dentro && (!veces || siempre) && cmds.some((c) => cual(c.name, c.args.map(String)));
  const correr = async () => { veces++; dentro = true; try { await hacer(); } finally { dentro = false; } };
  (valkey as any).sendCommand = (cmd: any, stream: any) => {
    if (stream?.isPipeline || !toca([cmd])) return enviarOriginal(cmd, stream);
    correr().then(() => enviarOriginal(cmd, stream), (e) => cmd.reject(e));
    return cmd.promise;
  };
  for (const [nombre, abrir] of Object.entries(lotes)) (valkey as any)[nombre] = (...a: unknown[]) => {
    const p = abrir(...a), exec = p.exec.bind(p);
    p.exec = async () => { if (toca(p._queue)) await correr(); return exec(); };
    return p;
  };
  return () => veces;
}
/** Qué se le pidió a Valkey y cuántos comandos llegaron a estar esperando a la vez. */
function contar() {
  const n: Record<string, number> = {}, pedidos: string[][] = [];
  let ahora = 0, maximo = 0;
  (valkey as any).sendCommand = (cmd: any, stream: any) => {
    n[cmd.name] = (n[cmd.name] ?? 0) + 1; pedidos.push([cmd.name, ...cmd.args.map(String)]);
    maximo = Math.max(maximo, ++ahora);
    cmd.promise.then(() => ahora--, () => ahora--);
    return enviarOriginal(cmd, stream);
  };
  return { n, pedidos, maximo: () => maximo };
}
/** Fichas escritas directo, sin buscar duplicadas. Devuelve los ids en el orden en que los recorre la API. */
async function gente(n: number, comunidad = 'Tuxpan') {
  const m = otro.pipeline();
  for (let i = 0; i < n; i++) {
    const id = `persona-${String(i).padStart(5, '0')}`;
    m.hset(`paciente:${id}`, { id, folio: `P-${i}`, nombre: 'Rosa', apellidoPaterno: 'Ficticia', comunidad, municipio: 'Tuxpan, Jalisco', creada: '2026-11-21', version: '1' });
    m.sadd('pacientes', id).sadd(`pacientes:comunidad:${comunidad.toLowerCase()}`, id);
  }
  await m.exec();
  return otro.smembers('pacientes');
}
const conLlave = (n?: number) => { if (n) process.env.CLAVE_DATOS = Buffer.alloc(32, n).toString('base64'); else delete process.env.CLAVE_DATOS; reiniciarLlave(); };

const persona = { apellidoPaterno: 'Hernández', apellidoMaterno: 'Velázquez', nacimiento: '1980-03-02' };
const buscar = (o: object, quien: Quien = enfermera) => get(`/api/buscar?${new URLSearchParams({ nombre: 'María', ...persona, ...o } as Record<string, string>)}`, quien);

describe('buscar enseña la ficha que se comparó', () => {
  const b = paciente({ nombre: 'María', ...persona }), otraSenora = paciente({ nombre: 'Zoila', apellidoPaterno: 'Quiñones', nacimiento: '1955-01-01' });

  it('una ficha que por dentro dice ser otra no presta sus parecidos: ni al buscar ni en la cola', async () => {
    await sync(alta(b), alta(otraSenora));
    await otro.hset(`paciente:${b.id}`, 'id', otraSenora.id);
    // Con el índice listo, la otra señora sale como vecina lejana: está bien, si es con sus datos y su puntaje.
    for (const r of (await buscar({})).resultados) {
      expect([r.paciente.id, r.paciente.nombre, r.posible]).toEqual([otraSenora.id, 'Zoila', false]);
      expect(r.puntaje).toBeLessThan(0.5);
    }
    expect((await sync(alta(paciente({ nombre: 'María', ...persona })))).posiblesDuplicados).toEqual([]);
    expect(await otro.zcard('duplicados')).toBe(0);
  });

  it('si la corrigen a media búsqueda, el puntaje y las razones son de lo que se enseña', async () => {
    await sync(alta(b));
    const cruzo = antesDe((c, [k]) => c === 'hgetall' && k === `paciente:${b.id}`, () => sync(act(b.id, { nombre: 'Zoila', apellidoPaterno: 'Quiñones', nacimiento: '1955-01-01' })));
    const { resultados } = await buscar({});
    expect(cruzo()).toBeGreaterThan(0);
    for (const r of resultados) {
      expect(r.paciente.nombre).toBe('Zoila');
      expect(r.razones).toEqual([]);
      expect(r.posible).toBe(false);
    }
  });

  it('si la unen a media búsqueda sale la que quedó, también cuando solo se pide una', async () => {
    const a = paciente({ nombre: 'Maria', ...persona, apellidoMaterno: 'Soto' });
    await sync(alta(a), alta(b));
    expect(ids((await buscar({ k: '1' })).resultados.map((r: any) => r.paciente))).toEqual([b.id]);
    const cruzo = antesDe((c, [k]) => c === 'hgetall' && k === `paciente:${b.id}`, () => unir(a, b));
    expect(ids((await buscar({ k: '1' })).resultados.map((r: any) => r.paciente))).toEqual([a.id]);
    expect(cruzo()).toBeGreaterThan(0);
  });

  it('si la ficha ya no está, no contesta 500 ni una paciente vacía', async () => {
    await sync(alta(b));
    for (const quien of [enfermera, medico]) {
      const copia = await otro.dumpBuffer(`paciente:${b.id}`);
      antesDe((c, [k]) => c === 'hgetall' && k === `paciente:${b.id}`, () => otro.del(`paciente:${b.id}`));
      expect((await buscar({}, quien)).resultados).toEqual([]);
      restaurar();
      await otro.restore(`paciente:${b.id}`, 0, copia!);
    }
  });
});

describe('una unión a la mitad de una lectura larga', () => {
  const N = 1200; // más de dos lotes, también en las listas que van de 500 en 500
  // `primero`: la que se lee antes. El estudio está siempre en b.
  const casos = [['a se lee antes que b', true], ['b se lee antes que a', false]] as const;
  async function montar(aPrimero: boolean, o: object) {
    const orden = await gente(N), [x, y] = [orden[3]!, orden[N - 100]!];
    const [a, b] = (aPrimero ? [x, y] : [y, x]).map((id) => ({ id }));
    const v = visita(b!.id), e = estudio(b!.id, { visitaId: v.id, ...o });
    await sync(vis(v), est(e));
    // El último lote todavía no se pide cuando ya se contestó el primero.
    const enMedio = () => antesDe((c, args) => /^(hgetall|hmget|lrange)$/.test(c) && args[0]!.startsWith(`paciente:${orden[N - 1]}`), () => unir(a!, b!));
    return { a: a!, b: b!, e, v, enMedio };
  }

  it.each(casos)('el resumen cuenta el estudio una vez: %s', async (_, aPrimero) => {
    const { enMedio } = await montar(aPrimero, { resultado: 'anormal' }), cruzo = enMedio();
    // El cálculo completo es el que lee a todas; el rápido lee las sumas de un golpe y tiene que dar lo mismo.
    const cuentas = { personasUnicas: N - 1, visitas: 1, anormales: 1, estudios: { total: 1 } };
    expect(await get('/api/resumen?completo=1')).toMatchObject(cuentas);
    expect(cruzo()).toBe(1);
    // `gente` escribe directo, sin anotar: las sumas se rehacen como al arrancar.
    await (await import('../src/index')).reconstruirResumen();
    expect(await get('/api/resumen')).toMatchObject(cuentas);
  });

  it.each(casos)('lo que hay que avisar sale una vez: %s', async (_, aPrimero) => {
    const { a, e, enMedio } = await montar(aPrimero, { resultado: 'anormal' }), cruzo = enMedio();
    expect((await get('/api/seguimiento', enfermera)).map((x: any) => [x.estudioId, x.paciente.id])).toEqual([[e.id, a.id]]);
    expect(cruzo()).toBe(1);
  });

  it.each(casos)('los incompletos salen una vez: %s', async (_, aPrimero) => {
    const { a, e, enMedio } = await montar(aPrimero, { resultado: 'pendiente', clasificacion: 'BI-RADS 0' }), cruzo = enMedio();
    expect((await get('/api/seguimiento/incompletos')).map((x: any) => [x.estudioId, x.paciente.id])).toEqual([[e.id, a.id]]);
    expect(cruzo()).toBe(1);
  });

  it.each(casos)('la jornada cuenta el pendiente una vez: %s', async (_, aPrimero) => {
    const { enMedio } = await montar(aPrimero, { tipo: 'papanicolaou', resultado: 'pendiente' });
    expect((await post('/api/jornadas', { comunidad: 'Tuxpan', estado: 'Jalisco', fecha: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date()) })).status).toBe(201);
    const cruzo = enMedio();
    expect(await get('/api/jornadas')).toMatchObject([{ pacientesPrevias: N - 1, estudiosPendientes: 1 }]);
    expect(cruzo()).toBe(1);
  });

  it('la cola de patología no pierde el papanicolaou', async () => {
    const [a, b] = [paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), paciente({ nombre: 'Luz', apellidoPaterno: 'Mora' })], e = estudio(b.id, { tipo: 'papanicolaou', resultado: 'pendiente' });
    await sync(alta(a), alta(b), est(e));
    const cruzo = antesDe((c, [k]) => c === 'hgetall' && k === `paciente:${b.id}`, () => unir(a, b));
    expect((await get('/api/patologia', patologa)).map((x: any) => [x.estudio.id, x.paciente.id])).toEqual([[e.id, a.id]]);
    expect(cruzo()).toBe(1);
  });

  it('el seguimiento del médico no mezcla lo de antes con lo de después', async () => {
    const [a, b] = [paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), paciente({ nombre: 'Luz', apellidoPaterno: 'Mora' })], e = estudio(b.id, { resultado: 'anormal' });
    await sync(alta(a), alta(b), est(e));
    const cruzo = antesDe((c, [k]) => /^hm?get$/.test(c) && k === 'estudios:paciente', () => unir(a, b));
    expect((await get('/api/seguimiento', medico)).map((x: any) => [x.estudioId, x.paciente.id])).toEqual([[e.id, a.id]]);
    expect(cruzo()).toBe(1);
  });

  it('el teléfono no baja una ficha con la visita de otra', async () => {
    const [a, b] = [paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), paciente({ nombre: 'Luz', apellidoPaterno: 'Mora' })], v = visita(b.id), e = estudio(b.id);
    const bajar = [() => get('/api/pacientes?comunidad=Tuxpan', enfermera), async () => [await get(`/api/pacientes/${b.id}`, enfermera), await get(`/api/pacientes/${a.id}`, enfermera)]];
    for (const [i, hacer] of bajar.entries()) {
      await vaciar();
      await sync(alta(a), alta(b), vis(v), est(e));
      const cruzo = antesDe((c, [k]) => c === 'hgetall' && k === `visita:${v.id}`, () => unir(a, b));
      const fichas = await hacer();
      expect(cruzo()).toBe(1);
      for (const p of fichas) for (const x of [...p.visitas, ...p.estudios]) expect(x.pacienteId).toBe(p.id);
      expect(ids(fichas.filter((p: any) => !p.fusionadaEn))).toEqual([a.id]);
      expect(fichas.find((p: any) => p.id === a.id)).toMatchObject({ visitas: [{ id: v.id }], estudios: [{ id: e.id }] });
      if (i === 0) expect(fichas).toHaveLength(1);
      restaurar();
    }
  });

  it('si no dejan de unir fichas, pide volver a intentar en vez de contestar algo a medias', async () => {
    await sync(alta(paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' })));
    const veces = antesDe((c, [k]) => c === 'smembers' && k === 'pacientes', () => otro.xadd('decisiones', '*', 'tipo', 'unir', 'a', 'x', 'b', 'y'), true);
    const r = await coord.request('/api/resumen?completo=1');
    expect([r.status, await r.json()]).toEqual([503, { error: expect.any(String), reintentable: true }]);
    expect(veces()).toBeLessThan(10);
  });
});

describe('estudios que el índice no conoce', () => {
  it('se buscan todos en una sola pasada, por lotes, y el índice queda al día', async () => {
    const orden = await gente(600), es = orden.slice(0, 40).map((id) => estudio(id, { resultado: 'anormal' }));
    await sync(...es.map((e) => est(e)));
    await otro.del('estudios:paciente');
    const { n, maximo } = contar();
    expect((await get('/api/seguimiento', medico)).map((x: any) => x.estudioId).sort()).toEqual(ids(es).sort());
    expect(n.smembers).toBe(1);
    expect(n.lrange).toBeLessThanOrEqual(600 + 40);
    expect(maximo()).toBeLessThanOrEqual(500);
    restaurar();
    expect(await otro.hgetall('estudios:paciente')).toEqual(Object.fromEntries(es.map((e) => [e.id, e.pacienteId])));
  });

  it('corregir el índice no pisa lo que una unión acaba de mover', async () => {
    const [a, b] = [paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), paciente({ nombre: 'Luz', apellidoPaterno: 'Mora' })], e = estudio(b.id, { resultado: 'anormal' });
    await sync(alta(a), alta(b), est(e));
    await otro.del('estudios:paciente');
    const cruzo = antesDe((c, args) => /^(hset|eval)$/.test(c) && args.includes('estudios:paciente') && args.includes(e.id), () => unir(a, b));
    await get('/api/seguimiento', medico);
    expect(cruzo()).toBe(1);
    expect(await otro.hget('estudios:paciente', e.id)).toBe(a.id);
  });

  it('manda la ficha donde está el estudio, no la que quedó anotada en el seguimiento', async () => {
    const [a, b] = [paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), paciente({ nombre: 'Luz', apellidoPaterno: 'Mora' })], e = estudio(b.id, { resultado: 'anormal' });
    await sync(alta(a), alta(b), est(e));
    await otro.hset(`seguimiento:estudio:${e.id}`, 'pacienteId', a.id);
    const [f] = await get('/api/seguimiento', medico);
    expect(f).toMatchObject({ estudioId: e.id, paciente: { id: b.id, nombre: 'Luz' } });
    // Y se puede atender con lo que se vio, no con la otra.
    const atender = (pacienteId: string) => post(`/api/seguimiento/${e.id}/atendido`, { pacienteId, fechaLimite: f.fechaLimite, resultado: f.resultado }, medico);
    expect((await atender(a.id)).status).toBe(409);
    expect((await atender(b.id)).status).toBe(200);
    expect(await otro.exists('seguimiento', `seguimiento:estudio:${e.id}`)).toBe(0);
  });
});

describe('arranque', () => {
  it.each([['patologia-v1', 'al escribir'], ['patologia-v1', 'antes de leer'], ['seguimiento-v1', 'al escribir'], ['seguimiento-v1', 'antes de leer']])('una unión durante %s, %s, no deja el estudio fuera ni a nombre de la que se cerró', async (cual, cuando) => {
    const [a, b] = [paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), paciente({ nombre: 'Luz', apellidoPaterno: 'Mora' })];
    const e = estudio(b.id, cual === 'patologia-v1' ? { tipo: 'papanicolaou', resultado: 'pendiente' } : { resultado: 'anormal' });
    await sync(alta(a), alta(b), est(e));
    await otro.del('estudios:paciente', 'patologia:pendientes', 'seguimiento', `seguimiento:estudio:${e.id}`); // como antes de que existieran
    const llave = cual === 'patologia-v1' ? 'estudios:paciente' : `seguimiento:estudio:${e.id}`;
    // Antes de leer: a ya se revisó sin el estudio, y cuando le toca a b su lista está vacía.
    if (cuando === 'antes de leer') await otro.set(`migracion:${cual === 'patologia-v1' ? 'seguimiento-v1' : 'patologia-v1'}`, 'x');
    await otro.set('migracion:llave', 'x'); // la llave ya se conoce: no se recorre la base para comprobarla
    const cruzo = cuando === 'al escribir' ? antesDe((c, args) => /^(hset|eval)$/.test(c) && args.includes(llave) && args.includes(e.id), () => unir(a, b))
      : antesDe((c, [k]) => c === 'lrange' && k === `paciente:${b.id}:estudios`, () => unir(a, b));
    await preparar();
    expect(cruzo()).toBe(1);
    expect(await otro.hget('estudios:paciente', e.id)).toBe(a.id);
    if (cual === 'patologia-v1') expect((await get('/api/patologia', patologa)).map((x: any) => [x.estudio.id, x.paciente.id])).toEqual([[e.id, a.id]]);
    else {
      expect(await otro.hget(`seguimiento:estudio:${e.id}`, 'pacienteId')).toBe(a.id);
      expect((await get('/api/seguimiento', medico)).map((x: any) => [x.estudioId, x.paciente.id])).toEqual([[e.id, a.id]]);
    }
  });

  it('con estudios viejos sin índice, nadie manda uno con el mismo id hasta que tienen su lugar', async () => {
    const [a, b] = [paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), paciente({ nombre: 'Luz', apellidoPaterno: 'Mora' })], e = estudio(a.id);
    await sync(alta(a), alta(b), est(e));
    await otro.del('estudios:paciente', 'huellas', 'migracion:patologia-v1'); // como la dejaba la versión anterior
    let soltar = () => {}, llego = () => {};
    const pausa = new Promise<void>((r) => { soltar = r; }), migrando = new Promise<void>((r) => { llego = r; });
    antesDe((c, [k]) => c === 'lrange' && k === `paciente:${a.id}:estudios`, () => { llego(); return pausa; });
    esperarLlave();
    const arranque = preparar();
    await migrando;
    const ajeno = est({ ...e, pacienteId: b.id, nota: 'de otra paciente' });
    const enMedio = await post('/api/sync', { protocolo: 1, dispositivo: 'tel-1', eventos: [ajeno] });
    soltar(); await arranque;
    expect(enMedio.status).toBe(503);
    expect((await sync(ajeno)).resultados[0].estado).toBe('conflicto');
    expect(await otro.hget('estudios:paciente', e.id)).toBe(a.id);
    expect((await get(`/api/pacientes/${b.id}`)).estudios).toEqual([]);
  });

  it('nadie escribe ni lee expedientes hasta confirmar la llave; /salud sí contesta', async () => {
    const p = paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), conNota = () => est(estudio(p.id, { nota: 'algo' }));
    try {
      conLlave(1);
      await sync(alta(p), conNota());
      conLlave(2); // otra llave, y la base no tiene testigo: hay que recorrerla
      let soltar = () => {}, llego = () => {};
      const pausa = new Promise<void>((r) => { soltar = r; }), revisando = new Promise<void>((r) => { llego = r; });
      antesDe((c) => c === 'scan', () => { llego(); return pausa; });
      esperarLlave(); // como al arrancar
      const arranque = preparar().catch((e) => e);
      await revisando;
      const antes = await otro.lrange(`paciente:${p.id}:estudios`, 0, -1);
      for (const r of [
        await post('/api/sync', { protocolo: 1, dispositivo: 'tel-1', eventos: [conNota()] }), await coord.request(`/api/pacientes/${p.id}`),
        await app.request('/api/sesion', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"usuario":"x","contrasena":"y"}' }),
      ]) expect([r.status, await r.json()]).toEqual([503, { error: expect.any(String), reintentable: true }]);
      for (const ruta of ['/api/salud', '/api/organizacion']) expect((await app.request(ruta)).status).toBe(200);
      soltar();
      expect(String(await arranque)).toMatch(/CLAVE_DATOS/);
      expect((await coord.request(`/api/pacientes/${p.id}`)).status).toBe(503); // con la llave equivocada no se abre nunca
      expect(await otro.lrange(`paciente:${p.id}:estudios`, 0, -1)).toEqual(antes);
      conLlave(1);
      await preparar();
      await sync(conNota());
    } finally { conLlave(); await vaciar(); await preparar(); }
  }, 20_000);
});

describe('datos rotos', () => {
  it.each([['se perdió la firma', 'del'], ['perdió el trazo', 'hdel'], ['el trazo quedó vacío', 'vacio']] as const)('si %s, no dice que está guardada', async (_, como) => {
    const p = paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), c = consentimiento(p.id), firmado = con(c);
    await sync(alta(p), firmado);
    const vistas = async () => [(await get('/api/pacientes?comunidad=Tuxpan'))[0].firmaGuardada, (await get(`/api/pacientes/${p.id}`)).firmaGuardada];
    expect(await vistas()).toEqual([true, true]);
    if (como === 'del') await otro.del(`consentimiento:${c.id}`); else if (como === 'vacio') await otro.hset(`consentimiento:${c.id}`, 'firma', ''); else await otro.hdel(`consentimiento:${c.id}`, 'firma');
    expect(await vistas()).toEqual([false, false]);
    expect((await get(`/api/pacientes/${p.id}/consentimientos`)).map((x: any) => x.firma)).toEqual(como === 'del' ? [] : [null]);
    // El teléfono la vuelve a mandar: `repetido` le deja borrar su copia, así que aquí tiene que quedar.
    expect((await sync(firmado)).resultados[0].estado).toBe('repetido');
    expect(await vistas()).toEqual([true, true]);
    expect(await get(`/api/pacientes/${p.id}/consentimientos`)).toMatchObject([{ id: c.id, pacienteId: p.id, firma: c.firma, aceptado: c.aceptado }]);
  });

  it('una firma que chocó con otra no se guarda en su lugar al reenviarla', async () => {
    const p = paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), c = consentimiento(p.id), otra = con({ ...c, registradoPor: 'otra persona' });
    await sync(alta(p), con(c));
    expect((await sync(otra)).resultados[0].estado).toBe('conflicto');
    await otro.hdel(`consentimiento:${c.id}`, 'firma');
    expect((await sync(otra)).resultados[0].estado).toBe('conflicto');
    expect(await otro.hexists(`consentimiento:${c.id}`, 'firma')).toBe(0);
  });

  it('ver las firmas mientras se une la ficha no contesta que no hay', async () => {
    const [a, b] = [paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), paciente({ nombre: 'Eva', apellidoPaterno: 'Ruis' })], c = consentimiento(b.id);
    await sync(alta(a), alta(b), con(c));
    const cruzo = antesDe((n, [k]) => n === 'zrange' && k === `paciente:${b.id}:consentimientos`, () => unir(a, b));
    expect(await get(`/api/pacientes/${b.id}/consentimientos`)).toMatchObject([{ id: c.id, pacienteId: a.id }]);
    expect(cruzo()).toBe(1);
  });

  it.each(['estudios', 'visitas', 'consentimientos'])('una ficha unida con %s de otro tipo no impide bajar a las demás', async (que) => {
    const [a, b] = [paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), paciente({ nombre: 'Luz', apellidoPaterno: 'Mora' })];
    await sync(alta(a), alta(b));
    await otro.hset(`paciente:${b.id}`, 'fusionadaEn', a.id); // unida antes de que unir la sacara de los índices
    await otro.set(`paciente:${b.id}:${que}`, 'dañada');
    expect(ids(await get('/api/pacientes?comunidad=Tuxpan'))).toEqual([a.id]);
  });

  it('un estudio ilegible de una ficha unida no esconde los pendientes de las demás', async () => {
    const [a, b] = [paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), paciente({ nombre: 'Luz', apellidoPaterno: 'Mora' })];
    const e = estudio(a.id), cero = estudio(a.id, { resultado: 'pendiente', clasificacion: 'BI-RADS 0' });
    await sync(alta(a), alta(b), est(e), est(cero));
    await otro.hset(`paciente:${b.id}`, 'fusionadaEn', a.id);
    await otro.rpush(`paciente:${b.id}:estudios`, '{"id":"trunc');
    expect((await get('/api/seguimiento', enfermera)).map((x: any) => x.estudioId)).toEqual([e.id]);
    expect((await get('/api/seguimiento/incompletos', medico)).map((x: any) => x.estudioId)).toEqual([cero.id]);
  });
});

describe('la jornada cuenta por la comunidad de la ficha', () => {
  const programar = async (comunidad: string) => expect((await post('/api/jornadas', { comunidad, estado: 'Oaxaca', fecha: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date()) })).status).toBe(201);
  const p = paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz', comunidad: 'San Martín' }), e = estudio(p.id, { tipo: 'papanicolaou', resultado: 'pendiente' });

  it('aunque el índice siga con la llave de antes', async () => {
    await sync(alta(p), est(e));
    await otro.rename('pacientes:comunidad:san martin', 'pacientes:comunidad:san martín');
    await programar('San Martin');
    expect(await get('/api/jornadas')).toMatchObject([{ pacientesPrevias: 1, estudiosPendientes: 1 }]);
  });

  it('y no por una comunidad en la que ya no está; al día, no recorre a todas', async () => {
    await preparar();
    await sync(alta(p), est(e));
    await otro.sadd('pacientes:comunidad:naupan', p.id);
    await programar('Naupan'); await programar('San Martin');
    const { pedidos } = contar(), lista = await get('/api/jornadas');
    expect(Object.fromEntries(lista.map((j: any) => [j.comunidad, [j.pacientesPrevias, j.estudiosPendientes]]))).toEqual({ Naupan: [0, 0], 'San Martin': [1, 1] });
    expect(pedidos.filter(([c, k]) => c === 'smembers' && k === 'pacientes')).toEqual([]);
  });
});

describe('memoria acotada', () => {
  it('contar pacientes y la cola de patología se piden por lotes', async () => {
    const orden = await gente(1500), m = otro.pipeline();
    for (const id of orden) {
      const e = { ...estudio(id, { id: `pap-${id}`, tipo: 'papanicolaou', resultado: 'pendiente' }), etapa: 'en-laboratorio' };
      m.rpush(`paciente:${id}:estudios`, JSON.stringify(e)).hset('estudios:paciente', e.id, id).zadd('patologia:pendientes', 1, e.id);
    }
    await m.exec();
    await coord.request('/api/sesion'); await patologa.request('/api/sesion');
    const c = contar();
    expect(await get('/api/estadisticas')).toMatchObject({ pacientes: 1500 });
    expect(await get('/api/patologia', patologa)).toHaveLength(1500);
    expect(c.maximo()).toBeLessThanOrEqual(1000);
  });

  it('los incompletos solo abren los conflictos de estudios', async () => {
    const p = paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' }), c = consentimiento(p.id), e = estudio(p.id, { resultado: 'pendiente' });
    await sync(alta(p), con(c), con({ ...c, aceptado: '2026-11-22' }), est(e), est({ ...e, resultado: 'anormal' }));
    const { pedidos } = contar();
    expect(await get('/api/seguimiento/incompletos')).toMatchObject([{ estudioId: e.id, motivo: 'en-conflicto' }]);
    expect(pedidos.filter(([x, k]) => x === 'hgetall' && k!.startsWith('conflicto:'))).toHaveLength(1);
  });

  it('el asistente lee la bitácora de hoy por páginas y la cuenta completa', async () => {
    const p = paciente({ nombre: 'Eva', apellidoPaterno: 'Ruiz' });
    await sync(alta(p));
    await otro.del('eventos'); // Valkey no acepta un renglón anterior al último: el del alta lleva su reloj
    const m = otro.pipeline(), ahora = Date.now(); // el día de la prueba, no el del reloj de Valkey
    for (let i = 0; i < 2500; i++) m.xadd('eventos', `${ahora}-${i + 1}`, 'tipo', 'visita', 'autor', 'Enf. Prueba', 'pacienteId', p.id, 'visitaId', `v-${i}`);
    for (let i = 0; i < 300; i++) m.xadd('eventos', `${ahora}-${i + 2501}`, 'tipo', 'consulta-asistente', 'autor', 'Coord');
    for (const [falla] of (await m.exec())!) expect(falla).toBeNull();
    const { pedidos } = contar(), Original = Intl.DateTimeFormat;
    // Cada formato ocupa memoria fuera de la que Node limita: uno por renglón tumba el servidor.
    let formatos = 0;
    Intl.DateTimeFormat = new Proxy(Original, { construct: (F, args) => { formatos++; return new F(...args as []); } });
    const r = await post('/api/asistente', { pregunta: '¿Qué pasó hoy?' }).then((x) => x.json()).finally(() => { Intl.DateTimeFormat = Original; }) as any;
    expect(r.respuesta).toContain('2500 visitas');
    expect(formatos).toBeLessThan(50);
    for (const x of pedidos.filter(([c, k]) => c === 'xrevrange' && k === 'eventos')) expect(x.map((y) => y.toUpperCase()), x.join(' ')).toContain('COUNT');
  });
});
