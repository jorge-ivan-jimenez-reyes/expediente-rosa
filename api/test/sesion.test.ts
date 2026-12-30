// Login: cuentas individuales, token opaco en Valkey y el rol SIEMPRE de la cuenta.
// DB 11 de Valkey (las demás pruebas usan 10 y 12-15; la demo usa la 0).
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { randomBytes, randomUUID, scrypt, scryptSync } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// El scrypt de verdad, pero contado: las pruebas de abajo miran cuántas veces corre y con qué costo.
vi.mock('node:crypto', async (original) => {
  const real = await original<typeof import('node:crypto')>();
  return { ...real, scrypt: vi.fn(real.scrypt), scryptSync: vi.fn(real.scryptSync) };
});

vi.setConfig({ testTimeout: 30_000 }); // scrypt es lento a propósito y el CI tiene pocos núcleos
process.env.VALKEY_URL = process.env.VALKEY_URL_TEST_SESION ?? new URL('/11', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
process.env.CLAVE_DATOS = randomBytes(32).toString('base64');

const { default: raiz, valkey, cerrar, identidad } = await import('../src/index');
const { crearUsuario, darDeBaja, cerrarSesiones, llaveSesion, DIAS_SESION, MAX_INTENTOS, MAX_CUENTA, MAX_GLOBAL } = await import('../src/sesion');
const { CLAVE, clienteDe, conToken, json } = await import('./ayuda-sesion');
const { entrar, entrarDesde, limpiarLimites, cuenta } = clienteDe(raiz, valkey);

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
    const publicas = new Set(['GET /api/salud', 'GET /api/organizacion', 'POST /api/sesion']);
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

  it('dos personas con el mismo nombre se distinguen en la bitácora por su cuenta', async () => {
    const [una, otra] = [await cuenta('coordinacion', 'Ana López'), await cuenta('coordinacion', 'Ana López')];
    for (const [i, { token }] of [una, otra].entries()) await raiz.request('/api/jornadas', conToken(token, json({ comunidad: i ? 'Tuxpan Dos' : 'Tuxpan Uno', estado: 'Jalisco', fecha: '2026-12-20' }))); // dos jornadas distintas: la misma repetida ya no se programa dos veces
    const bit = await (await raiz.request('/api/bitacora?limite=2', conToken(una.token))).json();
    expect(bit).toMatchObject([{ autor: 'Ana López', login: otra.login }, { autor: 'Ana López', login: una.login }]);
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

describe('cuerpos', () => {
  const KB = 1024;
  /** Manda el cuerpo en trozos, sin Content-Length, y cuenta cuántos alcanzó a leer la API. */
  async function mandarEnTrozos(ruta: string, megas: number, token = 'nadie') {
    let leidos = 0;
    const body = new ReadableStream({
      pull(ctl) { if (leidos++ < megas) ctl.enqueue(new Uint8Array(KB * KB).fill(97)); else ctl.close(); },
    }, { highWaterMark: 0 });
    const r = await raiz.request(ruta, conToken(token, { method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half' } as RequestInit));
    return { r, leidos };
  }

  it('entrar no lee más de 16 KB, venga o no el tamaño', async () => {
    const { r, leidos } = await mandarEnTrozos('/api/sesion', 50);
    expect(r.status).toBe(413);
    expect((await r.json() as { error: string }).error).toBe('Lo que mandaste es demasiado grande.');
    expect(leidos).toBeLessThanOrEqual(2);
    const p = json({ usuario: 'x', contrasena: 'a'.repeat(17 * KB) });
    const conTamano = await raiz.request('/api/sesion', { ...p, headers: { ...p.headers, 'content-length': String(p.body.length) } });
    expect(conTamano.status).toBe(413);
  });

  it('sin sesión no se lee nada del cuerpo', async () => {
    const { r, leidos } = await mandarEnTrozos('/api/sync', 50);
    expect(r.status).toBe(401);
    expect(leidos).toBe(0);
  });

  it('con sesión, sync acepta 500 estudios con la nota más larga y rechaza más de 2 MB', async () => {
    const { token } = await cuenta('enfermeria');
    const eventos = Array.from({ length: 500 }, () => ({
      llave: randomUUID(), tipo: 'estudio',
      estudio: { id: randomUUID(), pacienteId: randomUUID(), visitaId: randomUUID(), tipo: 'mastografia', fecha: '2026-12-01', resultado: 'normal', nota: '\u2014'.repeat(500), clasificacion: 'á'.repeat(100), registradoPor: 'Rosa Pérez' },
    }));
    expect((await raiz.request('/api/sync', conToken(token, json({ dispositivo: 'ios-1', eventos })))).status).toBe(200);
    const { r, leidos } = await mandarEnTrozos('/api/sync', 50, token);
    expect(r.status).toBe(413);
    expect(leidos).toBeLessThanOrEqual(4);
  });

  it('una firma del tamaño máximo cabe en /sync; un lote que no cabe da 413 y partido entra', async () => {
    const { token } = await cuenta('enfermeria');
    const p = randomUUID();
    const alta = { llave: randomUUID(), tipo: 'alta', paciente: { id: p, folio: 'F-1', nombre: 'Firma', apellidoPaterno: 'Ficticia', comunidad: 'Tuxpan', consentimiento: '2026-12-01', creadaPor: 'e', creada: '2026-12-01' } };
    // Lo más largo que escribe JSON.stringify para un número entre 0 y 1.
    const punto = [1.2345678901234567e-7, 1.2345678901234567e-7];
    const firmado = () => ({ llave: randomUUID(), tipo: 'consentimiento', consentimiento: {
      id: randomUUID(), pacienteId: p, version: 'demo-1', huellaTexto: 'a'.repeat(64), aceptado: '2026-12-01', registradoPor: 'e',
      firma: { metodo: 'dedo', trazos: [...Array.from({ length: 199 }, () => Array(25).fill(punto)), [...Array(24).fill(punto), [0.5, 0.5]]] } } });
    const mandar = (eventos: object[]) => raiz.request('/api/sync', conToken(token, json({ protocolo: 1, dispositivo: 'ios-1', eventos })));
    expect(JSON.stringify(firmado()).length).toBeLessThan(250_000);
    const ocho = Array.from({ length: 8 }, firmado);
    const r = await mandar([alta, ...ocho]);
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).resultados.map((x: any) => x.estado)).toEqual(Array(9).fill('aplicado'));
    expect((await mandar(Array.from({ length: 9 }, firmado))).status).toBe(413);
  });

  it('las demás rutas no aceptan más de 16 KB', async () => {
    const { token } = await cuenta('coordinacion');
    expect((await mandarEnTrozos('/api/asistente', 5, token)).r.status).toBe(413);
  });

  it('entrar exige JSON: un formulario de otro sitio no puede iniciar una sesión ajena', async () => {
    const { login } = await cuenta('coordinacion');
    const manda = (tipo?: string) => raiz.request('/api/sesion', { ...json({ usuario: login, contrasena: CLAVE }), headers: tipo ? { 'content-type': tipo } : {} });
    for (const tipo of ['text/plain', 'application/x-www-form-urlencoded', 'text/plain; x=application/json', undefined]) {
      const r = await manda(tipo);
      expect(r.status, tipo).toBe(415);
      expect(r.headers.get('set-cookie')).toBeNull();
    }
    expect((await manda('Application/JSON; charset=utf-8')).status).toBe(200);
  });
});

describe('revocar sesiones', () => {
  const estado = async (token: string) => (await raiz.request('/api/sesion', conToken(token))).status;
  const alta = (login: string, contrasena = CLAVE) => crearUsuario(valkey, { login, rol: 'enfermeria', nombre: 'Otra', contrasena });

  /** Detiene el próximo scrypt hasta que se llame `seguir`: una entrada que va a la mitad. */
  function pausarScrypt() {
    let seguir!: () => void;
    let llego!: () => void;
    const empezo = new Promise<void>((r) => { llego = r; });
    const real = vi.mocked(scrypt).getMockImplementation()! as (...a: unknown[]) => void;
    vi.mocked(scrypt).mockImplementationOnce(((...a: unknown[]) => { seguir = () => real(...a); llego(); }) as never);
    return { empezo, seguir: () => seguir() };
  }

  it('cambiar la contraseña deja sin valor los tokens anteriores', async () => {
    const { login, token } = await cuenta('enfermeria');
    await alta(login, 'otra-contrasena-larga');
    expect(await estado(token)).toBe(401);
  });

  it('una baja y una nueva alta con el mismo login no reviven el token anterior', async () => {
    const { login, token } = await cuenta('enfermeria');
    await darDeBaja(valkey, login);
    await alta(login); // misma contraseña a propósito
    expect(await estado(token)).toBe(401);
  });

  it('la nueva alta no hereda la cédula de la cuenta anterior', async () => {
    const login = `patologia-${randomUUID().slice(0, 6)}`;
    await crearUsuario(valkey, { login, rol: 'patologia', nombre: 'Una', cedula: '1234567', contrasena: CLAVE });
    await alta(login);
    expect((await (await entrar(login, CLAVE)).json() as { cuenta: object }).cuenta).not.toHaveProperty('cedula');
  });

  it.each([
    ['cambio de contraseña', (l: string) => alta(l, 'otra-contrasena-larga')],
    ['baja', (l: string) => darDeBaja(valkey, l)],
    ['baja y nueva alta con la misma contraseña', async (l: string) => { await darDeBaja(valkey, l); await alta(l); }],
    ['cierre de todas las sesiones', async (l: string) => { await cerrarSesiones(valkey, l); }],
  ])('un login que va a la mitad no sobrevive: %s', async (_n, revocar) => {
    const { login } = await cuenta('enfermeria');
    const pausa = pausarScrypt();
    const enCurso = entrar(login, CLAVE);
    await pausa.empezo;
    await revocar(login);
    pausa.seguir();
    expect((await enCurso).status).toBe(401);
  });

  it('una sesión guardada sin generación deja de valer, aunque la cuenta tampoco la tenga', async () => {
    const { login } = await cuenta('enfermeria');
    const vieja = randomBytes(32).toString('base64url');
    await valkey.set(llaveSesion(vieja), login, 'EX', 600);
    expect(await estado(vieja)).toBe(401);
    await valkey.hdel(`usuario:${login}`, 'generacion');
    await valkey.set(llaveSesion(vieja), login, 'EX', 600);
    expect(await estado(vieja)).toBe(401);
  });

  it('cerrarSesiones saca todos los teléfonos y la contraseña sigue sirviendo', async () => {
    const { login, token } = await cuenta('enfermeria');
    const { token: otro } = await (await entrar(login, CLAVE)).json() as { token: string };
    expect(await cerrarSesiones(valkey, login)).toBe(true);
    expect([await estado(token), await estado(otro)]).toEqual([401, 401]);
    expect((await entrar(login, CLAVE)).status).toBe(200);
  });

  it('cerrarSesiones de una cuenta que no existe avisa y no deja rastro', async () => {
    expect(await cerrarSesiones(valkey, 'nadie')).toBe(false);
    expect(await valkey.exists('usuario:nadie')).toBe(0);
  });

  it('el comando cerrar-sesiones del script hace lo mismo', async () => {
    const { login, token } = await cuenta('enfermeria');
    const correr = (l: string) => promisify(execFile)('node_modules/.bin/tsx', ['scripts/usuario.ts', 'cerrar-sesiones', l], { env: process.env });
    expect((await correr(login)).stdout).toContain(login);
    expect(await estado(token)).toBe(401);
    await expect(correr('nadie')).rejects.toMatchObject({ code: 1 });
  });

  it('el tablero en vivo manda todos los mensajes de una ráfaga, en orden', async () => {
    const { token } = await cuenta('coordinacion');
    const ctrl = new AbortController();
    const r = await raiz.request('/api/jornada/Rafaga/en-vivo', conToken(token, { signal: ctrl.signal }));
    const lector = r.body!.getReader();
    await lector.read(); // la foto inicial
    await Promise.all([1, 2, 3].map((n) => valkey.publish('canal:jornada:rafaga', JSON.stringify({ tipo: 'alta', n }))));
    let texto = '';
    while ((texto.match(/event: alta/g) ?? []).length < 3) texto += new TextDecoder().decode((await lector.read()).value);
    ctrl.abort();
    expect([...texto.matchAll(/"n":(\d)/g)].map((m) => m[1])).toEqual(['1', '2', '3']);
  });

  // PUBLISH no distingue bases: esta comunidad solo se usa aquí.
  it('el tablero en vivo no renueva la sesión, y se corta si el rol nuevo no lo puede ver', async () => {
    const { login, token } = await cuenta('medico');
    const ctrl = new AbortController();
    const r = await raiz.request('/api/jornada/Rol-Nuevo/en-vivo', conToken(token, { signal: ctrl.signal }));
    const lector = r.body!.getReader();
    await lector.read();
    await valkey.expire(llaveSesion(token), 600);
    await valkey.publish('canal:jornada:rol-nuevo', JSON.stringify({ tipo: 'alta' }));
    expect(new TextDecoder().decode((await lector.read()).value)).toContain('event: alta');
    expect(await valkey.ttl(llaveSesion(token))).toBeLessThanOrEqual(600);
    await valkey.hset(`usuario:${login}`, 'rol', 'patologia');
    await valkey.publish('canal:jornada:rol-nuevo', JSON.stringify({ tipo: 'alta' }));
    const siguiente = await lector.read();
    ctrl.abort();
    expect(siguiente.done).toBe(true);
  });

  it('abrir el panel renueva la cookie; con el token de la app no manda ninguna', async () => {
    const { token } = await cuenta('coordinacion');
    const r = await raiz.request('/api/sesion', { headers: { cookie: `sesion=${token}` } });
    expect(r.headers.get('set-cookie')).toMatch(new RegExp(`^sesion=${token}; Max-Age=${DIAS_SESION * 86400}; Path=/api; HttpOnly; SameSite=Strict`));
    expect((await raiz.request('/api/sesion', conToken(token))).headers.get('set-cookie')).toBeNull();
  });

  it('no se crea una cuenta con un usuario que después no podría entrar', async () => {
    for (const login of ['x'.repeat(81), '   ', '']) await expect(crearUsuario(valkey, { login, rol: 'medico', nombre: 'X', contrasena: 'una-contrasena-larga' }), login).rejects.toThrow(/usuario/);
  });

  it('el tablero en vivo se corta al revocar, sin mandar lo que llegue después', async () => {
    const { login, token } = await cuenta('coordinacion');
    const ctrl = new AbortController();
    const r = await raiz.request('/api/jornada/Renueva/en-vivo', conToken(token, { signal: ctrl.signal }));
    const lector = r.body!.getReader();
    expect(new TextDecoder().decode((await lector.read()).value)).toContain('event: estado');
    await cerrarSesiones(valkey, login);
    await valkey.publish('canal:jornada:renueva', JSON.stringify({ tipo: 'alta' }));
    const siguiente = await lector.read();
    ctrl.abort();
    expect(siguiente.done).toBe(true);
  });
});

describe('cuenta suspendida (un respaldo restaurado)', () => {
  const comando = (...args: string[]) => promisify(execFile)('node_modules/.bin/tsx', ['scripts/usuario.ts', ...args], { env: process.env });
  const suspender = (login: string) => valkey.hset(`usuario:${login}`, 'suspendida', '2026-12-23T10:00:00Z');
  beforeEach(async () => { await valkey.flushdb(); });

  it('no entra ni usa un token, aunque la contraseña y la generación sean las buenas', async () => {
    const { login, token } = await cuenta('medico');
    await suspender(login);
    expect((await raiz.request('/api/sesion', conToken(token))).status).toBe(401);
    expect((await entrar(login, CLAVE)).status).toBe(401);
    expect(await valkey.keys('sesion:*')).toEqual([]);
  });

  it('se reactiva una por una; ni el token ni la contraseña del respaldo reviven', async () => {
    const { login, token } = await cuenta('medico'), otra = await cuenta('enfermeria');
    await suspender(login); await suspender(otra.login);
    const nueva = (await comando('reactivar', login)).stdout.match(/\(medico\).*vez: (\S+)/)![1];
    expect((await raiz.request('/api/sesion', conToken(token))).status).toBe(401);
    expect((await entrar(login, CLAVE)).status).toBe(401);
    expect((await entrar(login, nueva)).status).toBe(200);
    expect((await entrar(otra.login, CLAVE)).status).toBe(401);
    await expect(comando('reactivar', login)).rejects.toMatchObject({ code: 1 }); // ya estaba activa
  });

  it('todas a la vez, solo con el código de la lista que se acaba de ver', async () => {
    const a = await cuenta('medico'), b = await cuenta('enfermeria'), activa = await cuenta('coordinacion');
    await suspender(a.login); await suspender(b.login);
    await expect(comando('reactivar', '--todas')).rejects.toMatchObject({ code: 1 });
    const { stdout } = await comando('lista');
    for (const x of [a, b]) expect(stdout).toMatch(new RegExp(`${x.login}.*SUSPENDIDA`));
    expect(stdout).toMatch(new RegExp(`${activa.login}.*activa`));
    const codigo = stdout.match(/--todas (\w+)/)![1];
    await darDeBaja(valkey, b.login); // la lista ya no es la que se vio
    await expect(comando('reactivar', '--todas', codigo)).rejects.toMatchObject({ code: 1 });
    expect((await entrar(a.login, CLAVE)).status).toBe(401);
    const { stdout: hechas } = await comando('reactivar', '--todas', (await comando('lista')).stdout.match(/--todas (\w+)/)![1]);
    expect((await entrar(a.login, CLAVE)).status).toBe(401);
    expect((await entrar(a.login, hechas.match(/vez: (\S+)/)![1])).status).toBe(200);
    expect((await entrar(b.login, CLAVE)).status).toBe(401);
  });

  it('un alta nueva también la reactiva, con otra contraseña', async () => {
    const { login } = await cuenta('medico');
    await suspender(login);
    await crearUsuario(valkey, { login, rol: 'medico', nombre: 'Prueba', contrasena: 'otra-contrasena-larga' });
    expect((await entrar(login, CLAVE)).status).toBe(401);
    expect((await entrar(login, 'otra-contrasena-larga')).status).toBe(200);
  });
});

describe('otro proveedor de identidad', () => {
  const propio = identidad.loginDe;
  afterEach(() => { identidad.loginDe = propio; });

  it('solo dice quién es: rol, permisos y bitácora salen de la cuenta local', async () => {
    const jefa = await cuenta('coordinacion', 'Jefa Local'), enfermera = await cuenta('enfermeria');
    identidad.loginDe = async (token) => ({ 'oidc-jefa': jefa.login, 'oidc-enfermera': enfermera.login, 'oidc-extrana': 'sin-cuenta-aqui' })[token] ?? null;
    const pedir = (token: string, ruta: string, init?: RequestInit) => raiz.request(ruta, conToken(token, init));

    expect(await (await pedir('oidc-jefa', '/api/sesion')).json()).toEqual({ login: jefa.login, rol: 'coordinacion', nombre: 'Jefa Local' });
    expect((await pedir('oidc-jefa', '/api/bitacora')).status).toBe(200);
    expect((await pedir('oidc-enfermera', '/api/bitacora')).status).toBe(403);
    expect((await pedir('oidc-extrana', '/api/sesion')).status).toBe(401); // sin cuenta local no entra
    expect((await pedir(jefa.token, '/api/sesion')).status).toBe(401); // el token propio ya no es de nadie

    expect((await pedir('oidc-jefa', '/api/jornadas', json({ comunidad: 'Tuxpan', estado: 'Puebla', fecha: '2027-01-10', autor: 'Otra persona' }))).status).toBe(201);
    const [fila] = await (await pedir('oidc-jefa', '/api/bitacora?limite=1')).json() as { tipo: string; autor: string; login: string }[];
    expect(fila).toMatchObject({ tipo: 'jornada-programada', autor: 'Jefa Local', login: jefa.login });

    await valkey.hset(`usuario:${jefa.login}`, 'rol', 'enfermeria'); // cambia aquí, no en el proveedor
    expect((await pedir('oidc-jefa', '/api/bitacora')).status).toBe(403);
    await valkey.hset(`usuario:${jefa.login}`, 'suspendida', 'x');
    expect((await pedir('oidc-jefa', '/api/sesion')).status).toBe(401);
  });
});

describe('dispositivo conocido', () => {
  beforeEach(limpiarLimites);
  afterAll(limpiarLimites);
  /** Un navegador: guarda las cookies que le dan y las manda al entrar. */
  function navegador(ip: string) {
    const cookies = new Map<string, string>();
    return {
      cookies,
      async entrar(usuario: string, contrasena: string) {
        const r = await entrarDesde(ip, usuario, contrasena, { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') });
        for (const c of r.headers.getSetCookie()) { const [par] = c.split(';'); cookies.set(par.slice(0, par.indexOf('=')), par.slice(par.indexOf('=') + 1)); }
        return r;
      },
    };
  }
  /** Un tercero agota los topes de la cuenta y el global desde muchas redes. */
  const atacar = (login: string) => valkey.mset(`limite:cuenta:${login}`, MAX_CUENTA, 'limite:global', MAX_GLOBAL);

  it('entrar bien da una cookie larga que JavaScript no lee y que solo viaja al entrar', async () => {
    const { login } = await cuenta('enfermeria');
    const cookie = (await entrar(login, CLAVE)).headers.getSetCookie().find((c) => c.startsWith('dispositivo-'));
    expect(cookie).toMatch(/^dispositivo-[0-9a-f]{16}=[\w-]{43};/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/sesion/i);
    expect(Number(cookie!.match(/Max-Age=(\d+)/i)![1])).toBeGreaterThan(90 * 86400);
    expect((await entrar(login, 'mal')).headers.getSetCookie()).toEqual([]);
  });

  it('con los topes agotados por un tercero, la titular entra desde su aparato', async () => {
    const { login } = await cuenta('coordinacion');
    const suyo = navegador('198.51.100.30');
    await suyo.entrar(login, CLAVE);
    await atacar(login);
    expect((await suyo.entrar(login, CLAVE)).status).toBe(200);
    expect((await suyo.entrar(login, CLAVE)).status).toBe(200); // la cookie sigue sirviendo
    // Un aparato nuevo sí se queda fuera mientras dura el ataque.
    expect((await navegador('198.51.100.30').entrar(login, CLAVE)).status).toBe(429);
  });

  it('el aparato conocido tiene su propio tope y no gasta los demás', async () => {
    const { login } = await cuenta('enfermeria');
    const suyo = navegador('198.51.100.31');
    await suyo.entrar(login, CLAVE);
    const cs: number[] = [];
    for (let i = 0; i <= MAX_INTENTOS; i++) cs.push((await suyo.entrar(login, 'mal')).status);
    expect(cs).toEqual([...Array(MAX_INTENTOS).fill(401), 429]);
    expect(await valkey.mget('limite:origen:198.51.100.31', `limite:cuenta:${login}`, 'limite:global')).toEqual([null, null, null]);
    expect((await navegador('198.51.100.31').entrar(login, CLAVE)).status).toBe(200);
  });

  it('la cookie de una cuenta no sirve para otra, ni una inventada', async () => {
    const [a, b] = [await cuenta('enfermeria'), await cuenta('medico')];
    const ajeno = navegador('198.51.100.32');
    await ajeno.entrar(a.login, CLAVE);
    const otro = navegador('198.51.100.33');
    await otro.entrar(b.login, CLAVE);
    const deDispositivo = (n: typeof ajeno) => [...n.cookies.keys()].find((k) => k.startsWith('dispositivo-'))!;
    ajeno.cookies.set(deDispositivo(otro), ajeno.cookies.get(deDispositivo(ajeno))!);
    await atacar(b.login);
    expect((await ajeno.entrar(b.login, CLAVE)).status).toBe(429);
    ajeno.cookies.set(deDispositivo(otro), randomBytes(32).toString('base64url'));
    expect((await ajeno.entrar(b.login, CLAVE)).status).toBe(429);
  });

  it('dos personas que comparten un navegador conservan cada una la suya', async () => {
    const [a, b] = [await cuenta('coordinacion'), await cuenta('patologia')];
    const compartido = navegador('198.51.100.34');
    await compartido.entrar(a.login, CLAVE);
    await compartido.entrar(b.login, CLAVE);
    await atacar(a.login); await atacar(b.login);
    expect((await compartido.entrar(a.login, CLAVE)).status).toBe(200);
    expect((await compartido.entrar(b.login, CLAVE)).status).toBe(200);
  });

  it.each([
    ['cambio de contraseña', async (login: string) => { await crearUsuario(valkey, { login, rol: 'enfermeria', nombre: 'X', contrasena: CLAVE }); }],
    ['baja y nueva alta', async (login: string) => { await darDeBaja(valkey, login); await crearUsuario(valkey, { login, rol: 'enfermeria', nombre: 'X', contrasena: CLAVE }); }],
    ['cierre de todas las sesiones', async (login: string) => { await cerrarSesiones(valkey, login); }],
  ])('deja de ser conocido: %s', async (_n, revocar) => {
    const { login } = await cuenta('enfermeria');
    const suyo = navegador('198.51.100.35');
    await suyo.entrar(login, CLAVE);
    await revocar(login);
    await atacar(login);
    expect((await suyo.entrar(login, CLAVE)).status).toBe(429);
  });
});

describe('contraseñas', () => {
  const COSTO = { N: 2 ** 15, r: 8, p: 3 }; // OWASP Password Storage Cheat Sheet
  const costos = () => vi.mocked(scrypt).mock.calls.map((a) => a[3] as unknown as object);
  const hashDe = (login: string) => valkey.hget(`usuario:${login}`, 'hash');

  it('hace el mismo scrypt si la cuenta existe y si no', async () => {
    const { login } = await cuenta('enfermeria');
    vi.mocked(scrypt).mockClear();
    expect((await entrarDesde('203.0.113.20', login, 'mal')).status).toBe(401);
    const existe = costos();
    vi.mocked(scrypt).mockClear();
    expect((await entrarDesde('203.0.113.20', 'no-existe', 'mal')).status).toBe(401);
    expect(costos()).toEqual(existe);
    expect(existe).toHaveLength(1);
    expect(existe[0]).toMatchObject(COSTO);
  });

  it('nunca usa el scrypt que detiene a toda la API', async () => {
    vi.mocked(scryptSync).mockClear();
    await cuenta('enfermeria');
    expect(scryptSync).not.toHaveBeenCalled();
  });

  it('el hash guarda sus parámetros', async () => {
    const { login } = await cuenta('enfermeria');
    expect(await hashDe(login)).toMatch(/^scrypt\$32768\$8\$3\$[^$]+\$[^$]+$/);
  });
});
