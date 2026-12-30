// C4: búsqueda KNN con valkey-search. Corre solo si hay un valkey-bundle en
// VALKEY_BUNDLE_URL (por defecto localhost:6380, DB 15); si no, se salta.
//   docker run -d --rm --name eira-c4-bundle -p 6380:6379 valkey/valkey-bundle:8
import { describe, it, expect, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import Valkey from 'iovalkey';
import { comoRol } from './ayuda';
import { asignarComunidades, crearUsuario, entrar } from '../src/sesion';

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

  it('una cuenta con comunidades asignadas encuentra a la suya aunque haya más de k*3 ajenas más cercanas', async () => {
    const k = 2, misma = { nombre: 'Elvira', apellidoPaterno: 'Montes', apellidoMaterno: 'Lara', nacimiento: '1980-01-01' };
    // Diez de otra comunidad que se llaman justo como se busca, y la propia, escrita un poco distinto: queda más lejos que todas.
    const propia = alta({ ...misma, apellidoMaterno: 'Luna', comunidad: 'Tecolutla' });
    const eventos = [...Array.from({ length: 10 }, () => alta({ ...misma, comunidad: 'Zozocolco' })), propia];
    const sembrado = await app.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispositivo: 't', eventos }) });
    expect(sembrado.status).toBe(200);
    const login = `enf-${randomUUID().slice(0, 8)}`;
    await crearUsuario(valkey, { login, rol: 'enfermeria', nombre: 'Prueba enfermería', contrasena: 'contrasena-de-prueba' });
    expect(await asignarComunidades(valkey, login, ['Tecolutla'])).toBe(true);
    const sesion = await entrar(valkey, login, 'contrasena-de-prueba', 'pruebas');
    if (!sesion.ok) throw new Error('no se pudo entrar');
    const ruta = `/api/buscar?nombre=Elvira&apellidoPaterno=Montes&apellidoMaterno=Lara&k=${k}`;
    const buscar = async (quien: 'coordinacion' | 'enfermeria') => (await (await (quien === 'coordinacion' ? app.request(ruta) : raiz.request(ruta, { headers: { authorization: `Bearer ${sesion.token}` } }))).json()) as any;
    // Cada espera dice qué paso no llegó. La prueba dura más que sus esperas: con el tope de 5 s de vitest
    // se cortaba antes de que la espera dijera qué había fallado.
    const espera = { timeout: 10_000, interval: 100 };
    // Para que valga: sin límite, las k que salen son de la otra comunidad.
    await vi.waitFor(async () => {
      const r = await buscar('coordinacion');
      expect(r.motor).toBe('valkey-search');
      expect(r.resultados.map((x: any) => x.paciente.comunidad)).toEqual(['Zozocolco', 'Zozocolco']);
    }, espera);
    await vi.waitFor(async () => {
      const r = await buscar('enfermeria');
      expect(r.motor).toBe('valkey-search');
      expect(r.resultados.map((x: any) => x.paciente.id)).toEqual([propia.paciente.id]);
    }, espera);
  }, 30_000);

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
