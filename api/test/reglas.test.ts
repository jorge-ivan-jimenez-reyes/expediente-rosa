// Una sola regla de seguimiento: los casos de contrato/casos-seguimiento.json dan lo mismo
// en la función, al sincronizar y cuando patología captura el resultado.
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

process.env.VALKEY_URL = process.env.VALKEY_URL_TEST_REGLAS ?? new URL('/5', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
if (!/\/5$/.test(process.env.VALKEY_URL)) throw new Error('estas pruebas limpian la base: la URL debe terminar en /5');

const { default: app, valkey, cerrar } = await import('../src/index');
const { decidirSeguimiento, estaIncompleto, BETHESDA } = await import('../src/reglas');
const { comoRol } = await import('./ayuda');
const coord = comoRol(app, valkey, 'coordinacion'), medico = comoRol(app, valkey, 'medico'), patologa = comoRol(app, valkey, 'patologia'), enfermera = comoRol(app, valkey, 'enfermeria');

type Caso = { estudio: { tipo: string; resultado: string; clasificacion?: string; conducta?: string }; plazo: string | null; motivo?: string; incompleto?: boolean };
const { casos, bethesda } = JSON.parse(readFileSync(new URL('../../contrato/casos-seguimiento.json', import.meta.url), 'utf8')) as { casos: Caso[]; bethesda: string[] };
const nombre = ({ estudio: e }: Caso) => [e.tipo, e.resultado, e.clasificacion, e.conducta].filter(Boolean).join(' · ');

const paciente = () => ({ id: randomUUID(), folio: 'F-1', nombre: 'Eva', apellidoPaterno: 'Ruiz', edad: 50, comunidad: 'Tuxpan', consentimiento: '2026-12-01T10:00:00Z', creadaPor: 'x', creada: '2026-12-01T10:00:00Z' });
const json = (body: object) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const sync = async (...eventos: object[]) => {
  const r = await medico.request('/api/sync', json({ dispositivo: 'd', eventos: eventos.map((e) => ({ llave: randomUUID(), ...e })) }));
  expect(r.status).toBe(200);
};
const get = async (ruta: string) => (await coord.request(ruta)).json() as Promise<any>;
const estudio = (pacienteId: string, o: object) => ({ id: randomUUID(), pacienteId, fecha: '2026-12-01', registradoPor: 'x', ...o });
const dias = (f: any) => Math.round((Date.parse(f.fechaLimite) - Date.parse(f.fecha)) / 86_400_000);

beforeEach(async () => { await valkey.flushdb(); });
afterAll(async () => { await valkey.flushdb(); await cerrar(); });

describe('regla de seguimiento', () => {
  it.each(casos.map((c) => [nombre(c), c] as const))('%s', (_, c) => {
    const r = decidirSeguimiento(c.estudio as any);
    expect(r?.plazo ?? null).toBe(c.plazo);
    if (c.motivo) expect(r?.motivo).toBe(c.motivo);
    expect(estaIncompleto(c.estudio as any)).toBe(!!c.incompleto);
  });

  it('el catálogo de Bethesda es uno solo, también en el panel', () => {
    expect([...BETHESDA]).toEqual(bethesda);
    const panel = readFileSync(new URL('../../panel/app.js', import.meta.url), 'utf8').match(/const BETHESDA = (\[.*?\])/)![1];
    expect(JSON.parse(panel.replaceAll("'", '"')).sort()).toEqual([...bethesda].sort());
  });

  it('al sincronizar entran a seguimiento los mismos, con su plazo', async () => {
    const p = paciente();
    const es = casos.map((c) => estudio(p.id, c.estudio));
    await sync({ tipo: 'alta', paciente: p }, ...es.map((e) => ({ tipo: 'estudio', estudio: e })));
    const filas = new Map((await get('/api/seguimiento')).map((f: any) => [f.estudioId, f]));
    for (const [i, c] of casos.entries()) {
      const f = filas.get(es[i].id) as any;
      expect(!!f, nombre(c)).toBe(!!c.plazo);
      if (f) expect(dias(f) > 100, nombre(c)).toBe(c.plazo === '6-meses');
    }
  });

  it('cuando patología lo captura, decide igual con o sin el prefijo «Bethesda:»', async () => {
    const paps = casos.filter((c) => c.estudio.tipo === 'papanicolaou' && c.estudio.resultado !== 'pendiente');
    for (const c of paps) {
      const p = paciente(), e = estudio(p.id, { tipo: 'papanicolaou', resultado: 'pendiente' });
      await sync({ tipo: 'alta', paciente: p }, { tipo: 'estudio', estudio: e });
      const r = await patologa.request(`/api/estudios/${e.id}/interpretacion`, json({ resultado: c.estudio.resultado, clasificacion: c.estudio.clasificacion }));
      expect(r.status).toBe(200);
      expect((await r.json() as any).seguimiento, nombre(c)).toBe(!!c.plazo);
    }
  });
});

describe('BI-RADS 0', () => {
  const cero = (id: string, o: object = {}) => estudio(id, { tipo: 'mastografia', resultado: 'pendiente', clasificacion: 'BI-RADS 0', ...o });
  const lista = async () => (await get('/api/seguimiento/incompletos')).map((f: any) => f.estudioId);

  it('sale en la lista de incompletos, sin fecha límite, hasta que haya otra imagen', async () => {
    const p = paciente(), e = cero(p.id);
    await sync({ tipo: 'alta', paciente: p }, { tipo: 'estudio', estudio: e });
    const [f] = await get('/api/seguimiento/incompletos');
    expect(f).toMatchObject({ estudioId: e.id, tipo: 'mastografia', fecha: '2026-12-01', paciente: { id: p.id, folio: 'F-1', comunidad: 'Tuxpan' } });
    expect(f).not.toHaveProperty('fechaLimite');
    await sync({ tipo: 'estudio', estudio: estudio(p.id, { tipo: 'papanicolaou', resultado: 'normal', fecha: '2026-12-10' }) });
    await sync({ tipo: 'estudio', estudio: estudio(p.id, { tipo: 'mastografia', resultado: 'normal', clasificacion: 'BI-RADS 1', fecha: '2025-01-10' }) });
    expect(await lista()).toEqual([e.id]); // ni un papanicolaou ni una imagen anterior la completan
    await sync({ tipo: 'estudio', estudio: estudio(p.id, { tipo: 'ultrasonido', resultado: 'normal', clasificacion: 'BI-RADS 2', fecha: '2026-12-10' }) });
    expect(await lista()).toEqual([]);
  });

  it('si ya está en seguimiento por otra razón no sale dos veces, y se filtra por comunidad', async () => {
    const p = paciente(), conPlazo = cero(p.id, { conducta: 'referencia' }), sinPlazo = cero(p.id);
    await sync({ tipo: 'alta', paciente: p }, { tipo: 'estudio', estudio: conPlazo }, { tipo: 'estudio', estudio: sinPlazo });
    expect(await lista()).toEqual([sinPlazo.id]);
    expect(await get('/api/seguimiento/incompletos?comunidad=tuxpan')).toHaveLength(1);
    expect(await get('/api/seguimiento/incompletos?comunidad=naupan')).toEqual([]);
  });

  it('enfermería no la ve: el nombre de la lista ya dice el resultado', async () => {
    expect((await enfermera.request('/api/seguimiento/incompletos')).status).toBe(403);
    expect((await medico.request('/api/seguimiento/incompletos')).status).toBe(200);
  });
});
