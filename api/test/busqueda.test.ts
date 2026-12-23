// C4: búsqueda KNN con valkey-search. Corre solo si hay un valkey-bundle en
// VALKEY_BUNDLE_URL (por defecto localhost:6380, DB 15); si no, se salta.
//   docker run -d --rm --name eira-c4-bundle -p 6380:6379 valkey/valkey-bundle:8
import { describe, it, expect, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import Valkey from 'iovalkey';
import { comoRol } from './ayuda';

const URL_BUNDLE = process.env.VALKEY_BUNDLE_URL ?? 'redis://localhost:6380/15';
async function hayBundle() {
  const v = new Valkey(URL_BUNDLE, { lazyConnect: true, connectTimeout: 500, maxRetriesPerRequest: 0, retryStrategy: () => null });
  try { await v.connect(); return JSON.stringify(await v.call('MODULE', 'LIST')).includes('search'); }
  catch (e) {
    // Si alguien pidió esta prueba (el CI lo hace), no se salta en silencio.
    if (process.env.VALKEY_BUNDLE_URL) throw e;
    return false;
  } finally { v.disconnect(); }
}
const disponible = await hayBundle();
if (!disponible && process.env.VALKEY_BUNDLE_URL) throw new Error('VALKEY_BUNDLE_URL no tiene el módulo search');

describe.skipIf(!disponible)('buscar con valkey-search (KNN)', async () => {
  process.env.VALKEY_URL = URL_BUNDLE;
  const { default: raiz, valkey, cerrar, preparar } = await import('../src/index');
  const app = comoRol(raiz, valkey, 'coordinacion');
  vi.setSystemTime(new Date('2026-11-21T19:00:00Z')); // edad 47 = nacida en 1979 solo en 2026
  afterAll(async () => { vi.useRealTimers(); await valkey.flushdb(); await cerrar(); });

  const alta = (o: Record<string, unknown>) => {
    const paciente = { id: randomUUID(), folio: 'B1', consentimiento: '2026-11-21', creadaPor: 'e', creada: '2026-11-21', ...o };
    return { llave: randomUUID(), tipo: 'alta', paciente };
  };

  it('usa KNN y pone primero a la misma señora escrita distinto', async () => {
    await valkey.flushdb();
    const eventos = [
      alta({ nombre: 'María Guadalupe', apellidoPaterno: 'Hernández', apellidoMaterno: 'Velázquez', nacimiento: '1979-03-02', comunidad: 'Tuxpan' }),
      alta({ nombre: 'Rosa', apellidoPaterno: 'López', apellidoMaterno: 'Cruz', edad: 68, comunidad: 'Tuxpan' }),
      alta({ nombre: 'Carmen', apellidoPaterno: 'Ramírez', edad: 31, comunidad: 'Coyutla' }),
    ];
    await app.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispositivo: 't', eventos }) });
    expect(await preparar()).toBe('valkey-search');
    const buscar = async () => (await app.request('/api/buscar?nombre=Ma.%20Lupe&apellidoPaterno=Hdz&apellidoMaterno=Belasquez&edad=47')).json() as any;
    // El índice se llena en segundo plano. Mientras tanto tiene que encontrarla igual: contestar
    // «no hay nadie» haría que la registren otra vez.
    let r = await buscar();
    expect(r.resultados.map((x: any) => x.paciente.id)).toContain(eventos[0].paciente.id);
    await vi.waitFor(async () => { r = await buscar(); expect(r.motor).toBe('valkey-search'); }, { timeout: 10_000, interval: 100 });
    expect(r.motor).toBe('valkey-search');
    expect(r.resultados[0].paciente.id).toBe(eventos[0].paciente.id);
    expect(r.resultados[0].distancia).toBeLessThan(0.05);
    expect(r.resultados[0].posible).toBe(true);
  });

  it('si el índice se pierde o se rehace con la API viva, la sigue encontrando', async () => {
    const p = alta({ nombre: 'Eulalia', apellidoPaterno: 'Zepeda', apellidoMaterno: 'Cano', edad: 52, comunidad: 'Naupan' });
    await app.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispositivo: 't', eventos: [p] }) });
    const buscar = async () => {
      const r = await app.request('/api/buscar?nombre=Eulalia&apellidoPaterno=Zepeda&edad=52');
      expect(r.status).toBe(200);
      return (await r.json() as any);
    };
    const encontrada = async () => (await buscar()).resultados.map((x: any) => x.paciente.id);
    await vi.waitFor(async () => expect((await buscar()).motor).toBe('valkey-search'), { timeout: 10_000, interval: 100 });
    await valkey.call('FT.DROPINDEX', 'idx:pacientes');
    expect(await encontrada()).toContain(p.paciente.id); // sin índice
    expect(await encontrada()).toContain(p.paciente.id); // rehaciéndose
    await vi.waitFor(async () => expect((await buscar()).motor).toBe('valkey-search'), { timeout: 10_000, interval: 100 });
    expect(await encontrada()).toContain(p.paciente.id);
  });
});
