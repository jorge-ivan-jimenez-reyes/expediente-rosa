// Cuentas y sesiones, en el mismo Valkey que los expedientes.
//
// - Una cuenta por persona: `usuario:<login>` con nombre, rol y la contraseña con scrypt.
// - Al entrar se emite un token opaco de 32 bytes. En Valkey solo vive su sha256
//   (`sesion:<sha256>` → generación y login), con vencimiento de DIAS_SESION que se renueva con
//   cada uso: una enfermera que entra antes de salir a la comunidad no pierde la sesión a media jornada.
// - Cada cuenta tiene una generación aleatoria. Cambiar la contraseña, dar de alta otra vez o cerrar
//   las sesiones pone una nueva, y un token solo vale si trae la actual. Es aleatoria y no un
//   contador para que borrar la cuenta y crearla de nuevo no repita un valor viejo.
// - Quien entra bien deja además su aparato como conocido (`dispositivo:<sha256>`): desde ahí tiene su
//   propio límite de intentos, y un ataque desde otro lado no lo deja fuera.
// - El rol se relee de la cuenta en cada petición: nunca viene del cliente, y una baja o un
//   cambio de rol aplica de inmediato.
// - Restaurar un respaldo deja todas las cuentas con `suspendida` y sin generación (scripts/restaurar.sh):
//   traen la contraseña y las bajas de ese día. Así no entran ni valen sus tokens hasta reactivarlas.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import type Valkey from 'iovalkey';

export const ROLES = ['enfermeria', 'medico', 'coordinacion', 'patologia'] as const;
export type Rol = (typeof ROLES)[number];
/** `comunidades`: las que tiene asignadas (ver alcance.ts). Sin el campo, la cuenta no tiene asignación y entra como antes. */
/** `comunidades`: la lista asignada, o 'todas' si se le dio a propósito. Sin el campo no entra a ninguna (salvo coordinación). */
export type Cuenta = { login: string; rol: Rol; nombre: string; cedula?: string; comunidades?: string[] | 'todas' };
/** Como se guarda «todas» en la cuenta. No es un nombre de comunidad posible: la lista va en JSON. */
const TODAS = '*';

export const DIAS_SESION = 7;
export const DIAS_DISPOSITIVO = 180;

// Fallos permitidos antes de responder 429. Solo cuentan los fallos: entrar bien no gasta.
export const MAX_INTENTOS = 10; // la misma cuenta desde el mismo origen
export const MAX_ORIGEN = 18; // un origen contra cualquier cuenta (una brigada comparte IP)
export const MAX_RED = 50; // un /56 de IPv6: 256 redes /64, lo que recibe una sola casa u oficina
export const MAX_CUENTA = 100; // una cuenta desde cualquier origen; alto para que un tercero no deje fuera a la titular
export const MAX_GLOBAL = 300; // toda la API, por minuto
// Verificaciones a la vez desde aparatos que nadie conoce. libuv calcula cuatro scrypt a la vez y con
// ellos lee los archivos del panel: los otros dos quedan para los aparatos conocidos.
const MAX_NUEVOS = 2;
export const MAX_FILA = 100; // los que esperan su turno; a los demás se les dice que vuelvan
const VENTANA_INTENTOS_S = 15 * 60;
const LUGAR_MS = 8_000; // lo que sigue apartado un lugar si el proceso muere sin soltarlo
const ESPERA_TURNO_MS = 10_000; // más que LUGAR_MS, para que una caída no rechace a quien entra bien

const K = { usuario: (login: string) => `usuario:${login}` };
const sha256 = (texto: string) => createHash('sha256').update(texto).digest('hex');
export const llaveSesion = (token: string) => `sesion:${sha256(token)}`;
const llaveDispositivo = (token: string) => `dispositivo:${sha256(token)}`;

export const normalizarLogin = (login: string) => login.trim().toLowerCase();
/** Una cookie por cuenta: en una computadora compartida, cada persona conserva la suya. */
export const cookieDispositivo = (login: string) => `dispositivo-${sha256(normalizarLogin(login)).slice(0, 16)}`;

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

/** Si esa es la contraseña de la cuenta. Sin límite de intentos ni sesión: para las herramientas de línea de órdenes. */
export async function tieneContrasena(valkey: Valkey, login: string, contrasena: string): Promise<boolean> {
  const hash = await valkey.hget(K.usuario(normalizarLogin(login)), 'hash');
  return !!hash && coincide(contrasena, hash);
}

/** Alta o cambio de contraseña. En los dos casos los tokens anteriores dejan de valer. */
export async function crearUsuario(valkey: Valkey, d: { login: string; rol: Rol; nombre: string; cedula?: string; contrasena: string }) {
  if (!/^\S.{0,79}$/.test(d.login.trim())) throw new Error('el usuario necesita de 1 a 80 caracteres'); // lo que acepta POST /sesion
  if (!ROLES.includes(d.rol)) throw new Error(`rol desconocido: ${d.rol}`);
  if (d.contrasena.length < 10) throw new Error('la contraseña necesita al menos 10 caracteres');
  const campos: Record<string, string> = { login: normalizarLogin(d.login), rol: d.rol, nombre: d.nombre, hash: await hashear(d.contrasena), generacion: nuevaGeneracion() };
  if (d.cedula) campos.cedula = d.cedula;
  // Las comunidades asignadas sí se conservan: cambiar la contraseña no debe cambiar a quién ve.
  const asignadas = await valkey.hget(K.usuario(campos.login), 'comunidades');
  if (asignadas != null) campos.comunidades = asignadas;
  // Lo demás se reemplaza: la cédula de una cuenta anterior con el mismo login no se hereda.
  await valkey.multi().del(K.usuario(campos.login)).hset(K.usuario(campos.login), campos).exec();
}

export async function darDeBaja(valkey: Valkey, login: string) {
  await valkey.del(K.usuario(normalizarLogin(login)));
}

/**
 * A qué comunidades entra la cuenta: una lista, o 'todas' si se le quiere dar todo a propósito. `null` quita la
 * asignación y una lista vacía es lo mismo: no entra a ninguna. Aplica en la siguiente petición, sin cerrar
 * sesiones. false si no existe.
 */
export async function asignarComunidades(valkey: Valkey, login: string, comunidades: string[] | 'todas' | null, autor = 'consola'): Promise<boolean> {
  // Queda en la bitácora, en la misma unidad: quién ve a quién es un cambio de permisos.
  const script = "if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end redis.call('XADD', KEYS[2], '*', 'tipo', 'comunidades-asignadas', 'autor', ARGV[2], 'cuenta', ARGV[3], 'comunidades', ARGV[1] == '' and 'ninguna' or (ARGV[1] == '*' and 'todas' or ARGV[1])) if ARGV[1] == '' then redis.call('HDEL', KEYS[1], 'comunidades') else redis.call('HSET', KEYS[1], 'comunidades', ARGV[1]) end return 1";
  const limpias = Array.isArray(comunidades) ? [...new Set(comunidades.map((c) => c.trim().replace(/\s+/g, ' ')).filter(Boolean))] : null;
  const guardar = comunidades === 'todas' ? TODAS : limpias ? JSON.stringify(limpias) : '';
  return await valkey.eval(script, 2, K.usuario(normalizarLogin(login)), 'eventos', guardar, autor, normalizarLogin(login)) === 1;
}
/**
 * Lo guardado en la cuenta. Sin el campo, vacío o que no se puede leer: ninguna. «Todas» solo sale de la marca
 * que deja `asignarComunidades`, nunca de un dato que falta o está roto.
 */
function comunidadesDe(guardado: string | undefined): { comunidades?: string[] | 'todas' } {
  if (guardado == null || guardado === '') return {};
  if (guardado === TODAS) return { comunidades: 'todas' };
  try {
    const lista: unknown = JSON.parse(guardado);
    return { comunidades: Array.isArray(lista) ? lista.filter((c): c is string => typeof c === 'string') : [] };
  } catch { return { comunidades: [] }; }
}

/** Saca todos los teléfonos y navegadores de la cuenta; la contraseña no cambia. false si no existe. */
export async function cerrarSesiones(valkey: Valkey, login: string): Promise<boolean> {
  const script = "if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end redis.call('HSET', KEYS[1], 'generacion', ARGV[1]) return 1";
  return await valkey.eval(script, 1, K.usuario(normalizarLogin(login)), nuevaGeneracion()) === 1;
}

export type CuentaGuardada = { login: string; rol: string; nombre: string; suspendida?: string; comunidades?: string[] | 'todas' };
/** Todas las cuentas, por login. `suspendida` es la fecha en que se restauró el respaldo. */
export async function listarCuentas(valkey: Valkey): Promise<CuentaGuardada[]> {
  const llaves = new Set<string>();
  let cursor = '0';
  do {
    const [sigue, lote] = await valkey.scan(cursor, 'MATCH', K.usuario('*'), 'COUNT', 1000);
    cursor = sigue;
    for (const l of lote) llaves.add(l);
  } while (cursor !== '0');
  const cuentas = await Promise.all([...llaves].map((l) => valkey.hgetall(l)));
  return cuentas.filter((h) => h.login).map((h) => ({ login: h.login, rol: h.rol, nombre: h.nombre, ...(h.suspendida ? { suspendida: h.suspendida } : {}), ...comunidadesDe(h.comunidades) }))
    .sort((a, b) => (a.login < b.login ? -1 : 1));
}

/**
 * Quita la suspensión con otra contraseña y otra generación: la del respaldo pudo cambiarse después
 * porque alguien la vio. false si la cuenta no existe o no estaba suspendida.
 */
export async function reactivar(valkey: Valkey, login: string, contrasena: string): Promise<boolean> {
  const script = "if redis.call('HDEL', KEYS[1], 'suspendida') == 0 then return 0 end redis.call('HSET', KEYS[1], 'generacion', ARGV[1], 'hash', ARGV[2]) return 1";
  return await valkey.eval(script, 1, K.usuario(normalizarLogin(login)), nuevaGeneracion(), await hashear(contrasena)) === 1;
}

/** La cuenta como está ahora, o null si no existe, está suspendida o cambió de generación. */
export async function leerCuenta(valkey: Valkey, login: string, generacion?: string): Promise<Cuenta | null> {
  const h = await valkey.hgetall(K.usuario(normalizarLogin(login)));
  if (!h.login || h.suspendida || !h.generacion || !ROLES.includes(h.rol as Rol)) return null;
  if (generacion !== undefined && h.generacion !== generacion) return null;
  return { login: h.login, rol: h.rol as Rol, nombre: h.nombre, ...(h.cedula ? { cedula: h.cedula } : {}), ...comunidadesDe(h.comunidades) };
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
// ARGV: id del lugar, el resultado ('bien', 'mal' o 'error') y la ventana de cada límite, que corre
// desde el primer fallo. Un error del servidor solo suelta el lugar: no dice nada de la contraseña.
// Entrar bien borra solo KEYS[1], el contador propio; si borrara el del origen, quien tenga una
// cuenta lo reiniciaría a voluntad. Devuelve cuántos fallos lleva cada límite.
const SCRIPT_SOLTAR = `
for _, limite in ipairs(KEYS) do redis.call('ZREM', 'curso:' .. limite, ARGV[1]) end
if ARGV[2] == 'error' then return {} end
if ARGV[2] == 'bien' then redis.call('DEL', 'limite:' .. KEYS[1]) return {} end
local fallos = {}
for i, limite in ipairs(KEYS) do
  fallos[i] = redis.call('INCR', 'limite:' .. limite)
  if fallos[i] == 1 then redis.call('EXPIRE', 'limite:' .. limite, ARGV[i + 2]) end
end
return fallos`;

// Un aparato conocido (device cookies de OWASP) solo gasta su propio límite. Los demás los puede agotar
// un tercero con muchas IP, y mientras dure el ataque un aparato NUEVO no puede entrar aunque traiga la
// contraseña buena: los topes de cuenta, red y global no distinguen a la titular. Quien ya entró una vez
// desde su aparato no lo nota.
type Limite = { nombre: string; tope: number; ventanaS: number; deLaCuenta?: true };
function limitesDe(login: string, origen: string, dispositivo: string | null): Limite[] {
  const ventanaS = VENTANA_INTENTOS_S;
  if (dispositivo) return [{ nombre: llaveDispositivo(dispositivo), tope: MAX_INTENTOS, ventanaS, deLaCuenta: true }];
  const red = redDe(origen);
  return [
    { nombre: `cuenta-origen:${origen}|${login}`, tope: MAX_INTENTOS, ventanaS, deLaCuenta: true },
    { nombre: `origen:${origen}`, tope: MAX_ORIGEN, ventanaS },
    ...(red ? [{ nombre: `red:${red}`, tope: MAX_RED, ventanaS }] : []),
    { nombre: `cuenta:${login}`, tope: MAX_CUENTA, ventanaS, deLaCuenta: true },
    { nombre: 'global', tope: MAX_GLOBAL, ventanaS: 60 },
  ];
}

/** Aparta un intento y devuelve cómo soltarlo con su resultado, o null si ya no hay intentos. */
async function apartarIntento(valkey: Valkey, limites: Limite[]) {
  const nombres = limites.map((l) => l.nombre);
  const lugar = randomBytes(8).toString('hex');
  const hasta = Date.now() + ESPERA_TURNO_MS;
  for (;;) {
    const r = await valkey.eval(SCRIPT_APARTAR, nombres.length, ...nombres, lugar, LUGAR_MS, ...limites.map((l) => l.tope));
    if (r === 'pasa') {
      const renovar = setInterval(() => { valkey.eval(SCRIPT_RENOVAR, nombres.length, ...nombres, lugar, LUGAR_MS).catch(() => {}); }, LUGAR_MS / 4);
      return (resultado: 'bien' | 'mal' | 'error') => {
        clearInterval(renovar);
        return valkey.eval(SCRIPT_SOLTAR, nombres.length, ...nombres, lugar, resultado, ...limites.map((l) => l.ventanaS)) as Promise<number[]>;
      };
    }
    if (r === 'bloqueado' || Date.now() > hasta) return null;
    await new Promise((listo) => setTimeout(listo, 50 + Math.random() * 100));
  }
}

let verificando = 0;
const fila: (() => void)[] = [];
/** Corre `f` cuando le toca, o devuelve null sin esperar si la fila ya está llena. */
async function conTurno<T>(f: () => Promise<T>): Promise<T | null> {
  if (verificando < MAX_NUEVOS) verificando++;
  else if (fila.length >= MAX_FILA) return null;
  else await new Promise<void>((listo) => fila.push(listo)); // quien termina le pasa su turno
  try { return await f(); } finally {
    const sigue = fila.shift();
    if (sigue) sigue(); else verificando--;
  }
}

// --- Entrar -------------------------------------------------------------------
type Entrada = { token: string; cuenta: Cuenta; dispositivo: string };
export type ResultadoEntrar =
  | ({ ok: true } & Entrada)
  // bloqueada: el login de una cuenta que existe, solo la primera vez que llega al tope en la ventana
  | { ok: false; motivo: 'no-coincide' | 'demasiados-intentos' | 'ocupado'; bloqueada?: string };

export async function entrar(valkey: Valkey, usuario: string, contrasena: string, origen: string, cookie?: string): Promise<ResultadoEntrar> {
  const login = normalizarLogin(usuario);
  const conocido = cookie && (await cuentaDe(valkey, llaveDispositivo(cookie)))?.login === login ? cookie : null;
  const verificar = () => verificarIntento(valkey, login, contrasena, limitesDe(login, origen, conocido), conocido);
  return conocido ? verificar() : await conTurno(verificar) ?? { ok: false, motivo: 'ocupado' };
}

async function verificarIntento(valkey: Valkey, login: string, contrasena: string, limites: Limite[], conocido: string | null): Promise<ResultadoEntrar> {
  const soltar = await apartarIntento(valkey, limites);
  if (!soltar) return { ok: false, motivo: 'demasiados-intentos' };
  let sesion: Entrada | null;
  try {
    sesion = await abrirSesion(valkey, login, contrasena, conocido);
  } catch (e) {
    await soltar('error').catch(() => {}); // si tampoco contesta, el lugar vence solo
    throw e;
  }
  const fallos = await soltar(sesion ? 'bien' : 'mal');
  if (sesion) return { ok: true, ...sesion };
  const alTope = limites.some((l, i) => l.deLaCuenta && fallos[i] === l.tope);
  const avisar = alTope && await valkey.exists(K.usuario(login)) && await valkey.set(`limite:avisada:${login}`, 1, 'EX', VENTANA_INTENTOS_S, 'NX');
  return { ok: false, motivo: 'no-coincide', ...(avisar ? { bloqueada: login } : {}) };
}

async function abrirSesion(valkey: Valkey, login: string, contrasena: string, conocido: string | null): Promise<Entrada | null> {
  const [hash, generacion, suspendida] = await valkey.hmget(K.usuario(login), 'hash', 'generacion', 'suspendida'); // juntos, en un solo paso
  const bien = await coincide(contrasena, hash ?? HASH_FICTICIO);
  if (!bien || !hash || !generacion || suspendida) return null;
  const token = randomBytes(32).toString('base64url');
  const dispositivo = conocido ?? randomBytes(32).toString('base64url');
  // Las dos llevan la generación leída junto con el hash. Si la cuenta cambió mientras se
  // verificaba, ya no coincide y cuentaDeToken la rechaza, ahora o en cualquier petición futura.
  const valor = `${generacion}:${login}`;
  await valkey.multi()
    .set(llaveSesion(token), valor, 'EX', DIAS_SESION * 86400)
    .set(llaveDispositivo(dispositivo), valor, 'EX', DIAS_DISPOSITIVO * 86400)
    .exec();
  const cuenta = await cuentaDeToken(valkey, token);
  return cuenta && { token, cuenta, dispositivo };
}

/** La cuenta de una sesión o un dispositivo guardado, o null si su generación ya no es la actual. */
async function cuentaDe(valkey: Valkey, llave: string): Promise<Cuenta | null> {
  const valor = await valkey.get(llave);
  if (!valor) return null;
  const corte = valor.indexOf(':');
  const cuenta = corte > 0 ? await leerCuenta(valkey, valor.slice(corte + 1), valor.slice(0, corte)) : null;
  if (!cuenta) await valkey.del(llave);
  return cuenta;
}

/** La cuenta del token, o null. Renueva el vencimiento con cada uso; un tablero que nadie toca no es uso. */
export async function cuentaDeToken(valkey: Valkey, token: string, renovar = true): Promise<Cuenta | null> {
  const cuenta = await cuentaDe(valkey, llaveSesion(token));
  if (cuenta && renovar) await valkey.expire(llaveSesion(token), DIAS_SESION * 86400);
  return cuenta;
}

export async function salir(valkey: Valkey, token: string) {
  await valkey.del(llaveSesion(token));
}
