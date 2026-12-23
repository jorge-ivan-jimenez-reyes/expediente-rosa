// La bitácora es el registro de quién hizo qué: no se recorta sola.
// Usa Valkey real en la DB 9 (se limpia).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { comoRol } from './ayuda';

process.env.VALKEY_URL = process.env.VALKEY_URL_TEST_BITACORA ?? new URL('/9', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
const { default: raiz, valkey, cerrar } = await import('../src/index');
const app = comoRol(raiz, valkey, 'enfermeria');

const ENTRADAS = 20_000;

beforeAll(async () => {
  expect(process.env.VALKEY_URL).toMatch(/\/9$/); // nunca borrar la DB de la demo
  await valkey.flushdb();
  const p = valkey.pipeline();
  for (let i = 0; i < ENTRADAS; i++) p.xadd('eventos', `${i + 1}-0`, 'tipo', 'alta', 'autor', 'enf-1');
  await p.exec();
});
afterAll(async () => { await valkey.flushdb(); await cerrar(); });

describe('bitácora', () => {
  it('un sync con 20,000 entradas previas agrega la suya y conserva la primera', async () => {
    const paciente = { id: randomUUID(), folio: 'B-1', nombre: 'Eulalia', apellidoPaterno: 'García', comunidad: 'Tuxpan', consentimiento: '2026-11-21', creadaPor: 'enf-1', creada: '2026-11-21' };
    const r = await app.request('/api/sync', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dispositivo: 'test', eventos: [{ llave: randomUUID(), tipo: 'alta', paciente }] }),
    });
    expect(r.status).toBe(200);
    expect(await valkey.xlen('eventos')).toBe(ENTRADAS + 1);
    expect((await valkey.xrange('eventos', '-', '+', 'COUNT', 1))[0][0]).toBe('1-0');
  });
});
