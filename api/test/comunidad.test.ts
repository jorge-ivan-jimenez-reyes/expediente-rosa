// La misma comunidad escrita con o sin acentos es una sola: en la bajada del teléfono, en el
// seguimiento, en el tablero del día y en lo que ya estaba guardado con la llave anterior.
import { it, expect, beforeEach, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';

process.env.VALKEY_URL = process.env.VALKEY_URL_TEST_COMUNIDAD ?? new URL('/4', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
if (!/\/4$/.test(process.env.VALKEY_URL)) throw new Error('estas pruebas limpian la base: la URL debe terminar en /4');

const { default: raiz, valkey, cerrar, preparar } = await import('../src/index');
const { comoRol } = await import('./ayuda');
const app = comoRol(raiz, valkey, 'coordinacion');

const paciente = (comunidad: string, o = {}) => ({ id: randomUUID(), folio: 'F-1', nombre: 'Eva', apellidoPaterno: 'Ruiz', edad: 50, comunidad, consentimiento: '2026-12-01T10:00:00Z', creadaPor: 'x', creada: '2026-12-01T10:00:00Z', ...o });
const post = (ruta: string, body: object) => app.request(ruta, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const get = async (ruta: string) => (await app.request(ruta)).json() as Promise<any>;
const alta = async (p: object) => expect((await post('/api/sync', { dispositivo: 'd', eventos: [{ llave: randomUUID(), tipo: 'alta', paciente: p }] })).status).toBe(200);
const enComunidad = async (c: string) => (await get(`/api/pacientes?comunidad=${encodeURIComponent(c)}`)).map((p: any) => p.id).sort();
const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());

beforeEach(async () => { await valkey.flushdb(); });
afterAll(async () => { await valkey.flushdb(); await cerrar(); });

it('el teléfono baja a las mismas pacientes que cuenta la jornada, aunque la programen sin acento', async () => {
  const a = paciente('San Martín Peras'), b = paciente('SAN  MARTIN PERAS ', { nombre: 'Luz' });
  await alta(a); await alta(b);
  expect((await post('/api/jornadas', { comunidad: 'San Martin Peras', estado: 'Oaxaca', fecha: hoy })).status).toBe(201);
  const [j] = await get('/api/jornadas');
  expect(j.pacientesPrevias).toBe(2);
  expect(await enComunidad(j.comunidad)).toEqual([a.id, b.id].sort());
  expect(await get('/api/jornada/San%20Martin%20Peras')).toMatchObject({ altas: 2 });
});

it('el seguimiento filtra igual', async () => {
  const p = paciente('Metlatónoc'); await alta(p);
  await post('/api/sync', { dispositivo: 'd', eventos: [{ llave: randomUUID(), tipo: 'estudio', estudio: { id: randomUUID(), pacienteId: p.id, tipo: 'mastografia', fecha: '2026-12-01', resultado: 'anormal', registradoPor: 'x' } }] });
  expect(await get('/api/seguimiento?comunidad=metlatonoc')).toHaveLength(1);
});

it('cambiar solo el acento no la saca de su comunidad', async () => {
  const p = paciente('Metlatonoc'); await alta(p);
  await post('/api/sync', { dispositivo: 'd', eventos: [{ llave: randomUUID(), tipo: 'actualizacion', actualizacion: { pacienteId: p.id, campos: { comunidad: 'Metlatónoc' }, versionBase: 1, autor: 'x' } }] });
  expect(await enComunidad('Metlatónoc')).toEqual([p.id]);
});

it('al arrancar pasa lo guardado con la llave anterior, también si una pasada se cortó', async () => {
  const p = paciente('Metlatónoc'); await alta(p);
  // Como quedaba antes: índice y conteo del día con acento.
  await valkey.multi().rename('pacientes:comunidad:metlatonoc', 'pacientes:comunidad:metlatónoc').rename(`jornada:metlatonoc:${hoy}`, `jornada:metlatónoc:${hoy}`).exec();
  expect(await enComunidad('Metlatónoc')).toEqual([]);
  await preparar();
  expect(await enComunidad('metlatonoc')).toEqual([p.id]);
  expect(await valkey.exists('pacientes:comunidad:metlatónoc')).toBe(0);
  expect(await get('/api/jornada/Metlatonoc')).toMatchObject({ altas: 1 });
  await preparar();
  expect(await enComunidad('Metlatónoc')).toEqual([p.id]);
});
