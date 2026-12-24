// Lo que viaja no se queda en cachés, el panel no corre código ajeno y una bajada sin cambios no se repite.
import { it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

process.env.VALKEY_URL = process.env.VALKEY_URL_TEST_CABECERAS ?? new URL('/3', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
if (!/\/3$/.test(process.env.VALKEY_URL)) throw new Error('estas pruebas limpian la base: la URL debe terminar en /3');

const { default: raiz, valkey, cerrar } = await import('../src/index');
const { comoRol } = await import('./ayuda');
const app = comoRol(raiz, valkey, 'medico');
const alta = async () => {
  const id = randomUUID();
  const paciente = { id, folio: 'F-1', nombre: 'Eva', apellidoPaterno: 'Ruiz', edad: 50, comunidad: 'Tuxpan', consentimiento: '2026-12-01T10:00:00Z', creadaPor: 'x', creada: '2026-12-01T10:00:00Z' };
  expect((await app.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispositivo: 'd', eventos: [{ llave: randomUUID(), tipo: 'alta', paciente }] }) })).status).toBe(200);
};

beforeAll(async () => { await valkey.flushdb(); await alta(); await alta(); });
afterAll(async () => { await valkey.flushdb(); await cerrar(); });

it('ninguna respuesta de la API se guarda en disco, tampoco los errores', async () => {
  for (const r of [await app.request('/api/pacientes?comunidad=Tuxpan'), await raiz.request('/api/pacientes'), await raiz.request('/api/salud'), await app.request('/api/no-existe')])
    expect(r.headers.get('cache-control')).toBe('no-store');
});

it('el panel solo carga lo suyo y nadie lo mete en un marco', async () => {
  const r = await raiz.request('/panel/');
  expect(r.status).toBe(200);
  const csp = r.headers.get('content-security-policy')!;
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("form-action 'self'");
  expect(csp).not.toMatch(/script-src[^;]*unsafe/);
  expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  expect(r.headers.get('referrer-policy')).toBe('no-referrer');
  // Con esa política, un <script> escrito en el HTML no correría.
  expect(readFileSync(new URL('../../panel/index.html', import.meta.url), 'utf8')).not.toMatch(/<script(?![^>]*\bsrc=)/);
});

it('si nada cambió, la bajada de la comunidad no manda las fichas otra vez', async () => {
  const una = await app.request('/api/pacientes?comunidad=Tuxpan');
  const etag = una.headers.get('etag')!;
  expect(etag).toBeTruthy();
  const dos = await app.request('/api/pacientes?comunidad=Tuxpan', { headers: { 'if-none-match': etag } });
  expect(dos.status).toBe(304);
  expect(await dos.text()).toBe('');
  await alta();
  const tres = await app.request('/api/pacientes?comunidad=Tuxpan', { headers: { 'if-none-match': etag } });
  expect(tres.status).toBe(200);
  expect(await tres.json()).toHaveLength(3);
});

// Una lista bajada antes de restaurar un respaldo no se distingue de una de después: la respuesta lo tiene que decir, también si nada cambió.
it('la lista y la ficha dicen de qué base son', async () => {
  const { epoca } = await (await app.request('/api/decisiones')).json(), lista = await app.request('/api/pacientes?comunidad=Tuxpan');
  expect(epoca).toBeTruthy();
  expect(lista.headers.get('x-epoca')).toBe(epoca);
  const igual = await app.request('/api/pacientes?comunidad=Tuxpan', { headers: { 'if-none-match': lista.headers.get('etag')! } });
  expect([igual.status, igual.headers.get('x-epoca'), igual.headers.get('cache-control')]).toEqual([304, epoca, 'no-store']);
  const [{ id }] = await lista.json();
  expect((await app.request(`/api/pacientes/${id}`)).headers.get('x-epoca')).toBe(epoca);
});

it('sin sesión no hay 304: no confirma que la copia de alguien sigue vigente', async () => {
  const etag = (await app.request('/api/pacientes?comunidad=Tuxpan')).headers.get('etag')!;
  expect((await raiz.request('/api/pacientes?comunidad=Tuxpan', { headers: { 'if-none-match': etag } })).status).toBe(401);
});

// La bitácora es el registro de quién hizo qué: no se recorta sola.
it('un sync con 20,000 entradas previas en la bitácora agrega la suya y conserva la primera', async () => {
  const ENTRADAS = 20_000;
  await valkey.flushdb();
  const p = valkey.pipeline();
  for (let i = 0; i < ENTRADAS; i++) p.xadd('eventos', `${i + 1}-0`, 'tipo', 'alta', 'autor', 'enf-1');
  await p.exec();
  const paciente = { id: randomUUID(), folio: 'B-1', nombre: 'Eulalia', apellidoPaterno: 'García', comunidad: 'Tuxpan', consentimiento: '2026-11-21', creadaPor: 'enf-1', creada: '2026-11-21' };
  const r = await comoRol(raiz, valkey, 'enfermeria').request('/api/sync', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dispositivo: 'test', eventos: [{ llave: randomUUID(), tipo: 'alta', paciente }] }),
  });
  expect(r.status).toBe(200);
  expect(await valkey.xlen('eventos')).toBe(ENTRADAS + 1);
  expect((await valkey.xrange('eventos', '-', '+', 'COUNT', 1))[0][0]).toBe('1-0');
});
