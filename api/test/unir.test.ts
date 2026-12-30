// VK-08: unir dos fichas es una sola operación, y lo que llegue después con el id de la que se
// cerró termina en la que quedó. Valkey real en la DB 5 (se limpia).
import { hoy } from '../src/edad';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Valkey from 'iovalkey';
import { inyectar, paciente, estudio, visita, alta, est, vis, act, con, consentimiento, conOtraLlave, type Ev } from './fallas';

const URL_PRUEBA = process.env.VALKEY_URL_TEST_UNIR ?? new URL('/2', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
if (!/^rediss?:\/\/[^/?#]+\/2$/.test(URL_PRUEBA)) throw new Error('estas pruebas limpian la base: la URL debe terminar en /2'); // nunca borrar la DB de la demo
process.env.VALKEY_URL = URL_PRUEBA;
delete process.env.CLAVE_DATOS; // en claro: así dos corridas se pueden comparar byte por byte

const { default: app, valkey, cerrar, preparar } = await import('../src/index');
const { aceptar, atender, comoRol } = await import('./ayuda');
const { hayModuloSearch, crearIndice } = await import('../src/busqueda');
const coord = comoRol(app, valkey, 'coordinacion'), patologa = comoRol(app, valkey, 'patologia');
const otro = new Valkey(URL_PRUEBA);
const { enviarOriginal, restaurar, caerEn, foto, vaciar } = inyectar(valkey, otro);

vi.setSystemTime(new Date(process.env.RELOJ || '2026-12-01T18:00:00Z'));
vi.spyOn(console, 'error').mockImplementation(() => {}); // los 500 de las fallas inyectadas

beforeEach(vaciar);
afterEach(restaurar);
afterAll(async () => { await otro.flushdb(); await otro.quit(); await cerrar(); });

const post = (ruta: string, body: object, quien = coord) => quien.request(ruta, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const get = async (ruta: string) => (await coord.request(ruta)).json() as Promise<any>;
async function sync(...eventos: object[]) {
  const r = await post('/api/sync', { dispositivo: 'tel-1', eventos });
  expect(r.status).toBe(200);
  return r.json() as Promise<any>;
}
type Ficha = { id: string };
const resolver = async (a: Ficha, b: Ficha, decision: string) => (await post('/api/duplicados/resolver', { a: a.id, b: b.id, decision })).status;
const unir = (a: Ficha, b: Ficha) => resolver(a, b, 'unir');
const separar = (a: Ficha, b: Ficha) => resolver(a, b, 'separar');
const ficha = (p: Ficha) => get(`/api/pacientes/${p.id}`);
const ids = (xs: Ficha[]) => xs.map((x) => x.id);
const llavePar = (x: Ficha, y: Ficha) => `duplicado:${[x.id, y.id].sort().join('|')}`;
const cola = async () => (await otro.zrange('duplicados', 0, -1)).sort();
const quitarPar = async (x: Ficha, y: Ficha) => { await otro.zrem('duplicados', llavePar(x, y)); await otro.del(llavePar(x, y)); };

/** Una sola vez, justo antes de que salga el comando que cumple `cual`, corre `hacer` completo. */
function antesDe(cual: (cmd: any) => boolean, hacer: (cmd: any) => Promise<unknown>) {
  let cruzo = false;
  (valkey as any).sendCommand = (cmd: any, stream: any) => {
    if (cruzo || !cual(cmd)) return enviarOriginal(cmd, stream);
    cruzo = true;
    hacer(cmd).then(() => enviarOriginal(cmd, stream), (e) => cmd.reject(e));
    return cmd.promise;
  };
  return () => cruzo;
}
/** Cuando unir ya leyó todo lo de b, y antes de que escriba, corre `hacer`. */
function alLeer(b: Ficha, hacer: () => Promise<unknown>, siempre = false) {
  let veces = 0;
  (valkey as any).sendCommand = (cmd: any, stream: any) => {
    const r = enviarOriginal(cmd, stream) as Promise<unknown>;
    if (cmd.name !== 'zrange' || cmd.args[0] !== `paciente:${b.id}:visitas` || (veces && !siempre)) return r;
    veces++;
    return r.then(async (v) => { await hacer(); return v; });
  };
  return () => veces;
}
const evalDe = (texto: string) => (cmd: any) => cmd.name === 'eval' && cmd.args.some((x: unknown) => String(x) === texto);

// Tres capturas de la misma señora y una cuarta que coordinación ya distinguió de b.
const persona = { apellidoPaterno: 'Hernández', apellidoMaterno: 'Velázquez', nacimiento: '1979-03-02' };
const a = paciente({ nombre: 'María Guadalupe', ...persona }), b = paciente({ nombre: 'Ma. Lupe', ...persona, apellidoPaterno: 'Hdz' });
const c = paciente({ nombre: 'Guadalupe', ...persona, apellidoMaterno: 'Belasquez' }), d = paciente({ nombre: 'Lupita', ...persona });
const ajena = paciente({ nombre: 'Petra', apellidoPaterno: 'Solís', edad: 30, comunidad: 'Naupan' }), ajena2 = paciente({ nombre: 'Petra', apellidoPaterno: 'Solis', edad: 30, comunidad: 'Naupan' });
const pap = estudio(b.id, { tipo: 'papanicolaou', resultado: 'pendiente', nota: 'nota «rara» \\ 🌹' });
const anormal = estudio(b.id, { clasificacion: 'BI-RADS 4' }), deA = estudio(a.id);
const vb = visita(b.id), va = visita(a.id, { fecha: '2026-11-20' });
const montaje = [alta(a), alta(b), alta(c), alta(d), alta(ajena), alta(ajena2), est(deA), vis(va), est(pap), est(anormal), vis(vb)];
async function montar() {
  await vaciar();
  await sync(...montaje);
  expect(await separar(b, d)).toBe(200);
  await quitarPar(a, c); // para ver que unir la vuelve a encontrar
  await quitarPar(a, d); // y que a esta no
}
async function corridaLimpia() {
  await montar();
  const antes = await foto();
  expect(await unir(a, b)).toBe(200);
  return { antes, despues: await foto() };
}

describe('unir es todo o nada', () => {
  it('deja todo lo de b en a, y a b fuera de los índices', async () => {
    const { despues: f } = await corridaLimpia();
    expect(f[`paciente:${a.id}:estudios`].map((s: string) => JSON.parse(s)).map((e: any) => [e.id, e.pacienteId])).toEqual([deA, pap, anormal].map((e) => [e.id, a.id]));
    expect(f[`paciente:${a.id}:visitas`].filter((_: string, i: number) => i % 2 === 0)).toEqual([va.id, vb.id]);
    expect(f[`visita:${vb.id}`].pacienteId).toBe(a.id);
    expect(f['estudios:paciente']).toEqual({ [deA.id]: a.id, [pap.id]: a.id, [anormal.id]: a.id });
    expect(f[`seguimiento:estudio:${anormal.id}`].pacienteId).toBe(a.id);
    expect(f[`paciente:${b.id}`].fusionadaEn).toBe(a.id);
    // Lo que se movió dice de dónde venía; lo que ya era de a, no.
    expect(f[`paciente:${a.id}:estudios`].map((s: string) => JSON.parse(s).fichaOriginal)).toEqual([undefined, b.id, b.id]);
    expect([f[`visita:${vb.id}`].fichaOriginal, f[`visita:${va.id}`].fichaOriginal]).toEqual([b.id, undefined]);
    // Fuera de su propia ficha, de sus eventos (y su índice) y de las decisiones, el id de b solo queda en quien ya la distinguió y en `fichaOriginal`.
    const conB = Object.keys(f).filter((k) => !/^(eventos|huellas|decisiones|bitacora:paciente:.*)$/.test(k) && (k.includes(b.id) || JSON.stringify(f[k]).includes(b.id)));
    expect(conB.sort()).toEqual([`paciente:${b.id}`, `distintas:${b.id}`, `distintas:${d.id}`, `paciente:${a.id}:estudios`, `visita:${vb.id}`].sort());
    expect(f.eventos.filter((x: string) => x.includes('duplicado-unir'))).toHaveLength(1);
    expect((await get('/api/patologia')).map((x: any) => [x.estudio.id, x.paciente.id])).toEqual([[pap.id, a.id]]);
  });

  it.each(['repetir la petición', 'preparar() al arrancar'])('caída en cualquier escritura: los datos quedan completos o intactos, y %s lo termina', async (como) => {
    const { antes, despues } = await corridaLimpia();
    // Lo único que puede faltar es la búsqueda de parecidas de a.
    const sinBusqueda = (f: any) => Object.fromEntries(Object.entries(f).filter(([k]) => !/^(duplicado|jornada:)/.test(k)));
    let n = 1, completas = 0;
    for (; ; n++) {
      await montar();
      const revivir = caerEn(n);
      const estado = await unir(a, b);
      if (!revivir()) break;
      expect(estado, `caída en la escritura ${n}`).toBe(500);
      const f = await foto();
      const hecha = !!f[`paciente:${b.id}`].fusionadaEn;
      if (hecha) { completas++; expect(sinBusqueda(f)).toEqual(sinBusqueda(despues)); } else expect(f).toEqual(antes);
      if (hecha && como.startsWith('preparar')) await preparar(); else expect(await unir(a, b)).toBe(200);
      const final = Object.fromEntries(Object.entries(await foto()).filter(([k]) => !k.startsWith('migracion:')));
      expect(final, `caída en la escritura ${n}`).toEqual(despues);
    }
    expect(n).toBe(3); // la unión entera y la búsqueda
    expect(completas).toBe(1);
  });

  it.each([
    ['la bitácora', 'eventos'], ['los estudios de a', `paciente:${a.id}:estudios`], ['las visitas de a', `paciente:${a.id}:visitas`],
    ['la cola de duplicados', 'duplicados'], ['un par de b', llavePar(b, c)], ['las distintas de a', `distintas:${a.id}`], ['las distintas de la otra', `distintas:${d.id}`],
    ['los estudios de b', `paciente:${b.id}:estudios`], ['las visitas de b', `paciente:${b.id}:visitas`], ['una visita', `visita:${vb.id}`],
    ['el seguimiento', 'seguimiento'], ['un pendiente de seguimiento', `seguimiento:estudio:${anormal.id}`], ['el índice de estudios', 'estudios:paciente'],
    ['las pacientes', 'pacientes'], ['la comunidad', 'pacientes:comunidad:tuxpan'], ['lo que falta por buscar', 'duplicados:por-buscar'], ['las decisiones', 'decisiones'],
  ])('si %s tiene otro tipo, responde 500 y no escribe nada', async (_, llave) => {
    const { despues } = await corridaLimpia();
    await montar();
    const copia = await otro.dumpBuffer(llave);
    await otro.set(llave, 'dañada');
    const rota = await foto();
    expect(await unir(a, b)).toBe(500);
    expect(await foto()).toEqual(rota);
    await otro.del(llave);
    if (copia) await otro.restore(llave, 0, copia);
    expect(await unir(a, b)).toBe(200);
    expect(await foto()).toEqual(despues);
  });

  it('si b no deja de cambiar, se rinde con error y sin haber escrito', async () => {
    await sync(alta(a), alta(b));
    let n = 0;
    alLeer(b, () => otro.zadd(`paciente:${b.id}:visitas`, ++n, `v-${n}`), true);
    expect(await unir(a, b)).toBe(500);
    restaurar();
    expect(await otro.hexists(`paciente:${b.id}`, 'fusionadaEn')).toBe(0);
    expect(await otro.zcard(`paciente:${b.id}:visitas`)).toBe(n);
    expect(await otro.exists(`paciente:${a.id}:visitas`)).toBe(0);
  });

  it('la nota pasa byte por byte, también si la llave actual no la puede abrir', async () => {
    const nota = 'enc:v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA==:c2luIGxsYXZl';
    await sync(alta(a), alta(b));
    await otro.rpush(`paciente:${b.id}:estudios`, JSON.stringify({ ...anormal, nota }));
    expect(await unir(a, b)).toBe(200);
    expect(await otro.lrange(`paciente:${a.id}:estudios`, 0, -1)).toEqual([JSON.stringify({ ...anormal, nota, pacienteId: a.id, fichaOriginal: b.id })]);
  });
});

describe('las firmas al unir', () => {
  const firmar = async (...eventos: Ev[]) => ((await (await post('/api/sync', { protocolo: 1, dispositivo: 'tel-1', eventos })).json()) as any).resultados as any[];
  const firmas = (p: Ficha) => get(`/api/pacientes/${p.id}/consentimientos`);
  const deLaB = consentimiento(b.id), deLaA = consentimiento(a.id, { aceptado: '2026-11-20', version: 'demo-0' });

  it('pasan a la ficha que queda y recuerdan de cuál eran, también en una cadena', async () => {
    await sync(alta(a), alta(b), alta(d));
    await firmar(con(deLaA), con(deLaB));
    expect(await unir(a, b)).toBe(200);
    expect((await firmas(a)).map((x: any) => [x.id, x.pacienteId, x.fichaOriginal])).toEqual([[deLaA.id, a.id, undefined], [deLaB.id, a.id, b.id]]);
    expect(await ficha(a)).toMatchObject({ firmaGuardada: true, consentimientoVersion: 'demo-1' });
    expect(await otro.exists(`paciente:${b.id}:consentimientos`)).toBe(0);
    expect(ids(await firmas(b))).toEqual([deLaA.id, deLaB.id]); // preguntar por la que se unió lleva a la viva
    expect(await unir(d, a)).toBe(200);
    expect((await firmas(d)).map((x: any) => [x.pacienteId, x.fichaOriginal])).toEqual([[d.id, a.id], [d.id, b.id]]);
    // Reenviar la de antes de unirse es un repetido, y una nueva con el id de b queda en la viva.
    const tarde = consentimiento(b.id, { aceptado: '2026-11-22' });
    expect(await firmar(con(deLaB), con(tarde))).toMatchObject([{ estado: 'repetido', redirigidoA: d.id }, { estado: 'aplicado', redirigidoA: d.id }]);
    expect((await firmas(d)).at(-1)).toMatchObject({ id: tarde.id, pacienteId: d.id, fichaOriginal: b.id });
  });

  it('una firma que entra a b entre la lectura y la escritura no se pierde', async () => {
    await sync(alta(a), alta(b));
    alLeer(b, () => firmar(con(deLaB)));
    expect(await unir(a, b)).toBe(200);
    expect(ids(await firmas(a))).toEqual([deLaB.id]);
    expect(await otro.exists(`paciente:${b.id}:consentimientos`)).toBe(0);
  });

  it.each([['las firmas de a', `paciente:${a.id}:consentimientos`, 'set'], ['una firma', `consentimiento:${deLaB.id}`, 'set']])('si %s tienen otro tipo, responde 500 y no escribe nada', async (_, llave) => {
    await sync(alta(a), alta(b));
    await firmar(con(deLaB));
    await otro.multi().del(llave).set(llave, 'x').exec();
    const antes = await foto();
    expect(await unir(a, b)).toBe(500);
    expect(await foto()).toEqual(antes);
  });
});

describe('repetir y rechazar', () => {
  it('repetir la misma unión responde 200 y no cambia nada', async () => {
    const { despues } = await corridaLimpia();
    expect(await unir(a, b)).toBe(200);
    expect(await foto()).toEqual(despues);
  });

  it('si la conexión reenvía el comando ya aplicado, responde 200 y queda un solo efecto', async () => {
    const { despues } = await corridaLimpia();
    await montar();
    const cruzo = antesDe(evalDe('duplicado-unir'), (cmd) => (otro as any).call(cmd.name, ...cmd.args));
    expect(await unir(a, b)).toBe(200);
    expect(cruzo()).toBe(true);
    expect(await foto()).toEqual(despues);
  });

  it('8 peticiones a la vez dejan lo mismo que una', async () => {
    const { despues } = await corridaLimpia();
    await montar();
    expect(await Promise.all(Array.from({ length: 8 }, () => unir(a, b)))).toEqual(Array(8).fill(200));
    expect(await foto()).toEqual(despues);
  });

  it('unir a en b y b en a al mismo tiempo: gana una y la otra se rechaza', async () => {
    await montar();
    expect((await Promise.all([unir(a, b), unir(b, a)])).sort()).toEqual([200, 409]);
    expect([await otro.hexists(`paciente:${a.id}`, 'fusionadaEn'), await otro.hexists(`paciente:${b.id}`, 'fusionadaEn')].sort()).toEqual([0, 1]);
  });

  it('400 consigo misma, 404 si alguna no existe, 409 si alguna ya se unió a otra', async () => {
    await montar();
    expect(await unir(a, b)).toBe(200);
    const antes = await foto(), nadie = { id: 'no-existe-1' };
    const casos: [Ficha, Ficha, number][] = [[a, a, 400], [a, nadie, 404], [nadie, a, 404], [b, c, 409], [c, b, 409]];
    for (const [x, y, estado] of casos) {
      expect(await unir(x, y)).toBe(estado);
      expect(await foto()).toEqual(antes);
    }
    expect(await separar(a, a)).toBe(400);
  });
});

describe('cruces con lo que está llegando', () => {
  it('un estudio y una visita que entran a b entre la lectura y la escritura aparecen una vez en a', async () => {
    await montar();
    const e = estudio(b.id, { clasificacion: 'BI-RADS 5' }), v = visita(b.id);
    const veces = alLeer(b, () => sync(est(e), vis(v)));
    expect(await unir(a, b)).toBe(200);
    expect(veces()).toBe(1);
    const f = await ficha(a);
    expect(f.estudios.filter((x: any) => x.id === e.id)).toMatchObject([{ pacienteId: a.id }]);
    expect(f.visitas.filter((x: any) => x.id === v.id)).toMatchObject([{ pacienteId: a.id }]);
    expect(await otro.exists(`paciente:${b.id}:estudios`, `paciente:${b.id}:visitas`)).toBe(0);
    expect(await otro.hget(`seguimiento:estudio:${e.id}`, 'pacienteId')).toBe(a.id);
  });

  it.each([
    ['estudio', () => est(estudio(b.id))], ['visita', () => vis(visita(b.id))], ['corrección', () => act(b.id, { municipio: 'Tuxpan, Jalisco', comunidad: 'Naupan' })],
  ])('la unión termina entre la lectura y la escritura de: %s. Se aplica en a', async (tipo, hacer) => {
    await montar();
    const ev = hacer();
    let estado = 0;
    const cruzo = antesDe(evalDe(ev.llave), async () => { estado = await unir(a, b); });
    // La llave viaja también como `sync:envio:<llave>`; en la bitácora va sola, y por eso evalDe la encuentra.
    expect(await sync(ev)).toMatchObject({ aplicados: 1, conflictos: [] });
    expect([cruzo(), estado]).toEqual([true, 200]);
    const f = await ficha(a);
    if (tipo === 'estudio') expect(ids(f.estudios)).toContain((ev.estudio as Ficha).id);
    else if (tipo === 'visita') expect(ids(f.visitas)).toContain((ev.visita as Ficha).id);
    else {
      expect(f).toMatchObject({ municipio: 'Tuxpan, Jalisco', comunidad: 'Naupan', version: 2 });
      expect(ids(await get('/api/pacientes?comunidad=naupan'))).toContain(a.id);
      expect((await ficha(b)).municipio).toBeUndefined();
    }
    expect(await otro.exists(`paciente:${b.id}:estudios`, `paciente:${b.id}:visitas`)).toBe(0);
  });

  it('b se corrige mientras se une: sale de la comunidad y los bloques nuevos, no de los que se leyeron', async () => {
    await montar();
    alLeer(b, () => sync(act(b.id, { comunidad: 'Naupan', apellidoPaterno: 'Zamora' })));
    expect(await unir(a, b)).toBe(200);
    for (const k of [...await otro.keys('bloque:*'), ...await otro.keys('pacientes*')]) expect(await otro.sismember(k, b.id), k).toBe(0);
  });

  it('muchos estudios y visitas a la vez que la unión: todos en a, exactamente una vez', async () => {
    await montar();
    const es = Array.from({ length: 30 }, () => estudio(b.id, { resultado: 'anormal' })), vs = Array.from({ length: 30 }, () => visita(b.id));
    const evs = es.flatMap((e, i) => [est(e), vis(vs[i])]);
    const [estado] = await Promise.all([unir(a, b), ...evs.map((ev) => sync(ev))]);
    expect(estado).toBe(200);
    const f = await ficha(a);
    expect(ids(f.estudios).sort()).toEqual(ids([deA, pap, anormal, ...es]).sort());
    expect(ids(f.visitas).sort()).toEqual(ids([va, vb, ...vs]).sort());
    expect([...f.estudios, ...f.visitas].every((x: any) => x.pacienteId === a.id)).toBe(true);
    for (const e of es) expect([await otro.hget('estudios:paciente', e.id), await otro.hget(`seguimiento:estudio:${e.id}`, 'pacienteId')]).toEqual([a.id, a.id]);
  });

  it('atender un estudio mientras se une no lo revive ni deja su registro huérfano', async () => {
    await montar();
    alLeer(b, async () => expect((await atender(coord, anormal.id)).status).toBe(200));
    expect(await unir(a, b)).toBe(200);
    expect(await otro.exists('seguimiento', `seguimiento:estudio:${anormal.id}`)).toBe(0);
  });

  it('interpretar un estudio mientras se une no pierde el resultado, gane quien gane', async () => {
    const interpretar = async (de: string) => { const r = await post(`/api/estudios/${pap.id}/interpretacion`, { pacienteId: de, resultado: 'anormal' }, patologa); return [r.status, (await r.json() as any).motivo]; };
    await montar();
    alLeer(b, async () => expect(await interpretar(b.id)).toEqual([200, undefined]));
    expect(await unir(a, b)).toBe(200);
    const revisar = async () => {
      expect((await ficha(a)).estudios.filter((e: any) => e.id === pap.id)).toMatchObject([{ etapa: 'interpretado', resultado: 'anormal', nota: pap.nota }]);
      expect(await otro.hget(`seguimiento:estudio:${pap.id}`, 'pacienteId')).toBe(a.id);
      expect(await get('/api/patologia')).toEqual([]);
    };
    await revisar();
    restaurar();
    await montar();
    const cruzo = antesDe(evalDe('interpretacion'), () => unir(a, b));
    // Firmaba viendo la ficha de b: se le pide ver a quién quedó antes de firmar.
    expect(await interpretar(b.id)).toEqual([409, 'cambio']);
    expect(cruzo()).toBe(true);
    expect((await ficha(a)).estudios.find((e: any) => e.id === pap.id)).toMatchObject({ etapa: 'en-laboratorio' });
    expect((await get('/api/patologia')).map((x: any) => [x.estudio.id, x.paciente.id])).toEqual([[pap.id, a.id]]);
    expect(await interpretar(a.id)).toEqual([200, undefined]);
    await revisar();
  });
});

describe('lo que llega después a una ficha unida', () => {
  it('estudio, visita y corrección quedan en a, y la bitácora nombra las dos fichas', async () => {
    await sync(alta(a), alta({ ...b, comunidad: 'Naupan' }));
    await unir(a, b);
    const e = estudio(b.id, { tipo: 'papanicolaou', resultado: 'pendiente', clasificacion: 'Bethesda: HSIL' }), v = visita(b.id);
    const lote = [est(e), vis(v), act(b.id, { edad: 47 })];
    expect(await sync(...lote)).toMatchObject({ aplicados: 3, conflictos: [] });
    expect(await ficha(a)).toMatchObject({ edad: 47, version: 2, estudios: [{ id: e.id, pacienteId: a.id }], visitas: [{ id: v.id, pacienteId: a.id }] });
    expect(await ficha(b)).toMatchObject({ fusionadaEn: a.id, estudios: [], visitas: [] });
    expect((await get('/api/seguimiento'))[0]).toMatchObject({ estudioId: e.id, paciente: { id: a.id } });
    expect((await get('/api/patologia'))[0]).toMatchObject({ estudio: { id: e.id }, paciente: { id: a.id } });
    expect(await get('/api/jornada/Tuxpan')).toMatchObject({ estudios: 1 });
    expect(await get('/api/jornada/Naupan')).toMatchObject({ estudios: 0 });
    for (const x of [a, b]) {
      const filas = (await get(`/api/bitacora?pacienteId=${x.id}`)).filter((f: any) => ['estudio', 'visita', 'actualizacion'].includes(f.tipo));
      expect(filas).toHaveLength(3);
      for (const f of filas) expect(f).toMatchObject({ pacienteId: a.id, otraPacienteId: b.id });
    }
    const antes = await foto();
    expect(await sync(...lote)).toMatchObject({ aplicados: 0, repetidos: 3 });
    expect(await foto()).toEqual(antes);
  });

  it('una cadena de 8 uniones llega hasta la última', async () => {
    const fichas = Array.from({ length: 9 }, (_, i) => paciente({ nombre: `Rosa${i}`, apellidoPaterno: 'Mora' }));
    const ultima = fichas[8], e = estudio(fichas[0].id), v = visita(fichas[0].id), viejo = estudio(fichas[0].id);
    await sync(...fichas.map(alta), est(viejo));
    for (let i = 0; i < 8; i++) expect(await unir(fichas[i + 1], fichas[i])).toBe(200);
    expect(await sync(est(e), vis(v), act(fichas[0].id, { edad: 50 }))).toMatchObject({ aplicados: 3, conflictos: [] });
    const f = await ficha(ultima);
    expect([ids(f.estudios), ids(f.visitas), f.edad]).toEqual([[viejo.id, e.id], [v.id], 50]);
    await otro.del('estudios:paciente'); // como los de antes del índice: se busca por toda la cadena
    expect(await sync(conOtraLlave(est(viejo)))).toMatchObject({ repetidos: 1 });
  });

  it.each([['consigo misma', [a, a]], ['de dos', [a, b]], ['al que se llega desde afuera', [a, b, c, b]]])('un círculo %s en datos viejos no cuelga /sync ni pierde nada', async (_, vuelta) => {
    await sync(...[...new Set([a, b, c])].map(alta));
    for (let i = 0; i < vuelta.length; i++) await otro.hset(`paciente:${vuelta[i].id}`, 'fusionadaEn', vuelta[i + 1]?.id ?? (vuelta.length === 4 ? c.id : vuelta[0].id));
    const e = estudio(a.id), v = visita(a.id);
    expect(await sync(est(e), vis(v), act(a.id, { edad: 47 }))).toMatchObject({ aplicados: 3, conflictos: [] });
    expect(await ficha(a)).toMatchObject({ edad: 47, estudios: [{ id: e.id }], visitas: [{ id: v.id }] });
  });

  it('reenviar lo que b recibió antes de unirse cuenta como repetido y no deja rastro', async () => {
    const e = est(estudio(b.id, { resultado: 'anormal' })), v = vis(visita(b.id)), buena = act(b.id, { edad: 46 }), choca = act(b.id, { edad: 50 }), vieja = act(b.id, { municipio: 'Tuxpan' }, 2);
    await sync(alta(a), alta(b), e, v, buena, choca, vieja);
    await otro.set(`sync:envio:${vieja.llave}`, 'tel-1'); // marca de la versión anterior de la API
    await unir(a, b);
    await sync(vieja); // la marca vieja se renueva una vez
    const antes = await foto();
    const r = await sync(e, v, buena, choca, vieja, conOtraLlave(e), conOtraLlave(v));
    expect(r).toMatchObject({ aplicados: 0, repetidos: 7, conflictos: [{ pacienteId: b.id, campos: ['edad'] }] });
    expect(await foto()).toEqual(antes);
    expect(antes.eventos.filter((x: string) => x.includes('tipo conflicto'))).toHaveLength(1);
    expect(await otro.zcard('conflictos')).toBe(1);
  });
});

describe('correcciones a una ficha unida', () => {
  it('se compara con la versión de b, no con la de a; la segunda desde la misma versión choca', async () => {
    await sync(alta(a), alta(b), act(a.id, { municipio: 'Uno' }), act(a.id, { municipio: 'Dos' }, 2)); // a va en 3; b, en 1
    await unir(a, b);
    expect(await sync(act(b.id, { edad: 47, comunidad: 'Naupan' }))).toMatchObject({ conflictos: [] });
    expect(await ficha(a)).toMatchObject({ edad: 47, version: 4 });
    expect(await ficha(b)).toMatchObject({ version: 2, comunidad: 'Tuxpan' });
    expect(ids(await get('/api/pacientes?comunidad=naupan'))).toEqual([a.id]);
    // Una desde la misma versión vieja y otra cuyo número coincide con el de a por casualidad.
    for (const base of [1, 4]) {
      expect(await sync(act(b.id, { edad: 60 }, base))).toMatchObject({ aplicados: 1, conflictos: [{ pacienteId: b.id, campos: ['edad'] }] });
    }
    expect(await ficha(a)).toMatchObject({ edad: 47, version: 4 });
    expect(await get('/api/conflictos')).toMatchObject([1, 2].map(() => ({ pacienteId: a.id, paciente: { id: a.id }, motivo: 'version-distinta', campos: [{ campo: 'edad', propuesto: 60, actual: 47 }, { campo: 'edadEn' }] })));
  });

  it('si a cambia entre la lectura y la escritura, entran las dos y los índices quedan bien', async () => {
    await sync(alta(a), alta(b));
    await unir(a, b);
    const aB = act(b.id, { edad: 47 });
    const cruzo = antesDe(evalDe(aB.llave), () => sync(act(a.id, { apellidoPaterno: 'Zamora', comunidad: 'Naupan' })));
    await sync(aB);
    expect(cruzo()).toBe(true);
    expect(await ficha(a)).toMatchObject({ edad: 47, apellidoPaterno: 'Zamora', version: 3 });
    expect(await otro.keys('bloque:ap:*')).toHaveLength(1);
    expect(await otro.keys('pacientes:comunidad:*')).toEqual(['pacientes:comunidad:naupan']);
  });

  it('correcciones simultáneas desde la misma versión de b: una entra y las demás chocan', async () => {
    await sync(alta(a), alta(b));
    await unir(a, b);
    await Promise.all([51, 52, 53, 54].map((edad) => sync(act(b.id, { edad }))));
    expect((await ficha(a)).version).toBe(2);
    expect(await get('/api/conflictos')).toHaveLength(3);
  });

  it('un conflicto de b pendiente desde antes se muestra con a, y aceptarlo cambia a', async () => {
    await sync(alta(a), alta(b), act(b.id, { edad: 46 }), act(b.id, { comunidad: 'Naupan' }), act(b.id, { edad: 80 }));
    await unir(a, b);
    const pendientes = await get('/api/conflictos'); // con el reloj fijo no hay cuál llegó primero
    const [uno, dos] = ['comunidad', 'edad'].map((campo) => pendientes.find((x: any) => x.campos[0].campo === campo));
    expect([uno, dos]).toMatchObject([1, 2].map(() => ({ pacienteId: a.id, paciente: { id: a.id }, versionActual: 1 })));
    expect(await (await post(`/api/conflictos/${uno.id}/resolver`, await aceptar(coord, uno.id))).json()).toEqual({ ok: true, version: 2 });
    expect(await ficha(a)).toMatchObject({ comunidad: 'Naupan', version: 2 });
    expect(await ficha(b)).toMatchObject({ comunidad: 'Tuxpan', edad: 46 });
    expect(ids(await get('/api/pacientes?comunidad=naupan'))).toEqual([a.id]);
    expect((await post(`/api/conflictos/${dos.id}/resolver`, { decision: 'rechazar' })).status).toBe(200);
    expect((await get(`/api/bitacora?pacienteId=${b.id}&limite=2`))).toMatchObject(['rechazar', 'aceptar'].map((x) => ({ tipo: `conflicto-${x}`, pacienteId: a.id, otraPacienteId: b.id })));
    // Lo que decidió coordinación no lo pisa un teléfono que traía la versión anterior de b.
    expect((await sync(act(b.id, { comunidad: 'Tuxpan' }, 2))).conflictos).toHaveLength(1);
  });

  it('si la unión termina mientras se acepta un conflicto de b, hay que mirarlo otra vez', async () => {
    await sync(alta(a), alta(b), act(b.id, { edad: 46 }), act(b.id, { edad: 80 }));
    const [cf] = await get('/api/conflictos');
    const cruzo = antesDe((cmd) => cmd.name === 'eval' && cmd.args.map(String).slice(1, 3).join() === `2,paciente:${b.id}`, () => unir(a, b));
    expect((await post(`/api/conflictos/${cf.id}/resolver`, await aceptar(coord, cf.id))).status).toBe(409); // lo decidió viendo la ficha de b
    expect(cruzo()).toBe(true);
    expect([(await ficha(a)).edad, (await ficha(b)).edad]).toEqual([(a as any).edad, 46]);
    expect((await post(`/api/conflictos/${cf.id}/resolver`, await aceptar(coord, cf.id))).status).toBe(200);
    expect([(await ficha(a)).edad, (await ficha(b)).edad]).toEqual([80, 46]);
  });
});

describe('una corrección a una ficha unida va campo por campo', () => {
  const unidas = async (deA: object, deB: object) => {
    await sync(alta({ ...a, ...deA }), alta({ ...b, ...deB }));
    expect(await unir(a, b)).toBe(200);
  };

  it('si a tiene hoy lo mismo que tenía b, se aplica en a', async () => {
    await unidas({ edad: 46, municipio: 'Uno' }, { edad: 46, municipio: 'Otro' });
    expect(await sync(act(b.id, { edad: 47 }))).toMatchObject({ aplicados: 1, conflictos: [] });
    expect(await ficha(a)).toMatchObject({ edad: 47, municipio: 'Uno', version: 2 });
  });

  it.each([
    ['a tiene otro valor', { edad: 50 }, { edad: 46 }], ['a lo tiene y b no', { edad: 50 }, {}], ['b lo tenía y a no', {}, { edad: 46 }],
  ])('si difiere un campo porque %s, toda la corrección queda en conflicto', async (_, deA, deB) => {
    await unidas({ municipio: 'Uno', ...deA }, { municipio: 'Uno', ...deB });
    const antes = await ficha(a), ev = act(b.id, { municipio: 'Dos', edad: 47 });
    expect(await sync(ev)).toMatchObject({ aplicados: 1, conflictos: [{ pacienteId: b.id, campos: ['edad', 'municipio'] }] });
    expect(await sync(ev)).toMatchObject({ repetidos: 1, conflictos: [{ pacienteId: b.id }] });
    expect(await ficha(a)).toEqual(antes);
    const [cf, ...mas] = await get('/api/conflictos');
    expect(mas).toEqual([]);
    expect(cf).toMatchObject({ tipo: 'correccion', motivo: 'ficha-unida', pacienteId: a.id, versionBase: 1 });
    expect(cf.campos).toEqual([
      { campo: 'edad', propuesto: 47, actual: (deA as any).edad ?? null, alRecibir: (deA as any).edad ?? null },
      { campo: 'municipio', propuesto: 'Dos', actual: 'Uno', alRecibir: 'Uno' },
      { campo: 'edadEn', propuesto: hoy(), actual: (await ficha(a)).edadEn ?? null, alRecibir: (await ficha(a)).edadEn ?? null },
    ]);
    expect((await post(`/api/conflictos/${cf.id}/resolver`, await aceptar(coord, cf.id))).status).toBe(200);
    expect(await ficha(a)).toMatchObject({ municipio: 'Dos', edad: 47 });
  });

  it.each([
    ['la misma edad preguntada otro día del mismo año no es otro dato', '2025-11-20', []],
    ['el mismo número de otro año sí lo es', '2024-11-20', [{ campos: ['edad'] }]],
  ])('%s', async (_, edadEn, conflictos) => {
    await unidas({ edad: 46, edadEn: '2025-03-01' }, { edad: 46, edadEn });
    expect((await sync(act(b.id, { edad: 47 }))).conflictos).toMatchObject(conflictos);
    expect((await get('/api/conflictos')).length).toBe(conflictos.length);
  });

  it('si a cambia ese campo entre la lectura y la escritura, ya no se aplica', async () => {
    await unidas({ edad: 46 }, { edad: 46 });
    const aB = act(b.id, { edad: 47 });
    const cruzo = antesDe(evalDe(aB.llave), () => sync(act(a.id, { edad: 60 })));
    expect((await sync(aB)).conflictos).toHaveLength(1);
    expect(cruzo()).toBe(true);
    expect(await ficha(a)).toMatchObject({ edad: 60, version: 2 });
    expect(await get('/api/conflictos')).toMatchObject([{ motivo: 'ficha-unida' }]);
  });

  it('la unión termina entre la lectura y la escritura de la corrección: también se compara', async () => {
    await sync(alta({ ...a, edad: 50 }), alta({ ...b, edad: 46 }));
    const ev = act(b.id, { edad: 47 });
    const cruzo = antesDe(evalDe(ev.llave), () => unir(a, b));
    await sync(ev);
    expect(cruzo()).toBe(true);
    expect(await ficha(a)).toMatchObject({ edad: 50 });
    expect(await get('/api/conflictos')).toMatchObject([{ motivo: 'ficha-unida', pacienteId: a.id }]);
  });
});

describe('de qué ficha venía cada cosa', () => {
  it('en una cadena se queda la primera, y lo que llega tarde también la trae', async () => {
    const e = estudio(b.id), v = visita(b.id), tarde = estudio(b.id), vTarde = visita(b.id);
    await sync(alta(a), alta(b), alta(c), est(e), vis(v));
    expect(await unir(a, b)).toBe(200);
    await sync(est(tarde), vis(vTarde));
    expect(await unir(c, a)).toBe(200);
    const f = await ficha(c);
    expect(f.estudios.map((x: any) => [x.id, x.pacienteId, x.fichaOriginal])).toEqual([e, tarde].map((x) => [x.id, c.id, b.id]));
    expect(f.visitas.map((x: any) => [x.pacienteId, x.fichaOriginal])).toEqual([[c.id, b.id], [c.id, b.id]]);
  });

  it('un conflicto de estudio que se acepta después de unir queda en la ficha viva', async () => {
    const e = estudio(b.id);
    await sync(alta(a), alta(b), est(e), est({ ...e, nota: 'dos' }));
    await unir(a, b);
    const [cf] = await get('/api/conflictos');
    expect(cf).toMatchObject({ pacienteId: a.id, paciente: { id: a.id }, actual: { id: e.id, pacienteId: a.id }, propuesto: { nota: 'dos' } });
    expect((await post(`/api/conflictos/${cf.id}/resolver`, await aceptar(coord, cf.id))).status).toBe(200);
    expect((await ficha(a)).estudios.map((x: any) => [x.id, x.nota, x.fichaOriginal])).toEqual([[e.id, undefined, b.id], [cf.id, 'dos', b.id]]);
  });

  it('la unión termina mientras se acepta un estudio de b: hay que mirarlo otra vez, y queda en a una vez', async () => {
    const e = estudio(b.id);
    await sync(alta(a), alta(b), est(e), est({ ...e, nota: 'dos' }));
    const [cf] = await get('/api/conflictos');
    const cruzo = antesDe(evalDe('conflicto-aceptar'), () => unir(a, b));
    const visto = await aceptar(coord, cf.id);
    expect((await post(`/api/conflictos/${cf.id}/resolver`, visto)).status).toBe(409); // la vio en b
    expect(cruzo()).toBe(true);
    expect(ids((await ficha(a)).estudios)).toEqual([e.id]);
    expect((await post(`/api/conflictos/${cf.id}/resolver`, await aceptar(coord, cf.id))).status).toBe(200);
    expect(ids((await ficha(a)).estudios)).toEqual([e.id, cf.id]);
    expect(await otro.exists(`paciente:${b.id}:estudios`)).toBe(0);
  });
});

describe('GET /decisiones', () => {
  const pedir = (q = '', quien = coord) => quien.request(`/api/decisiones${q}`);
  const lista = async (q = '') => (await pedir(q)).json() as Promise<any>;
  const pares = (r: any) => r.decisiones.map((x: any) => [x.tipo, x.a, x.b]);

  it('trae las uniones y separaciones de la más vieja a la más nueva, por páginas', async () => {
    await sync(alta(a), alta(b), alta(c), alta(d));
    const vacia = await lista();
    expect(vacia).toEqual({ epoca: expect.any(String), decisiones: [], cursor: expect.any(String), hayMas: false });
    expect(await lista(`?desde=${vacia.cursor}`)).toEqual(vacia);
    await separar(a, c); await separar(b, d); await unir(a, b); await unir(a, b); await separar(c, a);
    const todas = await lista();
    // a hereda que b no es d: quien solo tenga a las dos también deja de proponerlas.
    expect(pares(todas)).toEqual([['separar', a.id, c.id], ['separar', b.id, d.id], ['separar', a.id, d.id], ['unir', a.id, b.id]]);
    for (const x of todas.decisiones) expect(Object.keys(x).sort()).toEqual(['a', 'b', 'cuando', 'cursor', 'tipo']);
    expect(todas.decisiones.every((x: any) => !Number.isNaN(Date.parse(x.cuando)))).toBe(true);
    expect(todas).toMatchObject({ epoca: vacia.epoca, cursor: todas.decisiones[3].cursor, hayMas: false });
    const uno = await lista('?limite=2');
    expect(uno).toMatchObject({ hayMas: true, cursor: todas.decisiones[1].cursor });
    const dos = await lista(`?limite=2&desde=${uno.cursor}`);
    expect([...uno.decisiones, ...dos.decisiones]).toEqual(todas.decisiones);
    expect(dos.hayMas).toBe(false);
    expect(await lista(`?desde=${todas.cursor}`)).toMatchObject({ decisiones: [], cursor: todas.cursor, hayMas: false });
    for (const q of ['limite=0', 'limite=501']) expect((await pedir(`?${q}`)).status, q).toBe(400);
  });

  it('un cursor que no es de esta lista, o que va más allá de su final, pide empezar de cero', async () => {
    const reinicia = async (desde: string) => {
      const r = await pedir(`?desde=${desde}`);
      expect(r.status, desde).toBe(400);
      expect(await r.json(), desde).toEqual({ error: expect.any(String), reiniciar: true });
    };
    const malos = ['', 'ayer', '1-1-1', '99999999999999999999-0', '9999999999999-0'];
    for (const x of malos) await reinicia(x); // también con la lista vacía
    await sync(alta(a), alta(b), alta(c));
    await separar(a, c); await separar(b, c);
    const { cursor } = await lista(), [ms, n] = cursor.split('-').map(Number);
    for (const x of [...malos, `${ms}-${n + 1}`, `${ms + 1}-0`]) await reinicia(x);
    expect(await lista(`?desde=${cursor}`)).toMatchObject({ decisiones: [], cursor, hayMas: false });
    // Como tras restaurar un respaldo que solo tenía la primera.
    await otro.xdel('decisiones', cursor);
    await reinicia(cursor);
  });

  it('una decisión que entra mientras se pide desde el último renglón no se confunde con un cursor malo', async () => {
    await sync(alta(a), alta(b), alta(c));
    await separar(a, c);
    const { cursor } = await lista();
    const [r] = await Promise.all([pedir(`?desde=${cursor}`), separar(b, c)]);
    expect(r.status).toBe(200);
  });

  it('si el par con la heredada ya no estaba en la cola, también se avisa', async () => {
    await montar(); // separa b y d, y quita de la cola a con d
    await unir(a, b);
    expect(pares(await lista())).toEqual([['separar', b.id, d.id], ['separar', a.id, d.id], ['unir', a.id, b.id]]);
  });

  it('enfermería y médico la pueden leer, y solo trae ids; patología no', async () => {
    await montar();
    await unir(a, b);
    for (const rol of ['enfermeria', 'medico'] as const) {
      const r = await pedir('', comoRol(app, valkey, rol));
      expect(r.status).toBe(200);
      expect(await r.text()).not.toMatch(/Hernández|Hdz|BI-RADS|papanicolaou|Prueba/);
    }
    expect((await pedir('', patologa)).status).toBe(403);
    expect((await app.request('/api/decisiones')).status).toBe(401);
  });

  it('una decisión rechazada no deja renglón', async () => {
    await sync(alta(a), alta(b), alta(c));
    await separar(a, b);
    const antes = await lista();
    expect([await unir(a, b), await unir(a, a), await unir(a, { id: 'no-existe-1' })]).toEqual([409, 400, 404]);
    expect(await lista()).toEqual(antes);
  });

  // Como estaba la base antes de que existiera la lista.
  const borrarLista = () => otro.multi().del('decisiones').del('migracion:decisiones-v1').exec();
  it('al arrancar se llena con lo que ya estaba decidido, con su fecha, y una sola vez', async () => {
    await montar();
    await unir(a, b);
    await separar(ajena, ajena2);
    const antes = (await otro.xrange('eventos', '-', '+')) as [string, string[]][];
    await borrarLista();
    await preparar();
    const llena = await lista();
    const esperadas = [['separar', a.id, d.id], ['separar', ajena.id, ajena2.id], ['separar', b.id, d.id], ['unir', a.id, b.id]];
    const enOrden = (xs: string[][]) => xs.map(([t, x, y]) => (t === 'separar' ? [t, ...[x, y].sort()] : [t, x, y]).join()).sort();
    expect(enOrden(pares(llena))).toEqual(enOrden(esperadas));
    const sid = antes.find(([, campos]) => campos.includes('duplicado-unir'))![0];
    expect(llena.decisiones.find((x: any) => x.tipo === 'unir').cuando).toBe(new Date(Number(sid.split('-')[0])).toISOString());
    await preparar();
    await otro.del('migracion:decisiones-v1'); // ni aunque se pierda la bandera
    await Promise.all([preparar(), preparar()]);
    expect(await lista()).toEqual(llena);
  });

  it('una caída a la mitad del relleno no deja la lista a medias, y lo que se decide mientras tanto no se duplica', async () => {
    await montar();
    await unir(a, b);
    await borrarLista();
    const revivir = caerEn(1);
    await expect(preparar()).rejects.toThrow('caída inyectada');
    revivir();
    expect(await otro.exists('decisiones')).toBe(0);
    const cruzo = antesDe((cmd) => cmd.name === 'eval' && cmd.args.map(String).includes('migracion:decisiones-v1'), () => separar(ajena, ajena2));
    await preparar();
    expect(cruzo()).toBe(true);
    const r = await lista();
    expect(r.decisiones.filter((x: any) => x.a === ajena.id || x.b === ajena.id)).toHaveLength(1);
    expect(r.decisiones).toHaveLength(4);
  });

  it('la época nace una vez, no cambia al arrancar de nuevo, y es la misma en /sync', async () => {
    await preparar();
    const { epoca } = await lista();
    expect(await otro.get('epoca')).toBe(epoca);
    await preparar();
    const enSync = await (await post('/api/sync', { protocolo: 1, dispositivo: 'tel-1', eventos: [] })).json() as any;
    expect(enSync).toEqual({ protocolo: 1, epoca, resultados: [], posiblesDuplicados: [] });
    expect(await sync()).not.toHaveProperty('epoca');
    await otro.set('epoca', 'otra'); // como al restaurar un respaldo con la API encendida
    expect((await lista()).epoca).toBe('otra');
    expect((await post('/api/sync', { protocolo: 1, dispositivo: 'tel-1', epoca, eventos: [] })).status).toBe(409);
    await otro.del('epoca');
    const nuevas = await Promise.all(Array.from({ length: 8 }, async () => (await lista()).epoca));
    expect(new Set(nuevas).size).toBe(1);
  });

  it('a un teléfono que conoce otra base no se le aplica nada: manda primero lo que se perdió, y su corrección no queda en conflicto', async () => {
    const mandar = async (epoca: string | undefined, ...eventos: any[]) => {
      const r = await post('/api/sync', { protocolo: 1, dispositivo: 'tel-1', ...(epoca && { epoca }), eventos });
      return { status: r.status, ...(await r.json() as any) };
    };
    const p = paciente({ nombre: 'Rosa', apellidoPaterno: 'Mora', municipio: 'Juxtlahuaca' });
    const { epoca: vieja } = await mandar(undefined, alta(p));
    const corregir = (versionBase: number, campos: object) => { const ev = act(p.id, campos) as any; ev.actualizacion.versionBase = versionBase; return ev; };
    const apellido = corregir(1, { apellidoPaterno: 'Morales' }), municipio = corregir(2, { municipio: 'Coicoyán' });
    // El respaldo se hizo antes del apellido: la base restaurada solo tiene el alta.
    await otro.set('epoca', 'restaurada');
    const antes = await otro.hgetall(`paciente:${p.id}`), bitacora = await otro.xlen('eventos');

    expect(await mandar(vieja, municipio)).toEqual({ status: 409, error: expect.any(String), epoca: 'restaurada' });
    expect(await otro.hgetall(`paciente:${p.id}`)).toEqual(antes);
    expect(bitacora).toBeGreaterThan(0);
    expect(await otro.xlen('eventos')).toBe(bitacora);
    expect(await otro.zcard('conflictos')).toBe(0);

    const r = await mandar('restaurada', alta(p), apellido, municipio);
    expect(r.resultados.map((x: any) => x.estado)).toEqual(['repetido', 'aplicado', 'aplicado']);
    expect(await otro.zcard('conflictos')).toBe(0);
  });

  it('la misma versión en una base restaurada puede ser otra historia: lo que nadie vio no se pisa', async () => {
    const mandar = async (...eventos: any[]) => (await (await post('/api/sync', { protocolo: 1, dispositivo: 'tel-1', eventos })).json() as any).resultados.map((x: any) => x.estado);
    const p = paciente({ nombre: 'Rosa', apellidoPaterno: 'Mora', municipio: 'Uno', edad: 40, edadEn: '2026-01-10' }), municipio = async () => (await ficha(p)).municipio;
    const corregir = (versionBase: number, campos: object, visto?: object) => { const ev = act(p.id, campos) as any; Object.assign(ev.actualizacion, { versionBase, ...(visto && { visto }) }); return ev; };
    // El respaldo tenía «Uno»; «Dos», la versión 2 que vio el teléfono B, se perdió. Otro teléfono puso «Tres», que también es la 2.
    expect(await mandar(alta(p), corregir(1, { municipio: 'Tres' }, { municipio: 'Uno' }))).toEqual(['aplicado', 'aplicado']);
    expect(await mandar(corregir(2, { municipio: 'Cuatro' }, { municipio: 'Dos' }))).toEqual(['conflicto']);
    expect(await municipio()).toBe('Tres');
    // Si vio lo que hay, entra. La misma edad preguntada otro día es la misma, y null es que no tenía.
    expect(await mandar(corregir(2, { municipio: 'Cinco', edad: 45, idExterno: 'X-1' }, { municipio: 'Tres', edad: 39, edadEn: '2025-01-10', idExterno: null }))).toEqual(['aplicado']);
    expect(await municipio()).toBe('Cinco');
    expect(await mandar(corregir(3, { idExterno: 'X-2' }, { idExterno: null }))).toEqual(['conflicto']);
    expect(await mandar(corregir(3, { municipio: 'Seis' }))).toEqual(['aplicado']); // sin decir qué vio, como antes
    // Un teléfono dejó escribir una fecha que no existe y otra persona la corrige: que se haya visto el error no lo vuelve a rechazar.
    expect(await mandar(corregir(4, { nacimiento: '1975-02-28' }, { nacimiento: '1975-02-31' }))).toEqual(['conflicto']);
  });

  it('uniones cruzadas con estudios y correcciones entrando: nada se pierde ni se repite, y cada decisión tiene su renglón', async () => {
    const fichas = Array.from({ length: 6 }, (_, i) => paciente({ nombre: `Rosa${i}`, apellidoPaterno: 'Mora', edad: 40 }));
    await sync(...fichas.map(alta));
    const es = fichas.flatMap((p) => Array.from({ length: 6 }, () => estudio(p.id))), vs = fichas.flatMap((p) => Array.from({ length: 3 }, () => visita(p.id)));
    const distintos = es.slice(0, 12).map((e) => est({ ...e, nota: 'otra cosa' }));
    const correcciones = fichas.flatMap((p, i) => [act(p.id, { edad: 50 + i }), act(p.id, { municipio: `M${i}` })]);
    await sync(...es.slice(0, 12).map(est));
    const uniones = [[0, 1], [1, 0], [2, 3], [0, 2], [4, 5], [5, 4], [2, 0], [0, 4]].map(([x, y]) => [fichas[x!]!, fichas[y!]!] as const);
    const [estados] = await Promise.all([
      Promise.all(uniones.map(([x, y]) => unir(x, y))),
      ...[...es.map(est), ...vs.map(vis), ...distintos, ...correcciones].map((ev) => sync(ev)),
    ]);
    const hechas = uniones.filter((_, i) => estados[i] === 200);
    expect(hechas.length).toBeGreaterThan(0);
    expect(pares(await lista()).map((x: string[]) => x.join()).sort()).toEqual(hechas.map(([x, y]) => ['unir', x.id, y.id].join()).sort());
    for (const [x, y] of hechas) expect((await ficha(y)).fusionadaEn).toBe(x.id);
    const vivas = (await Promise.all([...new Set(fichas.map((f: any) => f.comunidad.toLowerCase()))].map((x) => get(`/api/pacientes?comunidad=${encodeURIComponent(x as string)}`)))).flat();
    expect(vivas).toHaveLength(fichas.length - hechas.length);
    const estudios = vivas.flatMap((p: any) => p.estudios), visitas = vivas.flatMap((p: any) => p.visitas);
    expect(ids(estudios).sort()).toEqual(ids(es).sort());
    expect(ids(visitas).sort()).toEqual(ids(vs).sort());
    for (const x of [...estudios, ...visitas]) {
      const suya = [...es, ...vs].find((o) => o.id === x.id)!.pacienteId;
      expect(x.fichaOriginal ?? x.pacienteId).toBe(suya);
    }
    // Cada estudio distinto quedó como conflicto y cada corrección se aplicó o quedó como conflicto.
    const conflictos = await get('/api/conflictos');
    expect(conflictos.filter((x: any) => x.tipo === 'estudio').map((x: any) => x.propuesto.id).sort()).toEqual(ids(es.slice(0, 12)).sort());
    const aplicadas = (await get('/api/bitacora?limite=500')).filter((x: any) => x.tipo === 'actualizacion').length;
    expect(aplicadas + conflictos.filter((x: any) => x.tipo === 'correccion').length).toBe(correcciones.length);
  });
});

describe('cola de duplicados al unir', () => {
  it('salen los pares de b, entra a con c y no con la que ya era distinta de b', async () => {
    await montar();
    const deOtras = llavePar(ajena, ajena2);
    expect(await cola()).toEqual([llavePar(b, c), llavePar(c, d), deOtras, llavePar(a, b)].sort());
    const antes = await foto();
    await unir(a, b);
    expect(await cola()).toEqual([llavePar(a, c), llavePar(c, d), deOtras].sort());
    expect(await otro.exists(llavePar(a, b), llavePar(b, c))).toBe(0);
    const despues = await foto();
    for (const k of [deOtras, llavePar(c, d)]) expect(despues[k]).toEqual(antes[k]);
    // Tampoco al volver a buscar parecidas de a, ni de la otra.
    await otro.sadd('duplicados:por-buscar', a.id, d.id);
    await preparar();
    expect(await cola()).not.toContain(llavePar(a, d));
  });

  it('si c no se parece a a, no queda par; el que estaba pendiente entre a y quien es distinta de b, sale', async () => {
    await sync(alta(ajena), alta(b), alta(c));
    await unir(ajena, b);
    expect(await cola()).toEqual([]);
    await vaciar();
    await sync(alta(a), alta(b), alta(d));
    await separar(b, d);
    expect(await cola()).toContain(llavePar(a, d));
    await unir(a, b);
    expect(await cola()).toEqual([]);
  });

  it('un id que contiene al de b no pierde sus pares', async () => {
    const [corta, larga] = [paciente({ id: 'ficha-00', nombre: 'Rosa', ...persona }), paciente({ id: 'ficha-001', nombre: 'Rosa', ...persona })];
    await sync(alta(ajena), alta(corta), alta(larga), alta(paciente({ id: 'otra-ficha-9', nombre: 'Rosa', ...persona })));
    await unir(ajena, corta);
    expect(await cola()).toEqual(['duplicado:ficha-001|otra-ficha-9']);
  });

  it('separar quita solo ese par y las marca distintas', async () => {
    await sync(alta(a), alta(b), alta(c));
    const revivir = caerEn(1), antes = await foto();
    expect(await separar(a, b)).toBe(500);
    revivir();
    expect(await foto()).toEqual(antes);
    expect(await separar(a, b)).toBe(200);
    expect(await cola()).toEqual([llavePar(a, c), llavePar(b, c)].sort());
    expect(await otro.exists(llavePar(a, b))).toBe(0);
    expect([await otro.smembers(`distintas:${a.id}`), await otro.smembers(`distintas:${b.id}`)]).toEqual([[b.id], [a.id]]);
    const hecha = await foto();
    expect(hecha.eventos.at(-1)).toContain('duplicado-separar');
    expect(await separar(b, a)).toBe(200);
    expect(await foto()).toEqual(hecha);
  });

  it('una unión que llega tarde no pisa un «separar», y al revés', async () => {
    await sync(alta(a), alta(b), alta(c));
    expect(await separar(a, b)).toBe(200);
    const separadas = await foto();
    expect(await unir(a, b)).toBe(409);
    expect(await unir(b, a)).toBe(409);
    expect(await foto()).toEqual(separadas);
    expect(await unir(a, c)).toBe(200);
    const unidas = await foto();
    expect(await separar(a, c)).toBe(409);
    expect(await foto()).toEqual(unidas);
    expect(await separar(a, b)).toBe(200); // reenviar lo que ya estaba hecho no cambia nada
    expect(await foto()).toEqual(unidas);
  });

  it('si b y c son distintas y b se une en a, a y c también lo son: ni una pantalla vieja las puede unir', async () => {
    await sync(alta(a), alta(b), alta(c));
    expect(await separar(b, c)).toBe(200);
    expect(await cola()).toContain(llavePar(a, c));
    expect(await unir(a, b)).toBe(200);
    expect(await cola()).toEqual([]);
    const antes = await foto();
    for (const [x, y] of [[a, c], [c, a]] as const) expect(await unir(x, y)).toBe(409);
    expect(await foto()).toEqual(antes);
  });

  it('separar limpia un par viejo de fichas que ya no están', async () => {
    const [x, y] = [{ id: 'perdida-1' }, { id: 'perdida-2' }];
    await otro.zadd('duplicados', 0.9, llavePar(x, y));
    await otro.hset(llavePar(x, y), { a: x.id, b: y.id, puntaje: '0.900', razones: 'nombre parecido' });
    expect(await separar(x, y)).toBe(200);
    expect(await otro.exists('duplicados', llavePar(x, y))).toBe(0);
  });
});

describe('GET /duplicados por páginas', () => {
  // Pares escritos directo en la cola: 130, y de 30 en 30 con el mismo puntaje.
  const N = 130;
  const parDe = (i: number) => { const n = String(i).padStart(3, '0'); return { a: `ficha-a-${n}`, b: `ficha-b-${n}`, llave: `duplicado:ficha-a-${n}|ficha-b-${n}`, puntaje: 1 - Math.floor(i / 30) * 0.03 }; };
  async function poner(...is: number[]) {
    const m = otro.multi();
    for (const { a, b, llave, puntaje } of is.map(parDe)) {
      for (const id of [a, b]) m.hset(`paciente:${id}`, { id, folio: id, nombre: 'Rosa', apellidoPaterno: 'Ficticia', comunidad: 'Tuxpan', creada: '2026-11-21' });
      m.hset(llave, { a, b, puntaje: puntaje.toFixed(3), razones: 'nombre parecido' }).zadd('duplicados', puntaje, llave);
    }
    await m.exec();
  }
  const quitar = async (i: number) => { const { llave } = parDe(i); await otro.multi().zrem('duplicados', llave).del(llave).exec(); };
  const pagina = (cursor: string | null, limite?: number) => get(`/api/duplicados?${new URLSearchParams({ ...(limite ? { limite: String(limite) } : {}), ...(cursor ? { cursor } : {}) })}`);
  async function recorrer(limite: number, entrePaginas: (n: number, vistos: string[]) => Promise<unknown> = async () => {}) {
    const vistos: string[] = [];
    let cursor: string | null = null, n = 0;
    do {
      const r: any = await pagina(cursor, limite);
      expect(r.pares.length).toBeLessThanOrEqual(limite);
      vistos.push(...r.pares.map((p: any) => p.llave));
      cursor = r.siguiente;
      await entrePaginas(++n, vistos);
    } while (cursor && n < 200);
    return vistos;
  }
  const todos = Array.from({ length: N }, (_, i) => i);

  it('sin límite trae 50, dice cuántos hay y el puntaje más alto va primero', async () => {
    await poner(...todos);
    const r = await get('/api/duplicados');
    expect([r.pares.length, r.total]).toEqual([50, N]);
    expect(r.siguiente).toEqual(expect.any(String));
    expect(r.pares[0]).toMatchObject({ puntaje: 1, razones: 'nombre parecido', a: { folio: expect.any(String) }, b: { folio: expect.any(String) } });
    const puntajes = r.pares.map((p: any) => p.puntaje);
    expect(puntajes).toEqual([...puntajes].sort((x, y) => y - x));
  });

  it.each([1, 7, 50, 130, 500])('en páginas de %i salen todos una sola vez, con todo y empates', async (limite) => {
    await poner(...todos);
    const vistos = await recorrer(limite);
    expect(vistos).toHaveLength(N);
    expect(new Set(vistos).size).toBe(N);
  }, 30_000);

  it('una cola vacía no tiene siguiente', async () => {
    expect(await pagina(null)).toEqual({ pares: [], total: 0, siguiente: null });
  });

  it('si se resuelven pares entre páginas, incluido el último que se vio, no se salta ni se repite ninguno', async () => {
    await poner(...todos);
    const quitados = new Set<string>();
    const vistos = await recorrer(20, async (_, van) => {
      const ultimo = van[van.length - 1], otroMas = van[van.length - 5];
      for (const llave of [ultimo, otroMas]) { quitados.add(llave); await otro.zrem('duplicados', llave); await otro.del(llave); }
    });
    expect(new Set(vistos).size).toBe(vistos.length);
    expect(vistos).toHaveLength(N);
    expect((await pagina(null)).total).toBe(N - quitados.size);
  });

  it('si entran pares entre páginas, los que ya estaban salen todos y ninguno se repite', async () => {
    await poner(...todos.filter((i) => i % 2 === 0));
    const vistos = await recorrer(10, async (n) => { await poner(...todos.filter((i) => i % 2 === 1).slice((n - 1) * 5, n * 5)); });
    expect(new Set(vistos).size).toBe(vistos.length);
    expect(vistos).toEqual(expect.arrayContaining(todos.filter((i) => i % 2 === 0).map((i) => parDe(i).llave)));
  });

  it('si el resto se resolvió, la siguiente página viene vacía y termina', async () => {
    await poner(...todos);
    const { siguiente } = await pagina(null, 100);
    for (const i of todos) await quitar(i);
    expect(await pagina(siguiente)).toEqual({ pares: [], total: 0, siguiente: null });
  });

  it('un cursor inventado o un límite fuera de rango es 400', async () => {
    const malos = ['cursor=nada', `cursor=${Buffer.from('["x","y"]').toString('base64url')}`, `cursor=${Buffer.from('[1]').toString('base64url')}`, 'limite=0', 'limite=501', 'limite=mucho'];
    for (const q of malos) expect((await coord.request(`/api/duplicados?${q}`)).status, q).toBe(400);
  });
});

it('una ficha unida no sale en ninguna lista, tampoco si se unió antes de este cambio', async () => {
  if (await hayModuloSearch(valkey)) await crearIndice(valkey); // vaciar la base se lleva el índice de búsqueda
  const vieja = paciente({ nombre: 'Lupita', ...persona });
  await sync(alta(a), alta(b), alta(vieja));
  await otro.hset(`paciente:${vieja.id}`, 'fusionadaEn', a.id); // antes, unir la dejaba en los índices
  await unir(a, b);
  expect((await post('/api/jornadas', { comunidad: 'Tuxpan', estado: 'Jalisco', fecha: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date()) })).status).toBe(201);
  expect(ids(await get('/api/pacientes?comunidad=tuxpan'))).toEqual([a.id]);
  await vi.waitFor(async () => { // con valkey-search, el índice se llena en segundo plano
    const buscar = await get(`/api/buscar?${new URLSearchParams({ nombre: 'Lupe', apellidoPaterno: 'Hernández', apellidoMaterno: 'Velázquez' })}`);
    expect(buscar.resultados.map((r: any) => r.paciente.id)).toEqual([a.id]);
  }, 2_000);
  expect((await get('/api/resumen')).personasUnicas).toBe(1);
  expect((await get('/api/jornadas'))[0].pacientesPrevias).toBe(1);
  expect((await get('/api/estadisticas')).pacientes).toBe(1);
  expect(await ficha(b)).toMatchObject({ id: b.id, fusionadaEn: a.id });
});

it('si el conteo de pacientes no se puede leer, contesta error y no una cifra menor', async () => {
  await sync(alta(a), alta(ajena));
  expect(await get('/api/estadisticas')).toMatchObject({ pacientes: 2 });
  await otro.set('paciente:dañada', 'no es una ficha');
  await otro.sadd('pacientes', 'dañada');
  expect((await coord.request('/api/estadisticas')).status).toBe(500);
});

it('lo que se lee por lotes no pierde ni repite a nadie cuando son más de un lote', async () => {
  // Apellidos que no se parecen: aquí no se buscan duplicadas.
  const letras = (i: number) => [...'bdfklmnprt'][i % 10] + [...'aeiou'][Math.floor(i / 10) % 5], apellido = (i: number) => letras(i) + letras(Math.floor(i / 50)) + letras(i * 7);
  const N = 520, gente = Array.from({ length: N }, (_, i) => paciente({ id: `paciente-${i}`, nombre: apellido(i * 3), apellidoPaterno: apellido(i), comunidad: i % 2 ? 'Tuxpan' : 'Naupan' }));
  // En las orillas de cada lote (250 y 500), alguien con algo por hacer.
  const con = [0, 249, 250, 251, 499, 500, 501, N - 1];
  for (let i = 0; i < N; i += 100) await sync(...gente.slice(i, i + 100).map((p) => alta(p)));
  await sync(...con.flatMap((i) => [vis(visita(gente[i].id)), est(estudio(gente[i].id, { id: `normal-${i}`, resultado: 'normal' })), est(estudio(gente[i].id, { id: `cero-${i}`, resultado: 'pendiente', clasificacion: 'BI-RADS 0' }))]));
  const todas = [...await get('/api/pacientes?comunidad=tuxpan'), ...await get('/api/pacientes?comunidad=naupan')];
  expect(ids(todas).sort()).toEqual(ids(gente).sort());
  expect(todas.filter((p: any) => p.estudios.length).map((p: any) => [p.id, p.estudios.length, p.visitas.length]).sort()).toEqual(con.map((i) => [`paciente-${i}`, 2, 1]).sort());
  expect(todas.find((p: any) => p.id === 'paciente-250')).toEqual(await ficha(gente[250]));
  expect(await get('/api/resumen')).toMatchObject({ personasUnicas: N, visitas: con.length, estudios: { total: 2 * con.length } });
  expect((await get('/api/seguimiento/incompletos')).map((x: any) => x.estudioId).sort()).toEqual(con.map((i) => `cero-${i}`).sort());
  const enfermera = comoRol(app, valkey, 'enfermeria');
  expect((await (await enfermera.request('/api/seguimiento')).json() as any[]).map((x) => x.estudioId).sort()).toEqual(expect.arrayContaining(con.map((i) => `normal-${i}`).sort()));
}, 120_000);

describe('al unir, la ficha que queda hereda lo que le falta', () => {
  it('toma nacimiento, idExterno y entidadNacimiento solo si los tenía vacíos', async () => {
    const nombre = { nombre: 'Hermelinda', apellidoPaterno: 'Zamudio', apellidoMaterno: 'Rojo' };
    const queda = paciente({ ...nombre, edad: 47, entidadNacimiento: 'Puebla' });
    const seVa = paciente({ ...nombre, nacimiento: '1979-03-02', idExterno: 'EXT-77', entidadNacimiento: 'Oaxaca' });
    await sync(alta(queda), alta(seVa));
    const antes = await ficha(queda);
    expect(antes.nacimiento).toBeUndefined();
    expect(await unir(queda, seVa)).toBe(200);
    const despues = await ficha(queda);
    expect(despues).toMatchObject({ id: queda.id, nacimiento: '1979-03-02', idExterno: 'EXT-77', entidadNacimiento: 'Puebla' });
    expect(despues.version).toBeGreaterThan(antes.version);
    // Con todo lleno no pisa nada.
    const llena = paciente({ ...nombre, nombre: 'Linda', nacimiento: '1980-01-01', idExterno: 'EXT-88', entidadNacimiento: 'Jalisco' });
    await sync(alta(llena));
    expect(await unir(queda, llena)).toBe(200);
    expect(await ficha(queda)).toMatchObject({ nacimiento: '1979-03-02', idExterno: 'EXT-77', entidadNacimiento: 'Puebla' });
  });
});
