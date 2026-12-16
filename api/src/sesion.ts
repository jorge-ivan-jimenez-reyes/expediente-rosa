// Cuentas y sesiones (etapa 1 de docs/produccion.md, mientras llega Cognito).
//
// - Una cuenta por persona: `usuario:<login>` con nombre, rol y la contraseña con scrypt.
// - Al entrar se emite un token opaco de 32 bytes. En Valkey solo vive su sha256
//   (`sesion:<sha256>` → login), con vencimiento de DIAS_SESION que se renueva con cada uso:
//   una enfermera que entra antes de salir a la comunidad no pierde la sesión a media jornada.
// - El rol se relee de la cuenta en cada petición: nunca viene del cliente, y una baja o un
//   cambio de rol aplica de inmediato.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type Valkey from 'iovalkey';

export const ROLES = ['enfermeria', 'medico', 'coordinacion', 'patologia'] as const;
export type Rol = (typeof ROLES)[number];
export type Cuenta = { login: string; rol: Rol; nombre: string; cedula?: string };

export const DIAS_SESION = 7;
export const MAX_INTENTOS = 10;
const VENTANA_INTENTOS_S = 15 * 60;

const K = {
  usuario: (login: string) => `usuario:${login}`,
  intentos: (login: string) => `intentos:${login}`,
};
export const llaveSesion = (token: string) => `sesion:${createHash('sha256').update(token).digest('hex')}`;

const normalizarLogin = (login: string) => login.trim().toLowerCase();

function hashear(contrasena: string): string {
  const sal = randomBytes(16);
  return `scrypt$${sal.toString('base64')}$${scryptSync(contrasena, sal, 64).toString('base64')}`;
}

function coincide(contrasena: string, guardado: string): boolean {
  const [alg, sal, hash] = guardado.split('$');
  if (alg !== 'scrypt' || !sal || !hash) return false;
  const esperado = Buffer.from(hash, 'base64');
  const calculado = scryptSync(contrasena, Buffer.from(sal, 'base64'), esperado.length);
  return timingSafeEqual(esperado, calculado);
}

export async function crearUsuario(valkey: Valkey, d: { login: string; rol: Rol; nombre: string; cedula?: string; contrasena: string }) {
  if (!ROLES.includes(d.rol)) throw new Error(`rol desconocido: ${d.rol}`);
  if (d.contrasena.length < 10) throw new Error('la contraseña necesita al menos 10 caracteres');
  const campos: Record<string, string> = { login: normalizarLogin(d.login), rol: d.rol, nombre: d.nombre, hash: hashear(d.contrasena) };
  if (d.cedula) campos.cedula = d.cedula;
  await valkey.hset(K.usuario(campos.login), campos);
}

export async function darDeBaja(valkey: Valkey, login: string) {
  await valkey.del(K.usuario(normalizarLogin(login)));
}

async function leerCuenta(valkey: Valkey, login: string): Promise<Cuenta | null> {
  const h = await valkey.hgetall(K.usuario(login));
  if (!h.login || !ROLES.includes(h.rol as Rol)) return null;
  return { login: h.login, rol: h.rol as Rol, nombre: h.nombre, ...(h.cedula ? { cedula: h.cedula } : {}) };
}

export type ResultadoEntrar = { ok: true; token: string; cuenta: Cuenta } | { ok: false; motivo: 'no-coincide' | 'demasiados-intentos' };

export async function entrar(valkey: Valkey, usuario: string, contrasena: string): Promise<ResultadoEntrar> {
  const login = normalizarLogin(usuario);
  const intentos = Number(await valkey.get(K.intentos(login)) ?? 0);
  if (intentos >= MAX_INTENTOS) return { ok: false, motivo: 'demasiados-intentos' };
  const hash = await valkey.hget(K.usuario(login), 'hash');
  const cuenta = hash && coincide(contrasena, hash) ? await leerCuenta(valkey, login) : null;
  if (!cuenta) {
    await valkey.multi().incr(K.intentos(login)).expire(K.intentos(login), VENTANA_INTENTOS_S).exec();
    return { ok: false, motivo: 'no-coincide' };
  }
  await valkey.del(K.intentos(login));
  const token = randomBytes(32).toString('base64url');
  await valkey.set(llaveSesion(token), login, 'EX', DIAS_SESION * 86400);
  return { ok: true, token, cuenta };
}

/** La cuenta del token, o null. Renueva el vencimiento con cada uso. */
export async function cuentaDeToken(valkey: Valkey, token: string): Promise<Cuenta | null> {
  const llave = llaveSesion(token);
  const login = await valkey.get(llave);
  if (!login) return null;
  const cuenta = await leerCuenta(valkey, login);
  if (!cuenta) { await valkey.del(llave); return null; }
  await valkey.expire(llave, DIAS_SESION * 86400);
  return cuenta;
}

export async function salir(valkey: Valkey, token: string) {
  await valkey.del(llaveSesion(token));
}
