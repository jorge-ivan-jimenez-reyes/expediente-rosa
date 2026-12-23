// Cuentas y sesiones, en el mismo Valkey que los expedientes.
//
// - Una cuenta por persona: `usuario:<login>` con nombre, rol y la contraseña con scrypt.
// - Al entrar se emite un token opaco de 32 bytes. En Valkey solo vive su sha256
//   (`sesion:<sha256>` → generación y login), con vencimiento de DIAS_SESION que se renueva con
//   cada uso: una enfermera que entra antes de salir a la comunidad no pierde la sesión a media jornada.
// - Cada cuenta tiene una generación aleatoria. Cambiar la contraseña, dar de alta otra vez o cerrar
//   las sesiones pone una nueva, y un token solo vale si trae la actual. Es aleatoria y no un
//   contador para que borrar la cuenta y crearla de nuevo no repita un valor viejo.
// - El rol se relee de la cuenta en cada petición: nunca viene del cliente, y una baja o un
//   cambio de rol aplica de inmediato.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import type Valkey from 'iovalkey';

export const ROLES = ['enfermeria', 'medico', 'coordinacion', 'patologia'] as const;
export type Rol = (typeof ROLES)[number];
export type Cuenta = { login: string; rol: Rol; nombre: string; cedula?: string };

export const DIAS_SESION = 7;

// Fallos permitidos antes de responder 429. Solo cuentan los fallos: entrar bien no gasta.
export const MAX_INTENTOS = 10; // la misma cuenta desde el mismo origen
export const MAX_ORIGEN = 18; // un origen contra cualquier cuenta (una brigada comparte IP)
export const MAX_RED = 50; // un /56 de IPv6: 256 redes /64, lo que recibe una sola casa u oficina
export const MAX_CUENTA = 100; // una cuenta desde cualquier origen; alto para que un tercero no deje fuera a la titular
export const MAX_GLOBAL = 300; // toda la API, por minuto
const VENTANA_INTENTOS_S = 15 * 60;
const LUGAR_MS = 8_000; // lo que sigue apartado un lugar si el proceso muere sin soltarlo
const ESPERA_TURNO_MS = 10_000; // más que LUGAR_MS, para que una caída no rechace a quien entra bien

const K = { usuario: (login: string) => `usuario:${login}` };
export const llaveSesion = (token: string) => `sesion:${createHash('sha256').update(token).digest('hex')}`;

const normalizarLogin = (login: string) => login.trim().toLowerCase();

const nuevaGeneracion = () => randomBytes(16).toString('hex');

// Contraseñas: `scrypt$N$r$p$sal$hash`. El costo es una de las opciones de OWASP (Password Storage
// Cheat Sheet) y la que menos memoria pide a un servidor chico: 32 MB por cálculo, 4 a la vez.
const COSTO = [2 ** 15, 8, 3] as const;
const scrypt = promisify<string, Buffer, number, ScryptOptions, Buffer>(scryptCb);
// 128·N·r es lo que ocupa; el tope por defecto de Node (32 MB) queda justo por debajo de lo necesario.
const derivar = (contrasena: string, sal: Buffer, largo: number, [N, r, p]: readonly number[]) =>
  scrypt(contrasena, sal, largo, { N, r, p, maxmem: 2 * 128 * N * r });
const armarHash = (sal: Buffer, hash: Buffer) => ['scrypt', ...COSTO, sal.toString('base64'), hash.toString('base64')].join('$');
/** Contra este se compara cuando la cuenta no existe, para que responder tarde lo mismo. */
const HASH_FICTICIO = armarHash(randomBytes(16), randomBytes(64));

async function hashear(contrasena: string): Promise<string> {
  const sal = randomBytes(16);
  return armarHash(sal, await derivar(contrasena, sal, 64, COSTO));
}

async function coincide(contrasena: string, guardado: string): Promise<boolean> {
  const [alg, N, r, p, sal, hash] = guardado.split('$');
  if (alg !== 'scrypt' || !sal || !hash) return false;
  const esperado = Buffer.from(hash, 'base64');
  return timingSafeEqual(esperado, await derivar(contrasena, Buffer.from(sal, 'base64'), esperado.length, [N, r, p].map(Number)));
}

/** Alta o cambio de contraseña. En los dos casos los tokens anteriores dejan de valer. */
export async function crearUsuario(valkey: Valkey, d: { login: string; rol: Rol; nombre: string; cedula?: string; contrasena: string }) {
  if (!ROLES.includes(d.rol)) throw new Error(`rol desconocido: ${d.rol}`);
  if (d.contrasena.length < 10) throw new Error('la contraseña necesita al menos 10 caracteres');
  const campos: Record<string, string> = { login: normalizarLogin(d.login), rol: d.rol, nombre: d.nombre, hash: await hashear(d.contrasena), generacion: nuevaGeneracion() };
  if (d.cedula) campos.cedula = d.cedula;
  // Se reemplaza entera: la cédula de una cuenta anterior con el mismo login no se hereda.
  await valkey.multi().del(K.usuario(campos.login)).hset(K.usuario(campos.login), campos).exec();
}

export async function darDeBaja(valkey: Valkey, login: string) {
  await valkey.del(K.usuario(normalizarLogin(login)));
}

/** Saca todos los teléfonos y navegadores de la cuenta; la contraseña no cambia. false si no existe. */
export async function cerrarSesiones(valkey: Valkey, login: string): Promise<boolean> {
  const script = "if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end redis.call('HSET', KEYS[1], 'generacion', ARGV[1]) return 1";
  return await valkey.eval(script, 1, K.usuario(normalizarLogin(login)), nuevaGeneracion()) === 1;
}

async function leerCuenta(valkey: Valkey, login: string, generacion: string): Promise<Cuenta | null> {
  const h = await valkey.hgetall(K.usuario(login));
  if (!h.login || !h.generacion || h.generacion !== generacion || !ROLES.includes(h.rol as Rol)) return null;
  return { login: h.login, rol: h.rol as Rol, nombre: h.nombre, ...(h.cedula ? { cedula: h.cedula } : {}) };
}

// --- Límite de intentos -------------------------------------------------------
/**
 * De dónde viene la petición: la IP de la conexión. X-Forwarded-For lo escribe cualquiera, así que
 * solo cuenta con PROXY_CONFIANZA=1, y solo su último valor: el que agregó el proxy de enfrente.
 * Una IPv6 cuenta por su /64, porque un solo aparato puede usar cualquier dirección de la suya,
 * y además por su /56 (redDe).
 */
export function origenDe(conexion: string | undefined, reenviada?: string): string {
  const delProxy = (process.env.PROXY_CONFIANZA === '1' ? reenviada?.split(',').at(-1)?.trim() : undefined)
    ?.replace(/^\[(.+)\](:\d+)?$/, '$1').replace(/^([\d.]+):\d+$/, '$1'); // algunos proxies agregan el puerto
  const ip = (delProxy && isIP(delProxy) ? delProxy : conexion ?? 'desconocido').replace(/^::ffff:(?=\d+\.)/i, '');
  if (isIP(ip) !== 6) return ip;
  const [inicio, fin] = ip.split('::').map((x) => x.split(':').filter(Boolean));
  const grupos = fin ? [...inicio, ...Array(Math.max(0, 8 - inicio.length - fin.length)).fill('0'), ...fin] : inicio;
  return `${grupos.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

/** El /56 que contiene a un /64 de los de origenDe; null si es IPv4. */
function redDe(origen: string): string | null {
  const [, inicio, cuarto] = origen.match(/^(.+):([0-9a-f]+)::\/64$/) ?? [];
  return inicio ? `${inicio}:${(parseInt(cuarto, 16) & 0xff00).toString(16)}::/56` : null;
}

// Cada límite tiene un contador de fallos (`limite:…`) y los lugares apartados por verificaciones en
// curso (`curso:…`, un sorted set por vencimiento). Un intento aparta su lugar en todos sus límites
// ANTES de verificar, en un solo paso, así que las peticiones en paralelo no pasan del tope. Si los
// lugares los ocupan entradas todavía sin resultado, se espera en vez de rechazar: puede ser una
// brigada entrando bien a la vez desde la misma IP.
// ARGV: id del lugar, LUGAR_MS y el tope de cada límite.
const SCRIPT_APARTAR = `
local t = redis.call('TIME')
local ahora = t[1] * 1000 + math.floor(t[2] / 1000)
local espera = false
for i, limite in ipairs(KEYS) do
  local tope = tonumber(ARGV[i + 2])
  local fallos = tonumber(redis.call('GET', 'limite:' .. limite) or 0)
  if fallos >= tope then return 'bloqueado' end
  redis.call('ZREMRANGEBYSCORE', 'curso:' .. limite, '-inf', ahora)
  if fallos + redis.call('ZCARD', 'curso:' .. limite) >= tope then espera = true end
end
if espera then return 'espera' end
for _, limite in ipairs(KEYS) do
  redis.call('ZADD', 'curso:' .. limite, ahora + ARGV[2], ARGV[1])
  redis.call('PEXPIRE', 'curso:' .. limite, ARGV[2])
end
return 'pasa'`;
// Mientras la verificación siga viva se renueva el lugar: con la API saturada scrypt puede tardar más que LUGAR_MS.
const SCRIPT_RENOVAR = `
local t = redis.call('TIME')
for _, limite in ipairs(KEYS) do
  redis.call('ZADD', 'curso:' .. limite, 'XX', t[1] * 1000 + math.floor(t[2] / 1000) + ARGV[2], ARGV[1])
  redis.call('PEXPIRE', 'curso:' .. limite, ARGV[2])
end`;
// ARGV: id del lugar, '1' si entró bien y la ventana de cada límite, que corre desde el primer fallo.
// Entrar bien borra solo KEYS[1], el contador propio; si borrara el del origen, quien tenga una
// cuenta lo reiniciaría a voluntad.
const SCRIPT_SOLTAR = `
for i, limite in ipairs(KEYS) do
  redis.call('ZREM', 'curso:' .. limite, ARGV[1])
  if ARGV[2] == '0' and redis.call('INCR', 'limite:' .. limite) == 1 then redis.call('EXPIRE', 'limite:' .. limite, ARGV[i + 2]) end
end
if ARGV[2] == '1' then redis.call('DEL', 'limite:' .. KEYS[1]) end`;

type Limite = [nombre: string, tope: number, ventanaS: number];
function limitesDe(login: string, origen: string): Limite[] {
  const red = redDe(origen);
  return [
    [`cuenta-origen:${origen}|${login}`, MAX_INTENTOS, VENTANA_INTENTOS_S],
    [`origen:${origen}`, MAX_ORIGEN, VENTANA_INTENTOS_S],
    ...(red ? [[`red:${red}`, MAX_RED, VENTANA_INTENTOS_S] satisfies Limite] : []),
    [`cuenta:${login}`, MAX_CUENTA, VENTANA_INTENTOS_S],
    ['global', MAX_GLOBAL, 60],
  ];
}

/** Aparta un intento y devuelve cómo soltarlo con su resultado, o null si ya no hay intentos. */
async function apartarIntento(valkey: Valkey, limites: Limite[]) {
  const nombres = limites.map((l) => l[0]);
  const lugar = randomBytes(8).toString('hex');
  const hasta = Date.now() + ESPERA_TURNO_MS;
  for (;;) {
    const r = await valkey.eval(SCRIPT_APARTAR, nombres.length, ...nombres, lugar, LUGAR_MS, ...limites.map((l) => l[1]));
    if (r === 'pasa') {
      const renovar = setInterval(() => { valkey.eval(SCRIPT_RENOVAR, nombres.length, ...nombres, lugar, LUGAR_MS).catch(() => {}); }, LUGAR_MS / 4);
      return (bien: boolean) => {
        clearInterval(renovar);
        return valkey.eval(SCRIPT_SOLTAR, nombres.length, ...nombres, lugar, bien ? 1 : 0, ...limites.map((l) => l[2]));
      };
    }
    if (r === 'bloqueado' || Date.now() > hasta) return null;
    await new Promise((listo) => setTimeout(listo, 50 + Math.random() * 100));
  }
}

// --- Entrar -------------------------------------------------------------------
export type ResultadoEntrar = { ok: true; token: string; cuenta: Cuenta } | { ok: false; motivo: 'no-coincide' | 'demasiados-intentos' };

export async function entrar(valkey: Valkey, usuario: string, contrasena: string, origen: string): Promise<ResultadoEntrar> {
  const login = normalizarLogin(usuario);
  const soltar = await apartarIntento(valkey, limitesDe(login, origen));
  if (!soltar) return { ok: false, motivo: 'demasiados-intentos' };
  let sesion: { token: string; cuenta: Cuenta } | null = null;
  try {
    sesion = await abrirSesion(valkey, login, contrasena);
  } finally {
    await soltar(sesion !== null);
  }
  return sesion ? { ok: true, ...sesion } : { ok: false, motivo: 'no-coincide' };
}

async function abrirSesion(valkey: Valkey, login: string, contrasena: string) {
  const [hash, generacion] = await valkey.hmget(K.usuario(login), 'hash', 'generacion'); // juntos, en un solo paso
  const bien = await coincide(contrasena, hash ?? HASH_FICTICIO);
  if (!bien || !hash || !generacion) return null;
  const token = randomBytes(32).toString('base64url');
  // La sesión lleva la generación leída junto con el hash. Si la cuenta cambió mientras se
  // verificaba, ya no coincide y cuentaDeToken la rechaza, ahora o en cualquier petición futura.
  await valkey.set(llaveSesion(token), `${generacion}:${login}`, 'EX', DIAS_SESION * 86400);
  const cuenta = await cuentaDeToken(valkey, token);
  return cuenta && { token, cuenta };
}

/** La cuenta del token, o null. Renueva el vencimiento con cada uso. */
export async function cuentaDeToken(valkey: Valkey, token: string): Promise<Cuenta | null> {
  const llave = llaveSesion(token);
  const sesion = await valkey.get(llave);
  if (!sesion) return null;
  const corte = sesion.indexOf(':'); // las sesiones de antes solo traían el login: no valen
  const cuenta = corte > 0 ? await leerCuenta(valkey, sesion.slice(corte + 1), sesion.slice(0, corte)) : null;
  if (!cuenta) { await valkey.del(llave); return null; }
  await valkey.expire(llave, DIAS_SESION * 86400);
  return cuenta;
}

export async function salir(valkey: Valkey, token: string) {
  await valkey.del(llaveSesion(token));
}
