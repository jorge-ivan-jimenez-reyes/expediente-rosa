// Cuentas y sesiones (etapa 1 de docs/produccion.md, mientras llega Cognito).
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
export const MAX_CUENTA = 100; // una cuenta desde cualquier origen; alto para que un tercero no deje fuera a la titular
export const MAX_GLOBAL = 300; // toda la API, por minuto
const VENTANA_INTENTOS_S = 15 * 60;
const ESPERA_TURNO_MS = 10_000;

const K = { usuario: (login: string) => `usuario:${login}` };
export const llaveSesion = (token: string) => `sesion:${createHash('sha256').update(token).digest('hex')}`;

const normalizarLogin = (login: string) => login.trim().toLowerCase();

const nuevaGeneracion = () => randomBytes(16).toString('hex');

// Contraseñas: `scrypt$N$r$p$sal$hash`. El costo es una de las opciones de OWASP (Password Storage
// Cheat Sheet) y la que menos memoria pide a un servidor chico: 32 MB por cálculo, 4 a la vez.
const COSTO = [2 ** 15, 8, 3] as const;
const COSTO_VIEJO = [2 ** 14, 8, 1] as const; // `scrypt$sal$hash`, la primera versión
const scrypt = promisify<string, Buffer, number, ScryptOptions, Buffer>(scryptCb);
// 128·N·r es lo que ocupa; el tope por defecto de Node (32 MB) queda justo por debajo de lo necesario.
const derivar = (contrasena: string, sal: Buffer, largo: number, [N, r, p]: readonly number[]) =>
  scrypt(contrasena, sal, largo, { N, r, p, maxmem: 2 * 128 * N * r });
const armarHash = (sal: Buffer, hash: Buffer) => ['scrypt', ...COSTO, sal.toString('base64'), hash.toString('base64')].join('$');
const costoActual = (guardado: string) => guardado.startsWith(`scrypt$${COSTO.join('$')}$`);
/** Contra este se compara cuando la cuenta no existe, para que responder tarde lo mismo. */
const HASH_FICTICIO = armarHash(randomBytes(16), randomBytes(64));

async function hashear(contrasena: string): Promise<string> {
  const sal = randomBytes(16);
  return armarHash(sal, await derivar(contrasena, sal, 64, COSTO));
}

async function coincide(contrasena: string, guardado: string): Promise<boolean> {
  const partes = guardado.split('$');
  const [sal, hash] = partes.slice(-2).map((x) => Buffer.from(x, 'base64'));
  if (partes[0] !== 'scrypt' || !sal?.length || !hash?.length) return false;
  const costo = partes.length === 6 ? partes.slice(1, 4).map(Number) : COSTO_VIEJO;
  return timingSafeEqual(hash, await derivar(contrasena, sal, hash.length, costo));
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
 * Una IPv6 cuenta por su /64, porque un solo aparato puede usar cualquier dirección de la suya.
 */
export function origenDe(conexion: string | undefined, reenviada?: string): string {
  const delProxy = process.env.PROXY_CONFIANZA === '1' ? reenviada?.split(',').at(-1)?.trim() : undefined;
  const ip = (delProxy && isIP(delProxy) ? delProxy : conexion ?? 'desconocido').replace(/^::ffff:(?=\d+\.)/i, '');
  if (isIP(ip) !== 6) return ip;
  const [inicio, fin] = ip.split('::').map((x) => x.split(':').filter(Boolean));
  const grupos = fin ? [...inicio, ...Array(Math.max(0, 8 - inicio.length - fin.length)).fill('0'), ...fin] : inicio;
  return `${grupos.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

// Cada límite es un hash con los `fallos` ya confirmados y las verificaciones en `curso`. Un intento
// aparta su lugar en los cuatro límites ANTES de verificar, en un solo paso, así que las peticiones
// en paralelo no pasan del tope. Si los lugares los ocupan entradas todavía sin resultado, se espera
// en vez de rechazar: puede ser una brigada entrando bien a la vez desde la misma IP.
const SCRIPT_APARTAR = `
local espera = false
for i, llave in ipairs(KEYS) do
  local fallos = tonumber(redis.call('HGET', llave, 'fallos') or 0)
  local curso = tonumber(redis.call('HGET', llave, 'curso') or 0)
  local tope = tonumber(ARGV[i])
  if fallos >= tope then return 'bloqueado' end
  if fallos + curso >= tope then espera = true end
end
if espera then return 'espera' end
for i, llave in ipairs(KEYS) do
  redis.call('HINCRBY', llave, 'curso', 1)
  if redis.call('TTL', llave) < 0 then redis.call('EXPIRE', llave, ARGV[#KEYS + i]) end
end
return 'pasa'`;
// La ventana corre desde el primer fallo. KEYS[1] es cuenta + origen: entrar bien borra solo ese
// contador; si borrara el del origen, quien tenga una cuenta propia lo reiniciaría a voluntad.
const SCRIPT_SOLTAR = `
for i, llave in ipairs(KEYS) do
  if tonumber(redis.call('HGET', llave, 'curso') or 0) > 0 then redis.call('HINCRBY', llave, 'curso', -1) end
  if ARGV[1] == '0' and redis.call('HINCRBY', llave, 'fallos', 1) == 1 then redis.call('EXPIRE', llave, ARGV[i + 1]) end
end
if ARGV[1] == '1' then redis.call('HDEL', KEYS[1], 'fallos') end`;

/** Aparta un intento y devuelve cómo soltarlo con su resultado, o null si ya no hay intentos. */
async function apartarIntento(valkey: Valkey, login: string, origen: string) {
  const limites: [llave: string, tope: number, ventana: number][] = [
    [`limite:cuenta-origen:${origen}|${login}`, MAX_INTENTOS, VENTANA_INTENTOS_S],
    [`limite:origen:${origen}`, MAX_ORIGEN, VENTANA_INTENTOS_S],
    [`limite:cuenta:${login}`, MAX_CUENTA, VENTANA_INTENTOS_S],
    ['limite:global', MAX_GLOBAL, 60],
  ];
  const llaves = limites.map((l) => l[0]);
  const ventanas = limites.map((l) => l[2]);
  const hasta = Date.now() + ESPERA_TURNO_MS;
  for (;;) {
    const r = await valkey.eval(SCRIPT_APARTAR, llaves.length, ...llaves, ...limites.map((l) => l[1]), ...ventanas);
    if (r === 'pasa') return (bien: boolean) => valkey.eval(SCRIPT_SOLTAR, llaves.length, ...llaves, bien ? 1 : 0, ...ventanas);
    if (r === 'bloqueado' || Date.now() > hasta) return null;
    await new Promise((listo) => setTimeout(listo, 50 + Math.random() * 100));
  }
}

// --- Entrar -------------------------------------------------------------------
// Lee hash y generación juntos; a una cuenta de antes de las generaciones le pone la suya.
const SCRIPT_CREDENCIALES = `
if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('HSETNX', KEYS[1], 'generacion', ARGV[1]) end
return redis.call('HMGET', KEYS[1], 'hash', 'generacion')`;
// Solo si nadie cambió la cuenta mientras tanto: nunca revive una contraseña anterior.
const SCRIPT_ACTUALIZAR_HASH = "if redis.call('HGET', KEYS[1], 'generacion') == ARGV[1] then redis.call('HSET', KEYS[1], 'hash', ARGV[2]) end";

export type ResultadoEntrar = { ok: true; token: string; cuenta: Cuenta } | { ok: false; motivo: 'no-coincide' | 'demasiados-intentos' };

export async function entrar(valkey: Valkey, usuario: string, contrasena: string, origen: string): Promise<ResultadoEntrar> {
  const login = normalizarLogin(usuario);
  const soltar = await apartarIntento(valkey, login, origen);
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
  const [hash, generacion] = await valkey.eval(SCRIPT_CREDENCIALES, 1, K.usuario(login), nuevaGeneracion()) as (string | null)[];
  const bien = await coincide(contrasena, hash ?? HASH_FICTICIO);
  if (!bien || !hash || !generacion) return null;
  if (!costoActual(hash)) await valkey.eval(SCRIPT_ACTUALIZAR_HASH, 1, K.usuario(login), generacion, await hashear(contrasena));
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
