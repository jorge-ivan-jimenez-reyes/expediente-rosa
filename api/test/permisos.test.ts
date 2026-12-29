// Qué recibe cada rol y qué puede afirmar un teléfono sobre un estudio, por la API completa.
// Valkey real en la DB 5 (se limpia).
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { aceptar, atender, comoRol } from './ayuda';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 }); // scrypt es lento a propósito y el CI tiene pocos núcleos
const URL_PRUEBA = process.env.VALKEY_URL_TEST_PERMISOS ?? new URL('/1', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
if (!/^rediss?:\/\/[^/?#]+\/1$/.test(URL_PRUEBA)) throw new Error('estas pruebas limpian la base: la URL debe terminar en /1'); // nunca borrar la DB de la demo
process.env.VALKEY_URL = URL_PRUEBA;
process.env.CLAVE_DATOS = randomBytes(32).toString('base64');

const { default: raiz, valkey, cerrar } = await import('../src/index');
const enfermera = comoRol(raiz, valkey, 'enfermeria'), medico = comoRol(raiz, valkey, 'medico'), coord = comoRol(raiz, valkey, 'coordinacion');
const patologa = comoRol(raiz, valkey, 'patologia', 'Dra. Sembrada', '7654321');
type Cliente = typeof enfermera;

const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
const paciente = (o: Record<string, unknown> = {}) => ({
  id: randomUUID(), folio: 'F-' + randomUUID().slice(0, 4), nombre: 'Ana', apellidoPaterno: 'Robles', apellidoMaterno: 'Díaz', nacimiento: '1980-01-01', comunidad: 'Zozocolco',
  municipio: 'Zozocolco, Jalisco', consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-1', creada: '2026-11-21T10:00:00Z', ...o,
});
const estudio = (pacienteId: string, o: Record<string, unknown> = {}) => ({ id: randomUUID(), pacienteId, tipo: 'papanicolaou', fecha: '2026-11-21', resultado: 'pendiente', registradoPor: 'med-1', ...o });
const alta = (p: object) => ({ llave: randomUUID(), tipo: 'alta', paciente: p });
const est = (e: object) => ({ llave: randomUUID(), tipo: 'estudio', estudio: e });

const json = (body: object = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function sync(como: Cliente, ...eventos: object[]) {
  const r = await como.request('/api/sync', json({ dispositivo: 'tel-1', eventos }));
  expect(r.status).toBe(200);
  const j = await r.json() as any;
  expect(j.aplicados + j.repetidos).toBe(eventos.length);
  return j;
}
async function get(como: Cliente, ruta: string) {
  const r = await como.request(ruta);
  expect(r.status, ruta).toBe(200);
  return r.json() as Promise<any>;
}
const unEstudio = async (como: Cliente, pid: string, id: string) => (await get(como, `/api/pacientes/${pid}`)).estudios.find((e: any) => e.id === id);

// PUBLISH no distingue bases: esta comunidad solo se usa en este archivo, para no oír a otra prueba.
/** Abre el tablero en vivo, hace algo y devuelve todo lo recibido hasta el aviso de un estudio. */
async function enVivo(como: Cliente, comunidad: string, accion: () => Promise<unknown>) {
  const ctrl = new AbortController();
  const r = await como.request(`/api/jornada/${comunidad}/en-vivo`, { signal: ctrl.signal });
  expect(r.status).toBe(200);
  const lector = r.body!.getReader(), texto = new TextDecoder();
  let recibido = texto.decode((await lector.read()).value);
  await accion();
  while (!/event: estudio\ndata: .*\n\n/.test(recibido)) recibido += texto.decode((await lector.read()).value);
  ctrl.abort();
  return { recibido, datos: [...recibido.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1])) };
}

// --- Lo que nunca le llega a enfermería ---------------------------------------
const PROHIBIDAS = new Set(['resultado', 'clasificacion', 'conducta', 'interpretadoPor', 'interpretadoEn', 'cedula', 'declarado', 'anormales', 'fechaLimite', 'vencido', 'diasRestantes']);
const SEMBRADO = /anormal|HSIL|BI-RADS|referencia|nota-sembrada|Sembrada|7654321/;
function clavesClinicas(x: unknown, ruta = ''): string[] {
  if (Array.isArray(x)) return x.flatMap((v, i) => clavesClinicas(v, `${ruta}[${i}]`));
  if (!x || typeof x !== 'object') return [];
  return Object.entries(x).flatMap(([k, v]) => [
    // La nota de una jornada programada y el motivo de una visita no son clínicos.
    ...(PROHIBIDAS.has(k) || (k === 'nota' && !('equipo' in x)) || (k === 'motivo' && !('registradaPor' in x)) ? [`${ruta}.${k}`] : []),
    ...clavesClinicas(v, `${ruta}.${k}`),
  ]);
}
const sinDatosClinicos = (datos: unknown, donde: string) => {
  expect(clavesClinicas(datos), donde).toEqual([]);
  expect(JSON.stringify(datos), donde).not.toMatch(SEMBRADO);
};

const AFIRMA = { resultado: 'anormal', clasificacion: 'Bethesda: HSIL', conducta: 'referencia', etapa: 'avisado', nota: 'nota-sembrada del teléfono' };

/** Una paciente con papanicolaou interpretado, mastografía BI-RADS 4 y papanicolaou con `declarado`. */
async function sembrar() {
  const ana = paciente(), visita = { id: randomUUID(), pacienteId: ana.id, fecha: '2026-11-21', comunidad: 'Zozocolco', motivo: 'jornada de tamizaje', registradaPor: 'enf-1' };
  const pap = estudio(ana.id), declarado = estudio(ana.id, { ...AFIRMA, registradoPor: 'Dr. Firmante' });
  const masto = estudio(ana.id, { tipo: 'mastografia', resultado: 'anormal', clasificacion: 'BI-RADS 4', conducta: 'referencia', nota: 'nota-sembrada de la masto' });
  await sync(medico, alta(ana), { llave: randomUUID(), tipo: 'visita', visita }, est(pap), est(masto));
  await sync(enfermera, est(declarado));
  expect((await patologa.request(`/api/estudios/${pap.id}/interpretacion`, json({ pacienteId: pap.pacienteId, resultado: 'anormal', clasificacion: 'HSIL', nota: 'nota-sembrada de patología' }))).status).toBe(200);
  expect((await coord.request('/api/jornadas', json({ comunidad: 'Zozocolco', estado: 'Jalisco', fecha: hoy, nota: 'Salida 6:00' }))).status).toBe(201);
  return { ana, pap, masto, declarado };
}

// Entre pruebas se conservan las cuentas y sesiones: entrar de nuevo cuesta un scrypt cada vez.
beforeAll(async () => { await valkey.flushdb(); });
beforeEach(async () => {
  const llaves = (await valkey.keys('*')).filter((k) => !/^(usuario|sesion):/.test(k));
  // En transacción: con valkey-search 1.0.3 un DEL suelto de una llave indexada no contesta nunca.
  if (llaves.length) await valkey.multi().del(...llaves).exec();
});
afterAll(async () => { await valkey.flushdb(); await cerrar(); });

describe('enfermería', () => {
  it('ninguna ruta que puede abrir le manda datos clínicos', async () => {
    const { ana, pap, masto } = await sembrar();
    const distinta = paciente({ nombre: 'Berta', apellidoPaterno: 'Zúñiga', apellidoMaterno: 'Olmos', comunidad: 'Naupan' });
    await sync(coord, alta(distinta));
    expect((await coord.request('/api/duplicados/resolver', json({ a: ana.id, b: distinta.id, decision: 'separar' }))).status).toBe(200);
    // Una por ruta que enfermería puede abrir: la petición y qué tiene que traer para que la prueba valga.
    const abiertas: Record<string, { ruta: string; init?: RequestInit; trae: (d: any) => unknown }> = {
      'GET /api/organizacion': { ruta: '/api/organizacion', trae: (d) => d.nombre },
      'GET /api/salud': { ruta: '/api/salud', trae: (d) => d.ok },
      'POST /api/sesion': { ruta: '/api/sesion', init: json({ usuario: 'enfermeria-prueba', contrasena: 'contrasena-de-prueba' }), trae: (d) => d.cuenta.rol === 'enfermeria' },
      'GET /api/sesion': { ruta: '/api/sesion', trae: (d) => d.rol === 'enfermeria' },
      'POST /api/sync': { ruta: '/api/sync', init: json({ dispositivo: 'tel-1', eventos: [est(estudio(ana.id, AFIRMA)), alta(paciente())] }), trae: (d) => d.aplicados === 2 && d.posiblesDuplicados.length },
      'GET /api/pacientes': { ruta: '/api/pacientes?comunidad=Zozocolco', trae: (d) => d.some((p: any) => p.estudios.length === 4 && p.visitas.length === 1) },
      'GET /api/pacientes/:id': { ruta: `/api/pacientes/${ana.id}`, trae: (d) => d.estudios.length === 4 && d.visitas[0].motivo },
      'GET /api/decisiones': { ruta: '/api/decisiones', trae: (d) => d.epoca && d.decisiones.length === 1 },
      'GET /api/seguimiento': { ruta: '/api/seguimiento', trae: (d) => d.length === 2 },
      'GET /api/jornada/:comunidad': { ruta: '/api/jornada/Zozocolco', trae: (d) => d.estudios === 4 },
      'GET /api/jornada/:comunidad/en-vivo': { ruta: '', trae: (d) => d.length === 2 },
      'GET /api/buscar': { ruta: '/api/buscar?nombre=Ana&apellidoPaterno=Robles&apellidoMaterno=Diaz', trae: (d) => d.resultados.some((r: any) => r.paciente.id === ana.id) },
      'GET /api/jornadas': { ruta: '/api/jornadas', trae: (d) => d[0].nota === 'Salida 6:00' && d[0].estudiosPendientes },
      'POST /api/estudios/:id/avisado': { ruta: `/api/estudios/${pap.id}/avisado`, init: json({ pacienteId: pap.pacienteId }), trae: (d) => d.estudio.etapa === 'avisado' },
      'DELETE /api/sesion': { ruta: '/api/sesion', init: { method: 'DELETE' }, trae: (d) => d.ok },
    };
    const rutas = [...new Set(raiz.routes.filter((r) => r.method !== 'ALL' && r.path.startsWith('/api/')).map((r) => `${r.method} ${r.path}`))];
    expect(rutas).toEqual(expect.arrayContaining(Object.keys(abiertas)));
    for (const firma of rutas.filter((r) => !abiertas[r])) {
      const [method, ruta] = firma.split(' ');
      expect((await enfermera.request(ruta.replace(/:[^/]+/g, 'x'), { method })).status, `${firma}: si enfermería puede abrirla, agrégala a esta prueba`).toBe(403);
    }
    for (const [firma, { ruta, init, trae }] of Object.entries(abiertas)) {
      let datos: unknown;
      if (firma.endsWith('/en-vivo')) {
        ({ datos } = await enVivo(enfermera, 'Zozocolco', () => sync(coord, est(estudio(ana.id, { tipo: 'ultrasonido', resultado: 'anormal' })))));
      } else {
        const r = await enfermera.request(ruta, init);
        expect(r.status, firma).toBe(200);
        datos = await r.json();
      }
      expect(trae(datos), `${firma} no trajo los datos sembrados`).toBeTruthy();
      sinDatosClinicos(datos, firma);
    }
    // Los mismos datos, con otra cuenta, sí traen lo sembrado: la prueba busca algo que existe.
    expect(clavesClinicas(await get(coord, `/api/pacientes/${ana.id}`)).length).toBeGreaterThan(5);
    expect(await unEstudio(medico, ana.id, masto.id)).toMatchObject({ resultado: 'anormal', clasificacion: 'BI-RADS 4', nota: 'nota-sembrada de la masto' });
  });

  it('en seguimiento ve todo lo que falta avisar, normal o anormal, y sale al avisarlo', async () => {
    const p = paciente(), otra = paciente({ nombre: 'Rosario', apellidoPaterno: 'Luna', comunidad: 'Naupan' });
    const e = (tipo: string, resultado: string, fecha: string, pid = p.id) => estudio(pid, { tipo, resultado, fecha });
    const [a, b, c, d] = [e('mastografia', 'anormal', '2026-11-01'), e('mastografia', 'normal', '2026-11-02'), e('ultrasonido', 'anormal', '2026-11-03'), e('ultrasonido', 'normal', '2026-10-31')];
    const lejos = e('mastografia', 'normal', '2026-11-05', otra.id);
    await sync(medico, alta(p), alta(otra), ...[a, b, c, d, lejos, estudio(p.id)].map(est));
    const lista = await get(enfermera, '/api/seguimiento?comunidad=zozocolco');
    expect(lista.map((f: any) => f.estudioId)).toEqual([d.id, a.id, b.id, c.id]); // por fecha, no por resultado
    for (const f of lista) expect(Object.keys(f)).toEqual(['estudioId', 'tipo', 'fecha', 'etapa', 'paciente']);
    expect(lista[0].paciente).toEqual({ id: p.id, folio: p.folio, nombre: 'Ana', apellidoPaterno: 'Robles', apellidoMaterno: 'Díaz', comunidad: 'Zozocolco' });
    expect(await get(enfermera, '/api/seguimiento')).toHaveLength(5);

    const r = await enfermera.request(`/api/estudios/${a.id}/avisado`, json({ pacienteId: a.pacienteId }));
    expect(r.status).toBe(200);
    const { estudio: avisado } = await r.json() as any;
    expect(avisado).toMatchObject({ id: a.id, etapa: 'avisado', avisadoPor: 'Prueba enfermeria' });
    sinDatosClinicos(avisado, 'avisado');
    expect((await get(enfermera, '/api/seguimiento?comunidad=zozocolco')).map((f: any) => f.estudioId)).toEqual([d.id, b.id, c.id]);
    // Para médico y coordinación no cambia: solo anormales, con motivo y plazo.
    for (const como of [medico, coord]) {
      const suya = await get(como, '/api/seguimiento');
      expect(suya.map((f: any) => f.estudioId)).toEqual([a.id, c.id]);
      expect(suya[0]).toMatchObject({ motivo: 'resultado anormal', fechaLimite: expect.any(String), vencido: expect.any(Boolean), diasRestantes: expect.any(Number) });
    }
  });

  it('en vivo, coordinación sigue recibiendo el resultado y el conteo de anormales', async () => {
    const p = paciente();
    await sync(coord, alta(p));
    const anormal = () => sync(coord, est(estudio(p.id, { tipo: 'mastografia', resultado: 'anormal' })));
    const suyo = await enVivo(coord, 'Zozocolco', anormal);
    expect(suyo.datos).toMatchObject([{ anormales: 0 }, { resultado: 'anormal', conteo: { anormales: 1 } }]);
    const { recibido, datos } = await enVivo(enfermera, 'Zozocolco', anormal);
    expect(datos).toMatchObject([{ estudios: 1 }, { tipo: 'estudio', pacienteId: p.id, estudio: 'mastografia', conteo: { estudios: 2 } }]);
    expect(recibido).not.toMatch(/resultado|anormal/);
  });

  it('los pendientes de una jornada no dicen en qué comunidad hay anormales', async () => {
    for (const [comunidad, resultado] of [['Naupan', 'normal'], ['Xicotepec', 'anormal']]) {
      const p = paciente({ comunidad });
      await sync(medico, alta(p), est(estudio(p.id)), est(estudio(p.id, { tipo: 'mastografia', resultado })));
      await coord.request('/api/jornadas', json({ comunidad, estado: 'Puebla', fecha: hoy }));
    }
    const pendientes = async (como: Cliente) => Object.fromEntries((await get(como, '/api/jornadas')).map((j: any) => [j.comunidad, j.estudiosPendientes]));
    expect(await pendientes(enfermera)).toEqual({ Naupan: 2, Xicotepec: 2 });
    expect(await pendientes(coord)).toEqual({ Naupan: 1, Xicotepec: 2 });
  });
});

describe('las demás cuentas', () => {
  it('bajar pacientes pide una comunidad, también a coordinación', async () => {
    await sync(coord, alta(paciente()), alta(paciente({ nombre: 'Rosario', apellidoPaterno: 'Luna', comunidad: 'Naupan' })));
    for (const q of ['', '?comunidad=', '?comunidad=%20%20']) {
      for (const como of [enfermera, medico, coord]) {
        const r = await como.request(`/api/pacientes${q}`);
        expect(r.status).toBe(400);
        expect(await r.json()).toEqual({ error: 'Elige una comunidad para bajar a sus pacientes.' });
      }
    }
    expect(await get(medico, '/api/pacientes?comunidad=naupan')).toHaveLength(1);
  });

  it('patología recibe solo la identificación, la edad y los papanicolaous', async () => {
    const { ana, pap, declarado } = await sembrar();
    const edad = Number(hoy.slice(0, 4)) - 1980; // nació un 1 de enero
    const quien = { id: ana.id, folio: ana.folio, nombre: 'Ana', apellidoPaterno: 'Robles', apellidoMaterno: 'Díaz', edad, comunidad: 'Zozocolco' };
    const { estudios, ...ficha } = await get(patologa, `/api/pacientes/${ana.id}`);
    expect(ficha).toEqual(quien);
    expect(estudios.map((e: any) => e.id)).toEqual([pap.id, declarado.id]);
    expect(estudios[0]).toMatchObject({ resultado: 'anormal', clasificacion: 'HSIL', nota: 'nota-sembrada de patología' });
    expect(estudios[1]).not.toHaveProperty('declarado');
    expect((await get(patologa, '/api/patologia')).map((m: any) => m.paciente)).toEqual([quien]);
  });
});

describe('lo que afirma un teléfono', () => {
  it('papanicolaou de enfermería: espera al patólogo, y lo declarado no se pierde al interpretar, avisar ni unir', async () => {
    const p = paciente(), otra = paciente({ nombre: 'Rosario', apellidoPaterno: 'Luna' });
    const e = estudio(p.id, { ...AFIRMA, registradoPor: 'Dr. Firmante' });
    await sync(enfermera, alta(p), alta(otra), est(e));
    const { resultado, clasificacion, conducta, etapa, nota, ...muestra } = e as any;
    const declarado = { resultado, clasificacion, conducta, etapa, nota };
    for (const como of [medico, coord]) expect(await unEstudio(como, p.id, e.id)).toEqual({ ...muestra, resultado: 'pendiente', etapa: 'en-laboratorio', declarado });
    expect((await get(patologa, '/api/patologia')).map((m: any) => m.estudio.id)).toEqual([e.id]);
    expect(await get(coord, '/api/seguimiento')).toEqual([]);
    expect(await get(coord, '/api/jornada/Zozocolco')).toMatchObject({ estudios: 1, anormales: 0 });

    // Cifrada en Valkey, en claro por la API.
    const guardado = (await valkey.lrange(`paciente:${p.id}:estudios`, 0, -1)).join();
    expect(guardado).not.toContain('nota-sembrada');
    expect(JSON.parse(guardado).declarado.nota).toMatch(/^enc:v1:/);

    const [entrada] = (await get(coord, `/api/bitacora?pacienteId=${p.id}`)).filter((x: any) => x.tipo === 'estudio');
    expect(entrada).toMatchObject({ autor: 'Dr. Firmante', sincronizo: 'enfermeria-prueba', estudioId: e.id });
    expect(JSON.stringify(await valkey.xrange('eventos', '-', '+'))).not.toMatch(/anormal|HSIL|referencia|nota-sembrada|declarado/);

    expect((await patologa.request(`/api/estudios/${e.id}/interpretacion`, json({ pacienteId: e.pacienteId, resultado: 'normal', clasificacion: 'Negativa', nota: 'la del patólogo' }))).status).toBe(200);
    expect(await unEstudio(coord, p.id, e.id)).toMatchObject({ resultado: 'normal', clasificacion: 'Negativa', nota: 'la del patólogo', etapa: 'interpretado', declarado });
    expect((await enfermera.request(`/api/estudios/${e.id}/avisado`, json({ pacienteId: e.pacienteId }))).status).toBe(200);
    expect((await coord.request('/api/duplicados/resolver', json({ a: otra.id, b: p.id, decision: 'unir' }))).status).toBe(200);
    expect(await unEstudio(coord, otra.id, e.id)).toMatchObject({ etapa: 'avisado', nota: 'la del patólogo', declarado });
  });

  it('ninguna cuenta de brigada guarda «avisado» por /sync', async () => {
    const p = paciente();
    await sync(coord, alta(p));
    for (const como of [enfermera, medico, coord]) {
      for (const tipo of ['mastografia', 'ultrasonido', 'papanicolaou', 'exploracion']) for (const resultado of ['pendiente', 'normal']) {
        const e = estudio(p.id, { tipo, resultado, etapa: 'avisado' });
        await sync(como, est(e));
        const g = await unEstudio(coord, p.id, e.id);
        expect(g.etapa).not.toBe('avisado');
        expect(g.declarado.etapa).toBe('avisado');
      }
    }
  });

  it('papanicolaou de médico: el de papel con resultado se acepta; sin resultado va a la cola', async () => {
    const p = paciente();
    const papel = estudio(p.id, { resultado: 'anormal', clasificacion: 'Bethesda: LSIL', fecha: '2025-03-10' });
    const sinResultado = ['interpretado', 'avisado'].map((etapa) => estudio(p.id, { etapa }));
    await sync(medico, alta(p), est(papel), ...sinResultado.map(est));
    expect(await unEstudio(coord, p.id, papel.id)).toEqual({ ...papel, etapa: 'interpretado' });
    expect((await get(patologa, '/api/patologia')).map((m: any) => m.estudio.id).sort()).toEqual(sinResultado.map((e) => e.id).sort());
    expect((await get(coord, '/api/seguimiento')).map((f: any) => f.estudioId)).toEqual([papel.id]);
  });

  it('un papanicolaou anormal que subió enfermería no se queda callado: coordinación lo ve por confirmar hasta que patología lo lee', async () => {
    const p = paciente(), hsil = estudio(p.id, { resultado: 'anormal', clasificacion: 'Bethesda: HSIL', registradoPor: 'Dr. Firmante' }), sano = estudio(p.id, { resultado: 'normal' });
    await sync(enfermera, alta(p), est(hsil), est(sano));
    const incompletos = async (como: Cliente) => (await get(como, '/api/seguimiento/incompletos')).map((f: any) => [f.estudioId, f.motivo]);
    for (const como of [medico, coord]) expect(await incompletos(como)).toEqual([[hsil.id, 'por-confirmar']]);
    expect((await patologa.request(`/api/estudios/${hsil.id}/interpretacion`, json({ pacienteId: hsil.pacienteId, resultado: 'anormal', clasificacion: 'HSIL' }))).status).toBe(200);
    expect(await incompletos(coord)).toEqual([]);
    expect((await get(coord, '/api/seguimiento')).map((f: any) => f.estudioId)).toEqual([hsil.id]);
  });

  it('lo que un médico mandó como interpretado sin resultado no se pierde cuando patología lo interpreta', async () => {
    const p = paciente(), e = estudio(p.id, { etapa: 'interpretado', clasificacion: 'Bethesda: HSIL', conducta: 'referencia', nota: 'nota del teléfono' });
    await sync(medico, alta(p), est(e));
    expect((await patologa.request(`/api/estudios/${e.id}/interpretacion`, json({ pacienteId: e.pacienteId, resultado: 'normal', clasificacion: 'Negativa', nota: 'nota de patología' }))).status).toBe(200);
    expect(await unEstudio(coord, p.id, e.id)).toMatchObject({ resultado: 'normal', clasificacion: 'Negativa', nota: 'nota de patología', declarado: { etapa: 'interpretado', clasificacion: 'Bethesda: HSIL', conducta: 'referencia', nota: 'nota del teléfono' } });
  });

  it('una mastografía con resultado desde una cuenta de enfermería se conserva y entra a seguimiento', async () => {
    const p = paciente(), masto = estudio(p.id, { tipo: 'mastografia', resultado: 'anormal', clasificacion: 'BI-RADS 4', nota: 'nota-sembrada' });
    await sync(enfermera, alta(p), est(masto));
    for (const como of [medico, coord]) {
      expect(await unEstudio(como, p.id, masto.id)).toEqual({ ...masto, etapa: 'interpretado' });
      expect((await get(como, '/api/seguimiento')).map((f: any) => f.motivo)).toEqual(['BI-RADS 4']);
    }
  });

  it('un conflicto de estudio no le cuenta nada a enfermería, y al aceptarlo valen las reglas de quien lo subió', async () => {
    const p = paciente(), e = estudio(p.id), otro = { ...e, ...AFIRMA };
    await sync(medico, alta(p), est(e));
    const r = await enfermera.request('/api/sync', json({ protocolo: 1, dispositivo: 'tel', eventos: [est(otro)] }));
    const { resultados } = await r.json() as any;
    expect(resultados).toEqual([{ llave: expect.any(String), estado: 'conflicto', conflictoId: expect.any(String) }]);
    const id = resultados[0].conflictoId;
    for (const como of [enfermera, medico, patologa]) {
      expect((await como.request('/api/conflictos')).status).toBe(403);
      expect((await como.request(`/api/conflictos/${id}/resolver`, json(await aceptar(coord, id)))).status).toBe(403);
    }
    expect((await coord.request(`/api/conflictos/${id}/resolver`, json(await aceptar(coord, id)))).status).toBe(200);
    // El resultado de un papanicolaou lo sigue poniendo patología.
    expect(await unEstudio(coord, p.id, id)).toMatchObject({ resultado: 'pendiente', etapa: 'en-laboratorio', declarado: { resultado: AFIRMA.resultado } });
    expect(JSON.stringify(await valkey.xrange('eventos', '-', '+'))).not.toMatch(/anormal|HSIL|declarado/);
    expect(await enfermera.request(`/api/pacientes/${p.id}`).then((x) => x.text())).not.toMatch(/anormal|HSIL|fichaOriginal/);
  });

  it('reenviar el lote, también desde otra cuenta, no duplica ni cambia nada', async () => {
    const p = paciente(), lote = [alta(p), est(estudio(p.id, AFIRMA)), est(estudio(p.id, { tipo: 'mastografia', resultado: 'normal', etapa: 'avisado' }))];
    expect(await sync(enfermera, ...lote)).toMatchObject({ aplicados: 3 });
    const foto = async () => [await valkey.lrange(`paciente:${p.id}:estudios`, 0, -1), await valkey.hgetall('huellas'), await valkey.xrange('eventos', '-', '+'), await get(coord, '/api/jornada/Zozocolco')];
    const antes = await foto();
    for (const como of [enfermera, medico, coord]) {
      expect(await sync(como, ...lote)).toMatchObject({ aplicados: 0, repetidos: 3 });
      expect(await sync(como, ...lote.map((ev) => ({ ...ev, llave: randomUUID() })))).toMatchObject({ aplicados: 0, repetidos: 3 });
    }
    expect(await foto()).toEqual(antes); // ni un conflicto
  });
});

// Hallazgos de Codex (23-dic), vistos fallar antes de corregirlos.
describe('revisión independiente', () => {
  it('no se avisa de un estudio sin resultado, lo diga quien lo diga', async () => {
    for (const como of [enfermera, medico]) for (const tipo of ['mastografia', 'papanicolaou', 'ultrasonido']) {
      const p = paciente(), e = estudio(p.id, { tipo, etapa: 'interpretado' });
      await sync(como, alta(p), est(e));
      expect((await get(enfermera, '/api/seguimiento')).map((x: any) => x.estudioId)).not.toContain(e.id);
      expect((await enfermera.request(`/api/estudios/${e.id}/avisado`, json({ pacienteId: e.pacienteId }))).status).toBe(409);
    }
  });

  it('la nota de quien tomó la muestra se conserva cuando patología escribe la suya', async () => {
    const p = paciente(), e = estudio(p.id, { nota: 'sangrado al tomar la muestra' });
    await sync(enfermera, alta(p), est(e));
    expect((await patologa.request(`/api/estudios/${e.id}/interpretacion`, json({ pacienteId: e.pacienteId, resultado: 'normal', nota: 'sin hallazgos' }))).status).toBe(200);
    expect(await unEstudio(medico, p.id, e.id)).toMatchObject({ nota: 'sin hallazgos', declarado: { nota: 'sangrado al tomar la muestra' } });
  });

  it('avisar no cierra el seguimiento: la fila dice que ya se avisó y sigue hasta que la atienden', async () => {
    const p = paciente(), e = estudio(p.id, { tipo: 'mastografia', resultado: 'anormal' });
    await sync(medico, alta(p), est(e));
    const fila = async () => (await get(coord, '/api/seguimiento')).find((x: any) => x.estudioId === e.id);
    expect((await fila()).avisadoEn).toBeUndefined();
    await coord.request(`/api/estudios/${e.id}/avisado`, json({ pacienteId: e.pacienteId }));
    expect((await fila()).avisadoEn).toMatch(/^2\d{3}-/);
    expect((await atender(coord, e.id)).status).toBe(200);
    expect(await fila()).toBeUndefined();
  });

  it('interpretar como normal no dice que no hay seguimiento si el que ya tenía sigue abierto', async () => {
    const p = paciente(), e = estudio(p.id, { etapa: 'interpretado', clasificacion: 'Bethesda: HSIL' });
    await sync(medico, alta(p), est(e));
    const r = await (await patologa.request(`/api/estudios/${e.id}/interpretacion`, json({ pacienteId: e.pacienteId, resultado: 'normal' }))).json() as any;
    expect((await get(coord, '/api/seguimiento')).some((x: any) => x.estudioId === e.id)).toBe(r.seguimiento);
  });

  it('en un navegador compartido, una pestaña abierta con otra cuenta no firma por la nueva', async () => {
    const p = paciente(), e = estudio(p.id);
    await sync(enfermera, alta(p), est(e));
    const yo = (await get(patologa, '/api/sesion')).login;
    const con = (cuenta: string) => patologa.request(`/api/estudios/${e.id}/interpretacion`, { ...json({ pacienteId: e.pacienteId, resultado: 'normal' }), headers: { 'content-type': 'application/json', 'x-cuenta': cuenta } });
    expect((await con('otra-persona')).status).toBe(401);
    expect((await unEstudio(medico, p.id, e.id)).resultado).toBe('pendiente');
    expect((await con(yo)).status).toBe(200);
  });
});

// Autorización por recurso: mismas cuentas y misma base (no queda otra libre para una suite más).
await import('./alcance.casos');
