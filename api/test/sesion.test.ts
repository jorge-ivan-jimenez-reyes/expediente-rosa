// Login: cuentas individuales, token opaco en Valkey y el rol SIEMPRE de la cuenta.
// DB 11 de Valkey (las demás pruebas usan 10 y 12-15; la demo usa la 0).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';

process.env.VALKEY_URL = process.env.VALKEY_URL_TEST_SESION ?? 'redis://localhost:6379/11';
process.env.CLAVE_DATOS = randomBytes(32).toString('base64');

const { default: raiz, valkey, cerrar } = await import('../src/index');
const { crearUsuario, darDeBaja, llaveSesion, DIAS_SESION, MAX_INTENTOS } = await import('../src/sesion');

const json = (body: object) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const entrar = (usuario: string, contrasena: string) => raiz.request('/api/sesion', json({ usuario, contrasena }));
const conToken = (token: string, init: RequestInit = {}) => ({ ...init, headers: { ...(init.headers as object), authorization: `Bearer ${token}` } });

async function cuenta(rol: 'enfermeria' | 'medico' | 'coordinacion' | 'patologia', nombre = `Prueba ${rol}`) {
  const login = `${rol}-${randomUUID().slice(0, 6)}`;
  await crearUsuario(valkey, { login, rol, nombre, contrasena: 'una-contrasena-larga' });
  const r = await entrar(login, 'una-contrasena-larga');
  expect(r.status).toBe(200);
  const d = await r.json() as { token: string; cuenta: { rol: string; nombre: string } };
  return { login, token: d.token, cuenta: d.cuenta, cookie: r.headers.get('set-cookie') ?? '' };
}

beforeAll(async () => {
  expect(process.env.VALKEY_URL).toMatch(/\/11$/); // nunca borrar la DB de la demo
  await valkey.flushdb();
});
afterAll(async () => {
  await valkey.flushdb();
  await cerrar();
});

describe('sin sesión', () => {
  it('toda ruta de /api pide sesión, salvo salud y entrar', async () => {
    const publicas = new Set(['GET /api/salud', 'POST /api/sesion']);
    const rutas = raiz.routes.filter((r) => r.method !== 'ALL' && r.path.startsWith('/api/'));
    expect(rutas.length).toBeGreaterThan(20);
    for (const r of rutas) {
      const firma = `${r.method} ${r.path}`;
      if (publicas.has(firma)) continue;
      const res = await raiz.request(r.path.replace(/:[^/]+/g, 'x'), { method: r.method });
      expect(res.status, firma).toBe(401);
    }
  });

  it('salud y el panel estático siguen abiertos', async () => {
    expect((await raiz.request('/api/salud')).status).toBe(200);
    expect((await raiz.request('/panel')).status).toBe(302);
  });
});

describe('entrar', () => {
  it('contraseña mala da 401 con un mensaje sin jerga', async () => {
    const { login } = await cuenta('enfermeria');
    const r = await entrar(login, 'otra');
    expect(r.status).toBe(401);
    expect((await r.json() as { error: string }).error).toBe('El usuario o la contraseña no coinciden.');
  });

  it('con contraseña buena funcionan el token y la cookie HttpOnly', async () => {
    const { token, cookie, cuenta: c } = await cuenta('coordinacion', 'Ana López');
    expect(c).toMatchObject({ rol: 'coordinacion', nombre: 'Ana López' });
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect((await raiz.request('/api/resumen', conToken(token))).status).toBe(200);
    const valor = cookie.split(';')[0];
    expect((await raiz.request('/api/resumen', { headers: { cookie: valor } })).status).toBe(200);
    expect(await (await raiz.request('/api/sesion', conToken(token))).json()).toMatchObject({ rol: 'coordinacion', nombre: 'Ana López' });
  });

  it(`después de ${MAX_INTENTOS} intentos fallidos responde 429`, async () => {
    const { login } = await cuenta('medico');
    for (let i = 0; i < MAX_INTENTOS; i++) expect((await entrar(login, 'mal')).status).toBe(401);
    expect((await entrar(login, 'una-contrasena-larga')).status).toBe(429);
  });

  it(`la sesión dura ${DIAS_SESION} días y se renueva con cada uso`, async () => {
    const { token } = await cuenta('enfermeria');
    await valkey.expire(llaveSesion(token), 60);
    await raiz.request('/api/jornadas', conToken(token));
    const ttl = await valkey.ttl(llaveSesion(token));
    expect(ttl).toBeGreaterThan(DIAS_SESION * 86400 - 60);
  });

  it('salir o dar de baja la cuenta invalida el token', async () => {
    const a = await cuenta('enfermeria');
    expect((await raiz.request('/api/sesion', conToken(a.token, { method: 'DELETE' }))).status).toBe(200);
    expect((await raiz.request('/api/jornadas', conToken(a.token))).status).toBe(401);
    const b = await cuenta('enfermeria');
    await darDeBaja(valkey, b.login);
    expect((await raiz.request('/api/jornadas', conToken(b.token))).status).toBe(401);
  });
});

describe('permisos por rol', () => {
  it('enfermería no ve patología ni interpreta', async () => {
    const { token } = await cuenta('enfermeria');
    expect((await raiz.request('/api/patologia', conToken(token))).status).toBe(403);
    expect((await raiz.request(`/api/estudios/${randomUUID()}/interpretacion`, conToken(token, json({ resultado: 'normal' })))).status).toBe(403);
    expect((await raiz.request('/api/bitacora', conToken(token))).status).toBe(403);
  });

  it('un rol en el body no sube de rol', async () => {
    const { token } = await cuenta('enfermeria');
    const r = await raiz.request('/api/jornadas', conToken(token, json({ rol: 'coordinacion', comunidad: 'Tuxpan', estado: 'Jalisco', fecha: '2026-12-20', autor: 'x' })));
    expect(r.status).toBe(403);
  });

  it('la bitácora firma con la cuenta, no con el autor que manda el cliente', async () => {
    const coord = await cuenta('coordinacion', 'Ana López');
    const r = await raiz.request('/api/jornadas', conToken(coord.token, json({ comunidad: 'Tuxpan', estado: 'Jalisco', fecha: '2026-12-20', autor: 'alguien más' })));
    expect(r.status).toBe(201);
    const { id, autor } = await r.json() as { id: string; autor: string };
    expect(autor).toBe('Ana López');
    const bit = await (await raiz.request('/api/bitacora', conToken(coord.token))).json() as { tipo: string; autor: string; jornadaId?: string }[];
    expect(bit.find((x) => x.jornadaId === id)).toMatchObject({ tipo: 'jornada-programada', autor: 'Ana López' });
  });

  it('sync anota quién sincronizó, tomado de la cuenta', async () => {
    const enf = await cuenta('enfermeria', 'Rosa Pérez');
    const p = { id: randomUUID(), folio: 'S-1', nombre: 'Eva', apellidoPaterno: 'Ruiz', comunidad: 'Tuxpan', consentimiento: '2026-12-01', creadaPor: 'Rosa', creada: '2026-12-01' };
    const r = await raiz.request('/api/sync', conToken(enf.token, json({ dispositivo: 'ios-1', eventos: [{ llave: randomUUID(), tipo: 'alta', paciente: p }] })));
    expect(r.status).toBe(200);
    const coord = await cuenta('coordinacion');
    const bit = await (await raiz.request(`/api/bitacora?pacienteId=${p.id}`, conToken(coord.token))).json() as Record<string, unknown>[];
    expect(bit[0]).toMatchObject({ tipo: 'alta', sincronizo: enf.login });
  });
});
