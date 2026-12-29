// Los índices de «por avisar» e «incompletos»: lo que contestan las listas con el índice tiene que ser lo mismo
// que recorriendo a todas las pacientes, pase lo que pase en medio. Valkey real en la DB 9 (se limpia).
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import { aceptar, comoRol } from './ayuda';

process.env.VALKEY_URL = process.env.VALKEY_URL_TEST_INDICES ?? new URL('/9', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
process.env.CLAVE_DATOS = randomBytes(32).toString('base64');

const { default: raiz, valkey, cerrar, indices, reconstruirIndices, preparar } = await import('../src/index');
const coord = comoRol(raiz, valkey, 'coordinacion'), medico = comoRol(raiz, valkey, 'medico');
const enfermera = comoRol(raiz, valkey, 'enfermeria'), patologa = comoRol(raiz, valkey, 'patologia', 'Dra. Patóloga', '1234567');
type Cuenta = typeof coord;

const AVISAR = 'indice:por-avisar', INCOMPLETOS = 'indice:incompletos';
const COMUNIDADES = ['Tuxpan', 'Metlatónoc', 'San Martín Peras'];
const DIA = 24 * 60 * 60 * 1000;

// Azar con semilla: si falla, la semilla sale en el nombre de la prueba y se puede repetir.
function azar(semilla: number) {
  let a = semilla >>> 0;
  const r = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const uno = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)]!;
  let n = 0;
  return { r, uno, id: (que: string) => `${que}-${semilla}-${String(++n).padStart(5, '0')}` };
}

const json = (body: object) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const post = (como: Cuenta, ruta: string, body: object) => como.request(ruta, json(body));
async function sync(como: Cuenta, eventos: object[]) {
  const r = await post(como, '/api/sync', { protocolo: 1, dispositivo: 'prueba', eventos });
  expect(r.status).toBe(200);
  return (await r.json()) as { resultados: { estado: string; conflictoId?: string }[] };
}
async function lista(como: Cuenta, ruta: string) {
  const r = await como.request(ruta);
  expect(r.status).toBe(200);
  return ((await r.json()) as object[]).map((x) => JSON.stringify(x)).sort(); // «incompletos» no desempata las fechas iguales
}
/** Las cuatro listas que usan los índices, y enfermería con cada comunidad. */
async function listas() {
  const out: Record<string, string[]> = {};
  out.avisar = await lista(enfermera, '/api/seguimiento');
  out.incompletos = await lista(medico, '/api/seguimiento/incompletos');
  for (const c of COMUNIDADES) {
    out[`avisar ${c}`] = await lista(enfermera, `/api/seguimiento?comunidad=${encodeURIComponent(c)}`);
    out[`incompletos ${c}`] = await lista(medico, `/api/seguimiento/incompletos?comunidad=${encodeURIComponent(c)}`);
  }
  return out;
}
/** Con el índice y recorriendo a todas. Devuelve la completa. */
async function iguales() {
  indices.listos = true;
  const rapida = await listas();
  indices.listos = false;
  const completa = await listas();
  indices.listos = true;
  expect(rapida).toEqual(completa);
  return completa;
}

beforeAll(async () => {
  expect(process.env.VALKEY_URL).toMatch(/\/9$/); // nunca borrar la DB de la demo
  await valkey.flushdb();
});
beforeEach(async () => { await valkey.flushdb(); indices.listos = false; });
afterAll(async () => {
  await valkey.flushdb();
  await cerrar();
});

type P = { id: string; comunidad: string };
type E = { id: string; pacienteId: string; tipo: string; [k: string]: unknown };

/** Una brigada inventada: altas, estudios de todo tipo, reenvíos, choques, lecturas, avisos, atenciones y uniones. */
async function historia(semilla: number, pasos: number, alPaso: (i: number) => Promise<void> = async () => {}) {
  const { r, uno, id } = azar(semilla);
  const fecha = () => new Date(Date.now() - Math.floor(r() * 400) * DIA).toISOString().slice(0, 10);
  const pacientes: P[] = [], estudios: E[] = [], unidas = new Set<string>(), enviados: { como: Cuenta; evento: object }[] = [];
  const alta = (): object => {
    const p = { id: id('paciente'), folio: `F${pacientes.length}`, nombre: uno(['Ana', 'Rosa', 'Luz', 'Irma']), apellidoPaterno: id('Apellido'), edad: 30 + Math.floor(r() * 40),
      comunidad: uno(COMUNIDADES), consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-1', creada: '2026-11-21T10:00:00Z' };
    pacientes.push(p);
    return { llave: id('llave'), tipo: 'alta', paciente: p };
  };
  const estudio = (): object => {
    const tipo = uno(['mastografia', 'ultrasonido', 'papanicolaou', 'exploracion']), imagen = tipo === 'mastografia' || tipo === 'ultrasonido';
    const e: E = { id: id('estudio'), pacienteId: uno(pacientes).id, tipo, fecha: fecha(), registradoPor: 'med-1', resultado: uno(['pendiente', 'pendiente', 'normal', 'anormal']) };
    if (r() < 0.6) e.clasificacion = imagen ? uno(['BI-RADS 0', 'BI-RADS 0', 'BI-RADS 1', 'BI-RADS 2', 'BI-RADS 3', 'BI-RADS 4', 'birads: 0']) : uno(['Negativa', 'LSIL', 'HSIL', 'ASC-US', 'insatisfactoria']);
    if (r() < 0.2) e.conducta = uno(['rutina-1-anio', 'imagen-complementaria', 'evaluacion-6-meses', 'referencia']);
    if (r() < 0.3) e.etapa = uno(['tomado', 'en-laboratorio', 'interpretado', 'avisado']);
    estudios.push(e);
    return { llave: id('llave'), tipo: 'estudio', estudio: e };
  };
  const mandar = async (como: Cuenta, evento: object) => { enviados.push({ como, evento }); return sync(como, [evento]); };
  const guardado = async (e: E) => {
    const ficha = (await (await coord.request(`/api/pacientes/${e.pacienteId}`)).json()) as { estudios?: E[] };
    return ficha.estudios?.find((x) => x.id === e.id);
  };

  await sync(coord, Array.from({ length: 12 }, alta));
  for (let i = 0; i < pasos; i++) {
    const que = r();
    if (que < 0.08) await mandar(coord, alta());
    else if (que < 0.45) await mandar(uno([enfermera, medico, coord]), estudio());
    else if (que < 0.53 && enviados.length) { const x = uno(enviados); await sync(x.como, [x.evento]); } // el mismo evento, otra vez
    else if (que < 0.58 && estudios.length) { // el mismo estudio con otra llave, y con otro contenido: choca
      const e = uno(estudios);
      await sync(uno([enfermera, medico]), [{ llave: id('llave'), tipo: 'estudio', estudio: e }]);
      const choque = await sync(medico, [{ llave: id('llave'), tipo: 'estudio', estudio: { ...e, resultado: 'anormal', clasificacion: uno(['BI-RADS 5', 'BI-RADS 0', 'HSIL']) } }]);
      const conflicto = choque.resultados[0]?.conflictoId;
      if (conflicto && r() < 0.5) await post(coord, `/api/conflictos/${conflicto}/resolver`, r() < 0.7 ? await aceptar(coord, conflicto) : { decision: 'rechazar' });
    } else if (que < 0.70 && estudios.length) { // patología lee un papanicolaou
      const e = await guardado(uno(estudios));
      if (e) await post(patologa, `/api/estudios/${e.id}/interpretacion`, { pacienteId: e.pacienteId, resultado: uno(['normal', 'anormal']), ...(r() < 0.7 ? { clasificacion: uno(['Negativa', 'LSIL', 'HSIL']) } : {}) });
    } else if (que < 0.85) { // enfermería avisa uno de su lista
      const filas = (await (await enfermera.request('/api/seguimiento')).json()) as { estudioId: string; paciente: { id: string } }[];
      if (filas.length) { const f = uno(filas); await post(enfermera, `/api/estudios/${f.estudioId}/avisado`, { pacienteId: f.paciente.id }); }
    } else if (que < 0.90) { // el médico da por atendido uno con plazo
      const filas = (await (await medico.request('/api/seguimiento')).json()) as { estudioId: string; paciente: { id: string }; fechaLimite: string; resultado?: string; interpretadoEn?: string }[];
      if (filas.length) { const f = uno(filas); await post(medico, `/api/seguimiento/${f.estudioId}/atendido`, { pacienteId: f.paciente.id, fechaLimite: f.fechaLimite, resultado: f.resultado, interpretadoEn: f.interpretadoEn }); }
    } else { // coordinación une dos fichas; lo que llegue después con el id de la unida va a la que quedó
      const vivas = pacientes.filter((p) => !unidas.has(p.id));
      const a = uno(vivas), b = uno(vivas);
      if (a.id !== b.id && (await post(coord, '/api/duplicados/resolver', { a: a.id, b: b.id, decision: 'unir' })).status === 200) unidas.add(b.id);
    }
    await alPaso(i);
  }
  return { pacientes, estudios, unidas };
}

describe('la lista con índice es la misma que recorriendo a todas', () => {
  for (const semilla of [1, 2, 3, 4]) {
    it(`después de cada paso de una brigada inventada (semilla ${semilla})`, async () => {
      await reconstruirIndices();
      let conAlgo = 0;
      const h = await historia(semilla, 150, async () => { const l = await iguales(); if (l.avisar.length && l.incompletos.length) conAlgo++; });
      expect(h.unidas.size).toBeGreaterThan(2);
      expect(conAlgo).toBeGreaterThan(50); // no se compararon puras listas vacías
    }, 120_000);
  }

  it('avisar a todas vacía el índice: no se queda con quien ya no tiene nada por avisar', async () => {
    await reconstruirIndices();
    await historia(7, 80);
    for (;;) {
      const filas = (await (await enfermera.request('/api/seguimiento')).json()) as { estudioId: string; paciente: { id: string } }[];
      if (!filas.length) break;
      for (const f of filas) expect((await post(enfermera, `/api/estudios/${f.estudioId}/avisado`, { pacienteId: f.paciente.id })).status).toBe(200);
    }
    expect(await valkey.scard(AVISAR)).toBe(0);
    await iguales();
  }, 60_000);
});

describe('reconstruir', () => {
  it('sin reconstruir en este proceso, la lista no confía en el índice', async () => {
    await historia(11, 60);
    indices.listos = false;
    const completa = await listas();
    expect(completa.avisar.length).toBeGreaterThan(0);
    await valkey.del(AVISAR, INCOMPLETOS); // como si una versión anterior hubiera escrito todo
    expect(await listas()).toEqual(completa);
  }, 60_000);

  it('una base de antes, sin índices: quedan completos, y repetirlo no cambia nada', async () => {
    await historia(12, 100);
    indices.listos = false;
    const completa = await listas();
    expect(completa.avisar.length).toBeGreaterThan(0);
    expect(completa.incompletos.length).toBeGreaterThan(0);
    const mantenidos = [await valkey.smembers(AVISAR), await valkey.smembers(INCOMPLETOS)].map((x) => x.sort());
    await valkey.del(AVISAR, INCOMPLETOS);
    await reconstruirIndices();
    expect(indices.listos).toBe(true);
    expect(await listas()).toEqual(completa);
    const reconstruidos = [await valkey.smembers(AVISAR), await valkey.smembers(INCOMPLETOS)].map((x) => x.sort());
    // Lo que se fue anotando al escribir no trae de menos, y no trae de más que lo que una reconstrucción quitaría.
    for (const [i, ids] of reconstruidos.entries()) for (const id of ids) expect(mantenidos[i]).toContain(id);
    await reconstruirIndices();
    expect([await valkey.smembers(AVISAR), await valkey.smembers(INCOMPLETOS)].map((x) => x.sort())).toEqual(reconstruidos);
    await iguales();
  }, 60_000);

  it('saca lo que sobra: fichas que no existen, unidas o sin nada pendiente', async () => {
    const h = await historia(13, 100);
    await reconstruirIndices();
    const antes = [await valkey.smembers(AVISAR), await valkey.smembers(INCOMPLETOS)].map((x) => x.sort());
    const sobran = ['no-existe', ...h.unidas, ...h.pacientes.map((p) => p.id)];
    await valkey.sadd(AVISAR, ...sobran);
    await valkey.sadd(INCOMPLETOS, ...sobran);
    await iguales(); // de más no cambia la lista
    await reconstruirIndices();
    expect([await valkey.smembers(AVISAR), await valkey.smembers(INCOMPLETOS)].map((x) => x.sort())).toEqual(antes);
  }, 60_000);

  it('lo que escribió una versión anterior mientras tanto aparece al arrancar otra vez', async () => {
    await historia(14, 40);
    await preparar();
    expect(indices.listos).toBe(true);
    await iguales();
    // Una API anterior guarda estudios sin tocar los índices.
    const p = `paciente-vieja-${Date.now()}`;
    await sync(coord, [{ llave: `l-${p}`, tipo: 'alta', paciente: { id: p, folio: 'V1', nombre: 'Vera', apellidoPaterno: 'Anterior', edad: 50, comunidad: 'Tuxpan', consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-1', creada: '2026-11-21T10:00:00Z' } }]);
    await valkey.rpush(`paciente:${p}:estudios`,
      JSON.stringify({ id: `e1-${p}`, pacienteId: p, tipo: 'mastografia', fecha: '2026-10-01', resultado: 'normal', clasificacion: 'BI-RADS 0', registradoPor: 'med-1', etapa: 'interpretado' }),
      '{"id":"renglón cort');
    indices.listos = true;
    expect((await listas()).avisar.join()).not.toContain(p); // el índice no sabe de ella
    await preparar();
    expect(await valkey.sismember(AVISAR, p)).toBe(1);
    expect(await valkey.sismember(INCOMPLETOS, p)).toBe(1);
    await valkey.lpop(`paciente:${p}:estudios`, 2);
    await reconstruirIndices(); // ya sin nada, sale
    expect(await valkey.sismember(AVISAR, p)).toBe(0);
  }, 60_000);
});
