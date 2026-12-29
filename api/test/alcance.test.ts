// Autorización por recurso (src/alcance.ts): una cuenta con comunidades asignadas no lee ni cambia a las
// pacientes de otra. Por la API completa, con Valkey real en la DB 9 (se limpia).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { comoRol } from './ayuda';
import { ALCANCE, entraA, revisarAlcance } from '../src/alcance';
import { asignarComunidades, crearUsuario, entrar, leerCuenta, listarCuentas, type Rol } from '../src/sesion';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 }); // scrypt es lento a propósito
const URL_PRUEBA = process.env.VALKEY_URL_TEST_ALCANCE ?? new URL('/9', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
if (!/^rediss?:\/\/[^/?#]+\/9$/.test(URL_PRUEBA)) throw new Error('estas pruebas limpian la base: la URL debe terminar en /9'); // nunca borrar la DB de la demo
process.env.VALKEY_URL = URL_PRUEBA;
process.env.CLAVE_DATOS = randomBytes(32).toString('base64');

const { default: raiz, valkey, cerrar } = await import('../src/index');
type Cliente = { login: string; request: (ruta: string, init?: RequestInit) => Promise<Response> };
const CLAVE = 'contrasena-de-prueba';
/** Una cuenta nueva con su sesión. `comunidades` sin definir: sin asignación, como las de antes. */
async function cuenta(rol: Rol, comunidades?: string[]): Promise<Cliente> {
  const login = `${rol}-${randomUUID().slice(0, 8)}`;
  await crearUsuario(valkey, { login, rol, nombre: `Prueba ${rol}`, contrasena: CLAVE, ...(rol === 'patologia' ? { cedula: '0000000' } : {}) });
  if (comunidades) expect(await asignarComunidades(valkey, login, comunidades)).toBe(true);
  const r = await entrar(valkey, login, CLAVE, 'pruebas');
  if (!r.ok) throw new Error(`no se pudo entrar como ${rol}`);
  return { login, request: async (ruta, init = {}) => raiz.request(ruta, { ...init, headers: { ...(init.headers as object), authorization: `Bearer ${r.token}` } }) };
}

const json = (body: object = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const paciente = (comunidad: string, o: Record<string, unknown> = {}) => ({
  id: randomUUID(), folio: 'F-' + randomUUID().slice(0, 4), nombre: 'Elvira', apellidoPaterno: 'Montes', apellidoMaterno: 'Lara', nacimiento: '1980-01-01', comunidad,
  municipio: `${comunidad}, Jalisco`, consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-1', creada: '2026-11-21T10:00:00Z', ...o,
});
const estudio = (pacienteId: string, o: Record<string, unknown> = {}) => ({ id: randomUUID(), pacienteId, tipo: 'papanicolaou', fecha: '2026-11-21', resultado: 'pendiente', registradoPor: 'med-1', ...o });
const alta = (p: object) => ({ llave: randomUUID(), tipo: 'alta', paciente: p });
const est = (e: object) => ({ llave: randomUUID(), tipo: 'estudio', estudio: e });
const lote = (...eventos: object[]) => json({ dispositivo: 'tel-1', eventos });
const manana = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date(Date.now() + 86_400_000));

// Dos comunidades. Las cuentas con asignación son de Tuxpan; «ajena» vive en Zozocolco.
const SUYA = 'Tuxpan', OTRA = 'Zozocolco';
function expediente(comunidad: string) {
  const p = paciente(comunidad);
  return {
    p,
    anormal: estudio(p.id, { tipo: 'mastografia', resultado: 'anormal' }), // entra a seguimiento
    incompleto: estudio(p.id, { tipo: 'ultrasonido', clasificacion: 'BI-RADS 0' }), // sale en /seguimiento/incompletos
    enLaboratorio: estudio(p.id), // en la cola de patología
    interpretado: estudio(p.id), // patología lo lee: enfermería lo tiene por avisar
  };
}
const propia = expediente(SUYA), ajena = expediente(OTRA);
const coord = comoRol(raiz, valkey, 'coordinacion');
let enfermera: Cliente, medico: Cliente, patologa: Cliente;
const quien = (rol: Rol) => ({ enfermeria: enfermera, medico, patologia: patologa, coordinacion: coord } as Record<Rol, Pick<Cliente, 'request'>>)[rol];

beforeAll(async () => {
  await valkey.flushdb();
  const sinAsignar = await cuenta('patologia');
  for (const x of [propia, ajena]) {
    const r = await coord.request('/api/sync', lote(alta(x.p), est(x.anormal), est(x.incompleto), est(x.enLaboratorio), est(x.interpretado)));
    expect(r.status).toBe(200);
    expect((await r.json() as any).aplicados).toBe(5);
    expect((await sinAsignar.request(`/api/estudios/${x.interpretado.id}/interpretacion`, json({ pacienteId: x.p.id, resultado: 'normal', clasificacion: 'Negativa' }))).status).toBe(200);
    expect((await coord.request('/api/jornadas', json({ comunidad: x.p.comunidad, estado: 'Jalisco', fecha: manana }))).status).toBe(201);
  }
  enfermera = await cuenta('enfermeria', [SUYA]);
  medico = await cuenta('medico', [SUYA]);
  patologa = await cuenta('patologia', [SUYA]);
});
afterAll(async () => { await valkey.flushdb(); await cerrar(); });

// Una por cada ruta que toca pacientes. `ajena`: lo que pide una cuenta de Tuxpan sobre Zozocolco.
// - `rechaza`: la petición entera responde 403.
// - `quita`: es una lista de varias comunidades; responde 200 sin la fila ajena (y con la propia, para que valga).
type Caso = { como: Rol; ajena: () => [string, RequestInit?]; propia: () => [string, RequestInit?] } & ({ rechaza: true } | { quita: true });
const de = (x: typeof propia) => ({
  paciente: [`/api/pacientes/${x.p.id}`] as [string],
  atendido: [`/api/seguimiento/${x.anormal.id}/atendido`, json({ pacienteId: x.p.id, fechaLimite: '2026-01-01' })] as [string, RequestInit],
  interpretacion: [`/api/estudios/${x.enLaboratorio.id}/interpretacion`, json({ pacienteId: x.p.id, resultado: 'normal', clasificacion: 'Negativa' })] as [string, RequestInit],
  avisado: [`/api/estudios/${x.interpretado.id}/avisado`, json({ pacienteId: x.p.id })] as [string, RequestInit],
});
const lista = (como: Rol, ruta: string): Caso => ({ como, quita: true, ajena: () => [ruta], propia: () => [ruta] });
const CASOS: Record<string, Caso[]> = {
  'POST /api/sync': [
    { como: 'enfermeria', rechaza: true, ajena: () => ['/api/sync', lote(est(estudio(ajena.p.id)))], propia: () => ['/api/sync', lote(est(estudio(propia.p.id)))] },
    { como: 'enfermeria', rechaza: true, ajena: () => ['/api/sync', lote(alta(paciente(OTRA)))], propia: () => ['/api/sync', lote(alta(paciente('tuxpán')))] },
    // Con el protocolo nuevo, igual.
    { como: 'medico', rechaza: true, ajena: () => ['/api/sync', json({ protocolo: 1, dispositivo: 'tel-1', eventos: [est(estudio(ajena.p.id))] })], propia: () => ['/api/sync', json({ protocolo: 1, dispositivo: 'tel-1', eventos: [est(estudio(propia.p.id))] })] },
  ],
  'GET /api/pacientes': [{ como: 'enfermeria', rechaza: true, ajena: () => [`/api/pacientes?comunidad=${OTRA}`], propia: () => [`/api/pacientes?comunidad=${SUYA}`] }],
  'GET /api/pacientes/:id': [
    { como: 'enfermeria', rechaza: true, ajena: () => de(ajena).paciente, propia: () => de(propia).paciente },
    { como: 'patologia', rechaza: true, ajena: () => de(ajena).paciente, propia: () => de(propia).paciente },
  ],
  'GET /api/seguimiento': [lista('medico', '/api/seguimiento'), lista('enfermeria', '/api/seguimiento'), lista('medico', `/api/seguimiento?comunidad=${OTRA}`)],
  'GET /api/seguimiento/incompletos': [lista('medico', '/api/seguimiento/incompletos')],
  'POST /api/seguimiento/:estudioId/atendido': [{ como: 'medico', rechaza: true, ajena: () => de(ajena).atendido, propia: () => de(propia).atendido }],
  'GET /api/jornada/:comunidad': [{ como: 'enfermeria', rechaza: true, ajena: () => [`/api/jornada/${OTRA}`], propia: () => [`/api/jornada/${SUYA}`] }],
  'GET /api/jornada/:comunidad/en-vivo': [{ como: 'enfermeria', rechaza: true, ajena: () => [`/api/jornada/${OTRA}/en-vivo`], propia: () => [`/api/jornada/${SUYA}`] }],
  'GET /api/buscar': [lista('enfermeria', '/api/buscar?nombre=Elvira&apellidoPaterno=Montes&apellidoMaterno=Lara'), lista('enfermeria', `/api/buscar?nombre=Elvira&apellidoPaterno=Montes&comunidad=${OTRA}`)],
  'GET /api/patologia': [lista('patologia', '/api/patologia'), lista('patologia', `/api/patologia?comunidad=${OTRA}`)],
  'POST /api/estudios/:id/interpretacion': [{ como: 'patologia', rechaza: true, ajena: () => de(ajena).interpretacion, propia: () => de(propia).interpretacion }],
  'POST /api/estudios/:id/avisado': [{ como: 'enfermeria', rechaza: true, ajena: () => de(ajena).avisado, propia: () => de(propia).avisado }],
  'GET /api/jornadas': [lista('enfermeria', '/api/jornadas')],
};
/** Lo que identifica a cada una en una respuesta: su id o, en la lista de jornadas, su comunidad. */
const trae = (texto: string, x: typeof propia) => texto.includes(x.p.id) || texto.includes(`"comunidad":"${x.p.comunidad}"`);
const todo = async (como: Pick<Cliente, 'request'>) => {
  const p = await como.request(`/api/pacientes/${ajena.p.id}`);
  return p.status === 200 ? JSON.stringify(await p.json()) : `${p.status}`;
};

describe('toda ruta declara su alcance', () => {
  const rutas = [...new Set(raiz.routes.filter((r) => r.method !== 'ALL' && r.path.startsWith('/api/')).map((r) => `${r.method} ${r.path}`))].sort();

  it('las rutas de la API y las reglas de alcance.ts son las mismas: una ruta nueva sin regla hace fallar esto', () => {
    expect(rutas.length).toBeGreaterThan(20);
    expect(rutas).toEqual(Object.keys(ALCANCE).sort());
  });

  it('cada ruta que toca pacientes tiene aquí su caso con una cuenta de otra comunidad', () => {
    const tocan = Object.entries(ALCANCE).filter(([, r]) => r.tipo !== 'sin-pacientes' && r.tipo !== 'coordinacion').map(([firma]) => firma);
    expect(Object.keys(CASOS).sort()).toEqual(tocan.sort());
  });

  it('una ruta sin regla no le contesta a nadie, ni a coordinación', async () => {
    const app = new Hono<{ Variables: { cuenta: unknown } }>();
    app.use('*', async (c, next) => { c.set('cuenta', { login: 'c', rol: 'coordinacion', nombre: 'C' }); await next(); });
    app.use('*', revisarAlcance({ comunidadDePaciente: async () => null, pacienteDeEstudio: async () => null }));
    app.get('/api/nueva', (c) => c.json({ pacientes: ['dato'] }));
    app.get('/api/salud', (c) => c.json({ ok: true }));
    expect((await app.request('/api/nueva')).status).toBe(403);
    expect((await app.request('/api/salud')).status).toBe(200);
  });

  it('lo que cruza comunidades es solo de coordinación, también para la revisión de alcance', async () => {
    for (const [firma, regla] of Object.entries(ALCANCE)) {
      if (regla.tipo !== 'coordinacion') continue;
      const [method, ruta] = firma.split(' ');
      expect((await medico.request(ruta!.replace(/:[^/]+/g, 'x'), { method })).status, firma).toBe(403);
    }
  });
});

describe('una cuenta de otra comunidad', () => {
  for (const [firma, casos] of Object.entries(CASOS)) for (const [i, caso] of casos.entries()) {
    it(`${firma} (${caso.como}${casos.length > 1 ? `, caso ${i + 1}` : ''}): ${'rechaza' in caso ? 'rechazo' : 'sin la fila ajena'}`, async () => {
      const antes = await todo(coord);
      const r = await quien(caso.como).request(...caso.ajena());
      if ('rechaza' in caso) {
        expect(r.status).toBe(403);
        expect(await r.json()).toMatchObject({ motivo: 'otra-comunidad' });
        expect(await todo(coord), 'la ficha ajena no cambió').toBe(antes);
        // La misma petición sobre una paciente de su comunidad sí pasa la revisión.
        const suya = await quien(caso.como).request(...caso.propia());
        expect(suya.status, 'con una paciente de su comunidad').not.toBe(403);
        expect(suya.status).toBeLessThan(500);
      } else {
        expect(r.status).toBe(200);
        const texto = await r.text();
        expect(trae(texto, ajena), 'trae a la paciente ajena').toBe(false);
        // Para que la prueba valga: a coordinación la misma lista sí le trae la ajena, y a esta cuenta, la suya.
        const completa = await (await coord.request(...(firma === 'GET /api/patologia' || caso.como !== 'enfermeria' ? caso.ajena() : ['/api/pacientes/' + ajena.p.id] as [string]))).text();
        expect(trae(completa, ajena), 'coordinación sí la ve').toBe(true);
        if (!caso.ajena()[0].includes(`comunidad=${OTRA}`)) expect(trae(texto, propia), 'trae a la suya').toBe(true);
      }
    });
  }

  it('en /sync no se guarda nada del lote: lo propio que venía junto tampoco', async () => {
    const nueva = paciente(SUYA), r = await enfermera.request('/api/sync', lote(alta(nueva), est(estudio(ajena.p.id))));
    expect(r.status).toBe(403);
    expect((await r.json() as any).ajenas).toBe(1);
    expect((await coord.request(`/api/pacientes/${nueva.id}`)).status).toBe(404);
    // Sin el registro ajeno, el mismo lote entra.
    expect((await enfermera.request('/api/sync', lote(alta(nueva), est(estudio(nueva.id))))).status).toBe(200);
  });

  it('no puede llevarse a una paciente ajena a su comunidad, ni mandar una suya a otra', async () => {
    const cambio = (pacienteId: string, comunidad: string) => lote({ llave: randomUUID(), tipo: 'actualizacion', actualizacion: { pacienteId, versionBase: 1, campos: { comunidad }, autor: 'enf-1', fecha: '2026-11-22T10:00:00Z' } });
    expect((await enfermera.request('/api/sync', cambio(ajena.p.id, SUYA))).status).toBe(403);
    expect((await enfermera.request('/api/sync', cambio(propia.p.id, OTRA))).status).toBe(403);
    expect((await (await coord.request(`/api/pacientes/${ajena.p.id}`)).json() as any).comunidad).toBe(OTRA);
  });

  it('un alta con el id de una paciente ajena tampoco entra, aunque diga su comunidad', async () => {
    expect((await enfermera.request('/api/sync', lote(alta({ ...ajena.p, comunidad: SUYA })))).status).toBe(403);
  });

  it('sin decir comunidad no baja pacientes', async () => {
    expect((await enfermera.request('/api/pacientes')).status).toBe(403);
  });

  it('la comunidad se compara sin mayúsculas ni acentos', async () => {
    expect((await enfermera.request('/api/pacientes?comunidad=TUXPÁN')).status).toBe(200);
    expect(entraA({ login: 'x', rol: 'medico', nombre: 'X', comunidades: ['San Martín Peras'] }, 'san  martin peras')).toBe(true);
  });
});

describe('quién no tiene límite', () => {
  it('una cuenta sin asignación entra a todo, como antes de este cambio', async () => {
    const vieja = await cuenta('enfermeria');
    expect((await leerCuenta(valkey, vieja.login))!.comunidades).toBeUndefined();
    expect((await vieja.request(`/api/pacientes/${ajena.p.id}`)).status).toBe(200);
    expect((await vieja.request(`/api/pacientes?comunidad=${OTRA}`)).status).toBe(200);
    expect(trae(await (await vieja.request('/api/jornadas')).text(), ajena)).toBe(true);
    expect((await vieja.request('/api/sync', lote(est(estudio(ajena.p.id))))).status).toBe(200);
  });

  it('coordinación ve todo aunque tenga comunidades asignadas', async () => {
    const c = await cuenta('coordinacion', [SUYA]);
    expect((await c.request(`/api/pacientes/${ajena.p.id}`)).status).toBe(200);
    expect(trae(await (await c.request('/api/seguimiento')).text(), ajena)).toBe(true);
  });
});

describe('la asignación en la cuenta', () => {
  it('aplica en la siguiente petición, sin volver a entrar, y se puede quitar', async () => {
    const e = await cuenta('enfermeria');
    const ver = async () => (await e.request(`/api/pacientes/${ajena.p.id}`)).status;
    expect(await ver()).toBe(200);
    await asignarComunidades(valkey, e.login, [SUYA]);
    expect(await ver()).toBe(403);
    await asignarComunidades(valkey, e.login, [SUYA, OTRA]);
    expect(await ver()).toBe(200);
    await asignarComunidades(valkey, e.login, []); // ninguna
    expect(await ver()).toBe(403);
    await asignarComunidades(valkey, e.login, null); // sin asignación
    expect(await ver()).toBe(200);
  });

  it('cambiar la contraseña no la borra', async () => {
    const e = await cuenta('enfermeria', [SUYA]);
    await crearUsuario(valkey, { login: e.login, rol: 'enfermeria', nombre: 'Otra vez', contrasena: CLAVE });
    expect((await leerCuenta(valkey, e.login))!.comunidades).toEqual([SUYA]);
    expect((await listarCuentas(valkey)).find((c) => c.login === e.login)!.comunidades).toEqual([SUYA]);
  });

  it('un dato que no se puede leer deja a la cuenta sin ninguna comunidad, no con todas', async () => {
    const e = await cuenta('enfermeria', [SUYA]);
    await valkey.hset(`usuario:${e.login}`, 'comunidades', 'no-es-json');
    expect((await leerCuenta(valkey, e.login))!.comunidades).toEqual([]);
    expect((await e.request(`/api/pacientes/${propia.p.id}`)).status).toBe(403);
  });

  it('una cuenta que no existe no se puede asignar', async () => {
    expect(await asignarComunidades(valkey, 'nadie', [SUYA])).toBe(false);
    expect(await valkey.exists('usuario:nadie')).toBe(0);
  });
});
