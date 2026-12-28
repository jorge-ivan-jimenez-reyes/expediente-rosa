// Cuántas veces se puede fallar al entrar, desde dónde, y a quién se avisa. Aparte de sesion.test.ts para
// que corran a la vez: casi todo su tiempo es scrypt, uno tras otro.
// DB 3 de Valkey (se limpia).
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { createHash, randomBytes, scrypt, scryptSync } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// El scrypt de verdad, pero contado: las pruebas de abajo miran cuántas veces corre y con qué costo.
vi.mock('node:crypto', async (original) => {
  const real = await original<typeof import('node:crypto')>();
  return { ...real, scrypt: vi.fn(real.scrypt), scryptSync: vi.fn(real.scryptSync) };
});

vi.setConfig({ testTimeout: 30_000 }); // scrypt es lento a propósito y el CI tiene pocos núcleos
process.env.VALKEY_URL = process.env.VALKEY_URL_TEST_LIMITES ?? new URL('/3', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href;
process.env.CLAVE_DATOS = randomBytes(32).toString('base64');

const { default: raiz, valkey, cerrar } = await import('../src/index');
const { origenDe, MAX_INTENTOS, MAX_ORIGEN, MAX_RED, MAX_CUENTA, MAX_GLOBAL, MAX_FILA } = await import('../src/sesion');
const { CLAVE, clienteDe, conToken, json } = await import('./ayuda-sesion');
const { entrar, entrarDesde, limpiarLimites, cuenta } = clienteDe(raiz, valkey);

const cookieDe = (r: Response) => r.headers.getSetCookie().find((c) => c.startsWith('dispositivo-'))!.split(';')[0];
const codigos = async (rs: (Response | Promise<Response>)[]) => (await Promise.all(rs)).map((r) => r.status);
const cuantos = (cs: number[], codigo: number) => cs.filter((c) => c === codigo).length;

beforeAll(async () => {
  expect(process.env.VALKEY_URL).toMatch(/\/3$/); // nunca borrar la DB de la demo
  await valkey.flushdb();
});
afterAll(async () => {
  await valkey.flushdb();
  await cerrar();
});

describe('límite de intentos', () => {
  // Cada prueba mide sus propios fallos, no los de las anteriores.
  beforeEach(limpiarLimites);

  it('una cuenta atacada desde muchos orígenes también tiene tope', async () => {
    const { login } = await cuenta('enfermeria');
    await valkey.set(`limite:cuenta:${login}`, MAX_CUENTA - 5, 'EX', 60);
    const cs = await codigos(Array.from({ length: 15 }, (_, i) => entrarDesde(`203.0.113.${i}`, login, 'mal')));
    expect(cuantos(cs, 401)).toBe(5);
    expect(cuantos(cs, 429)).toBe(10);
  });

  it('hay un tope global de fallos', async () => {
    const { login } = await cuenta('enfermeria');
    await valkey.set('limite:global', MAX_GLOBAL, 'EX', 60);
    expect((await entrarDesde('198.51.100.4', login, CLAVE)).status).toBe(429);
  });

  it('una brigada entera entra bien a la vez desde la misma IP', async () => {
    const equipo = [];
    for (let i = 0; i < 5; i++) equipo.push((await cuenta('enfermeria')).login);
    // 40 entradas buenas: más que el límite de fallos del origen.
    const cs = await codigos(Array.from({ length: 40 }, (_, i) => entrarDesde('203.0.113.5', equipo[i % 5], CLAVE)));
    expect(cuantos(cs, 200)).toBe(40);
  });

  it('entrar bien borra los fallos propios, no los del origen', async () => {
    const { login } = await cuenta('enfermeria');
    for (let i = 0; i < MAX_INTENTOS - 1; i++) await entrarDesde('203.0.113.6', login, 'mal');
    expect((await entrarDesde('203.0.113.6', login, CLAVE)).status).toBe(200);
    expect((await entrarDesde('203.0.113.6', login, 'mal')).status).toBe(401);
    expect(await valkey.get('limite:origen:203.0.113.6')).toBe(String(MAX_INTENTOS));
  });

  // Manda 100 a la vez, casi la fila completa (MAX_FILA): no puede correr junto con otras.
  it('muchas redes /64 de un mismo /56 comparten tope y no agotan el de la cuenta', async () => {
    const { login } = await cuenta('coordinacion');
    const cs = await codigos(Array.from({ length: 100 }, (_, i) => entrarDesde(`2001:db8:aa:${(i % 10).toString(16)}::1`, login, 'mal')));
    expect(cuantos(cs, 401)).toBe(MAX_RED);
    expect((await entrarDesde('198.51.100.20', login, CLAVE)).status).toBe(200);
    expect((await entrarDesde('2001:db8:aa:100::1', login, CLAVE)).status).toBe(200); // otro /56
  });

  it('todo contador vence, aunque el proceso muera a la mitad', async () => {
    const { login } = await cuenta('enfermeria');
    await entrarDesde('203.0.113.7', login, 'mal');
    const llaves = await valkey.keys('limite:*');
    expect(llaves.length).toBeGreaterThanOrEqual(4);
    for (const l of [...llaves, ...await valkey.keys('curso:*')]) expect(await valkey.ttl(l), l).toBeGreaterThan(0);
  });
});

// Estas van a la vez, porque dos esperan de verdad a que venza LUGAR_MS. Cada una usa su cuenta y su origen,
// entre todas quedan lejos de MAX_GLOBAL y nadie limpia los límites mientras corren: una que ponga o lea un
// contador compartido va arriba, no aquí.
describe.concurrent('límite de intentos, cada quien con su origen', () => {
  beforeAll(limpiarLimites);

  it('peticiones en paralelo no pasan del límite de la cuenta', async () => {
    const { login } = await cuenta('medico');
    const cs = await codigos(Array.from({ length: 40 }, () => entrarDesde('203.0.113.1', login, 'mal')));
    expect(cuantos(cs, 401)).toBe(MAX_INTENTOS);
    expect(cuantos(cs, 429)).toBe(40 - MAX_INTENTOS);
  });

  it('muchos logins distintos desde un origen se frenan antes del intento 20', async () => {
    const cs: number[] = [];
    for (let i = 0; i < 20; i++) cs.push((await entrarDesde('203.0.113.2', `inventado-${i}`, 'mal')).status);
    expect(cs.indexOf(429)).toBe(MAX_ORIGEN);
    expect(MAX_ORIGEN).toBeLessThan(19);
  });

  it('los fallos de un tercero desde otro origen no dejan fuera a la titular', async () => {
    const { login } = await cuenta('enfermeria');
    const cs = await codigos(Array.from({ length: 30 }, () => entrarDesde('203.0.113.3', login, 'mal')));
    expect(cuantos(cs, 429)).toBeGreaterThan(0);
    expect((await entrarDesde('198.51.100.3', login, CLAVE)).status).toBe(200);
  });

  it('los lugares que dejó un proceso muerto a la mitad se liberan en segundos', async () => {
    const { login } = await cuenta('enfermeria');
    // Otro proceso aparta todos los lugares de ese aparato y muere sin soltarlos.
    const cookie = cookieDe(await entrar(login, CLAVE)), aparato = cookie.split('=')[1];
    const curso = `curso:dispositivo:${createHash('sha256').update(aparato).digest('hex')}`;
    const codigo = `
      const Valkey = require('iovalkey').default, { entrar } = require('./src/sesion.ts');
      const v = new Valkey(process.env.VALKEY_URL);
      for (let i = 0; i < ${MAX_INTENTOS}; i++) entrar(v, '${login}', '${CLAVE}', '203.0.113.8', '${aparato}');
      (async () => { while (await v.zcard('${curso}') < ${MAX_INTENTOS}); process.kill(process.pid, 'SIGKILL'); })();`;
    await promisify(execFile)('node_modules/.bin/tsx', ['-e', codigo], { env: process.env }).catch(() => {});
    expect(await valkey.zcard(curso)).toBe(MAX_INTENTOS);
    expect((await entrarDesde('203.0.113.8', login, CLAVE, { cookie })).status).toBe(200);
  });

  it('una verificación lenta conserva su lugar: saturar la API no abre intentos de más', async () => {
    const { login } = await cuenta('enfermeria');
    const cookie = cookieDe(await entrar(login, CLAVE)); // desde un aparato nuevo solo corren dos a la vez
    const real = vi.mocked(scrypt).getMockImplementation()! as (...a: unknown[]) => void;
    const enPausa: (() => void)[] = [];
    // Solo se detienen las suyas, que se reconocen por la contraseña.
    vi.mocked(scrypt).mockImplementation(((...a: unknown[]) => { if (a[0] === 'mal-lenta') enPausa.push(() => real(...a)); else real(...a); }) as never);
    const todos = Array.from({ length: MAX_INTENTOS + 5 }, () => entrarDesde('203.0.113.9', login, 'mal-lenta', { cookie }));
    await new Promise((r) => setTimeout(r, 9_000)); // más que LUGAR_MS
    vi.mocked(scrypt).mockImplementation(real as never);
    expect(enPausa).toHaveLength(MAX_INTENTOS);
    enPausa.forEach((seguir) => seguir());
    expect(cuantos(await codigos(todos), 401)).toBe(MAX_INTENTOS);
  });
});

describe('aviso a coordinación', () => {
  beforeEach(limpiarLimites);
  afterAll(limpiarLimites);
  const avisos = async () => (await valkey.xrange('eventos', '-', '+')).map(([, f]) => Object.fromEntries(Array.from({ length: f.length / 2 }, (_, i) => [f[2 * i], f[2 * i + 1]]))).filter((f) => f.tipo === 'cuenta-bloqueada');
  const fallar = async (ip: string, login: string, veces: number) => { for (let i = 0; i < veces; i++) await entrarDesde(ip, login, 'mi-clave-secreta'); };

  it('la primera vez que una cuenta llega al tope queda una entrada, sin contraseña ni IP', async () => {
    const { login } = await cuenta('enfermeria');
    const antes = await avisos();
    await fallar('203.0.113.50', login, MAX_INTENTOS - 1);
    expect(await avisos()).toEqual(antes);
    await fallar('203.0.113.50', login, 3);
    await fallar('203.0.113.51', login, MAX_INTENTOS); // otro origen, misma ventana
    expect((await avisos()).slice(antes.length)).toEqual([{ tipo: 'cuenta-bloqueada', cuenta: login }]);
    const { token } = await cuenta('coordinacion');
    const bit = await (await raiz.request('/api/bitacora', conToken(token))).json() as { tipo: string }[];
    expect(bit.find((x) => x.tipo === 'cuenta-bloqueada')).toMatchObject({ cuenta: login, autor: null });
  });

  it('una cuenta que no existe no deja aviso: lo tecleado puede ser una contraseña', async () => {
    const antes = await avisos();
    await fallar('203.0.113.52', 'mi-clave-por-error', MAX_INTENTOS + 1);
    expect(await avisos()).toEqual(antes);
  });
});

describe('origen de la petición', () => {
  afterEach(() => { delete process.env.PROXY_CONFIANZA; });

  it('sin proxy de confianza ignora X-Forwarded-For', async () => {
    expect(origenDe('203.0.113.9', '1.1.1.1')).toBe('203.0.113.9');
    const cs: number[] = [];
    for (let i = 0; i < 20; i++) cs.push((await entrarDesde('203.0.113.9', `falso-${i}`, 'mal', { 'x-forwarded-for': `10.0.0.${i}` })).status);
    expect(cs.at(-1)).toBe(429);
  });

  it('con proxy de confianza toma el último valor, el que puso el proxy', () => {
    process.env.PROXY_CONFIANZA = '1';
    expect(origenDe('172.18.0.2', '1.1.1.1, 203.0.113.10')).toBe('203.0.113.10');
    expect(origenDe('172.18.0.2', '203.0.113.10, basura')).toBe('172.18.0.2');
    expect(origenDe('172.18.0.2', undefined)).toBe('172.18.0.2');
  });

  it('acepta la IP con puerto, como la mandan algunos proxies', () => {
    process.env.PROXY_CONFIANZA = '1';
    expect(origenDe('172.18.0.2', '198.51.100.7:41234')).toBe('198.51.100.7');
    expect(origenDe('172.18.0.2', '[2001:db8:1:2::9]:443')).toBe('2001:db8:1:2::/64');
    expect(origenDe('172.18.0.2', '[2001:db8:1:2::9]')).toBe('2001:db8:1:2::/64');
    expect(origenDe('172.18.0.2', '[::ffff:198.51.100.7]:443')).toBe('198.51.100.7');
  });

  it('una IPv4 mapeada es la misma IPv4 y una IPv6 cuenta por su /64', () => {
    expect(origenDe('::ffff:203.0.113.11')).toBe('203.0.113.11');
    expect(origenDe('2001:db8:1:2:aaaa::1')).toBe(origenDe('2001:0db8:1:2::ffff'));
    expect(origenDe('2001:db8:1:2::1')).not.toBe(origenDe('2001:db8:1:3::1'));
    expect(origenDe('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(origenDe('fe80::1%en0')).toBe('fe80:0:0:0::/64');
  });
});

describe('ráfaga de quien no tiene cuenta', () => {
  beforeEach(limpiarLimites);
  type Scrypt = (...a: unknown[]) => void;
  const real = vi.mocked(scrypt).getMockImplementation() as unknown as Scrypt;
  let enPausa: (() => void)[] = [], pausar = true;
  /** Detiene los scrypt de la contraseña «mal»; los demás corren. */
  beforeEach(() => {
    enPausa = []; pausar = true;
    vi.mocked(scrypt).mockImplementation(((...a: unknown[]) => { if (pausar && a[0] === 'mal') enPausa.push(() => real(...a)); else real(...a); }) as never);
  });
  const seguir = () => { pausar = false; enPausa.splice(0).forEach((s) => s()); };
  afterEach(() => { seguir(); vi.mocked(scrypt).mockImplementation(real as never); });
  const rafaga = (n: number) => Array.from({ length: n }, (_, i) => entrarDesde(`203.0.${113 + (i >> 8)}.${i & 255}`, `inventado-${i}`, 'mal').then((r) => r.status));

  it('deja hilos libres: desde un aparato conocido se entra mientras dura', async () => {
    const { login } = await cuenta('enfermeria');
    const cookie = cookieDe(await entrar(login, CLAVE));
    const ajenos = rafaga(30);
    await new Promise((r) => setTimeout(r, 500));
    expect(enPausa.length).toBeLessThanOrEqual(2); // libuv calcula cuatro scrypt a la vez
    expect((await entrarDesde('198.51.100.50', login, CLAVE, { cookie })).status).toBe(200);
    seguir();
    expect(await Promise.all(ajenos)).toEqual(Array(30).fill(401));
  });

  it('con la fila llena contesta 503 al momento, no cuenta fallos y la fila se vacía', async () => {
    const { login } = await cuenta('enfermeria');
    const ajenos = rafaga(MAX_FILA + 2);
    await vi.waitFor(() => expect(enPausa.length).toBe(2), 5_000);
    const r = await entrarDesde('198.51.100.51', login, CLAVE);
    expect(r.status).toBe(503);
    expect((await r.json() as { error: string }).error).toMatch(/momento/);
    expect(await valkey.exists('limite:origen:198.51.100.51')).toBe(0);
    seguir();
    expect(await Promise.all(ajenos)).toEqual(Array(MAX_FILA + 2).fill(401));
    expect((await entrarDesde('198.51.100.51', login, CLAVE)).status).toBe(200);
  });

  it('un error de Valkey no cuenta como contraseña equivocada ni ocupa el turno', async () => {
    const { login } = await cuenta('enfermeria');
    const falla = vi.spyOn(valkey, 'multi').mockImplementation(() => { throw new Error('Valkey no contesta'); });
    try {
      for (let i = 0; i < MAX_INTENTOS; i++) expect((await entrarDesde('198.51.100.52', login, CLAVE)).status).toBe(500);
    } finally { falla.mockRestore(); }
    expect(await valkey.keys('limite:*')).toEqual([]);
    expect((await entrarDesde('198.51.100.52', login, CLAVE)).status).toBe(200);
  });
});
