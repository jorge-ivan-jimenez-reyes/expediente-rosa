// Cifrado en reposo de los campos sensibles (nota del estudio y consentimiento).
// AES-256-GCM con llave de 32 bytes en CLAVE_DATOS (base64). Sin llave, avisa y
// guarda en claro para que la demo corra local sin configurar nada. En producción
// (NODE_ENV=production) sin llave la API se niega a arrancar.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const PREFIJO = 'enc:v1:';

function cargarLlave(): Buffer | null {
  const b64 = process.env.CLAVE_DATOS;
  if (!b64) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('CLAVE_DATOS no está definida: en producción la API no arranca sin cifrado. Ver docs/despliegue.md.');
    }
    console.warn('[cifrado] CLAVE_DATOS no está definida: nota y consentimiento se guardan en claro.');
    return null;
  }
  const llave = Buffer.from(b64, 'base64');
  if (llave.length !== 32) throw new Error(`CLAVE_DATOS debe ser 32 bytes en base64 (trae ${llave.length}).`);
  return llave;
}

let llave: Buffer | null | undefined;
const obtenerLlave = () => (llave === undefined ? (llave = cargarLlave()) : llave);

export const cifradoActivo = () => obtenerLlave() !== null;

export function cifrar(texto: string): string {
  const k = obtenerLlave();
  return k ? sellar(Buffer.from(texto, 'utf8'), k) : texto;
}
/** Como `cifrar`, para bytes que no son texto (una firma comprimida). Sin llave no hay dónde guardarlos: null. */
export function cifrarBytes(bytes: Buffer): string | null {
  const k = obtenerLlave();
  return k ? sellar(bytes, k) : null;
}
function sellar(claro: Buffer, k: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', k, iv);
  const datos = Buffer.concat([c.update(claro), c.final()]);
  return `${PREFIJO}${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${datos.toString('base64')}`;
}

export const NO_SE_PUDO_DESCIFRAR = '[no se pudo descifrar: revisa CLAVE_DATOS]';

// Acepta texto en claro (datos de antes de activar la llave) y lo devuelve igual.
// null si está cifrado y la llave actual no lo abre.
function abrir(valor: string): string | null {
  if (!valor.startsWith(PREFIJO)) return valor;
  const k = obtenerLlave();
  if (!k) return null;
  const claro = conLlave(valor, k);
  if (claro === null) console.error('[cifrado] un valor no se pudo descifrar con la CLAVE_DATOS actual');
  return claro?.toString('utf8') ?? null;
}
/** Los bytes de un valor cifrado, sin suponer que son texto. null si no está cifrado o la llave actual no lo abre. */
export function abrirBytes(valor: string): Buffer | null {
  const k = obtenerLlave();
  return k && valor.startsWith(PREFIJO) ? conLlave(valor, k) : null;
}
function conLlave(valor: string, k: Buffer): Buffer | null {
  try {
    const [iv, tag, datos] = valor.slice(PREFIJO.length).split(':');
    const d = createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(datos, 'base64')), d.final()]);
  } catch {
    return null;
  }
}

/** Los valores cifrados que haya dentro de un texto, también si son parte de un JSON. Con la forma exacta: alguien puede escribir el prefijo en un campo. */
export const cifradosEn = (texto: string) => texto.match(new RegExp(`${PREFIJO}[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]*={0,2}`, 'g')) ?? [];
/** Como `sePuedeDescifrar`, sin anotar cada uno en el log. */
export const seAbre = (valor: string) => { const k = obtenerLlave(); return !!k && conLlave(valor, k) !== null; };

export const sePuedeDescifrar = (valor: string) => abrir(valor) !== null;

// Para mostrar, nunca para volver a guardar: con una llave equivocada devuelve un aviso en vez de
// lanzar, porque un solo registro no debe tumbar /pacientes.
export const descifrar = (valor: string) => abrir(valor) ?? NO_SE_PUDO_DESCIFRAR;

export const estaCifrado = (valor: string) => valor.startsWith(PREFIJO);

// Huella para saber si dos contenidos son iguales sin guardar ninguno. Lleva la llave
// para que, con la base en la mano, no se pueda adivinar una nota probando textos.
export const huellaDe = (texto: string) =>
  createHmac('sha256', obtenerLlave() ?? 'sin-llave').update(`huella:${texto}`).digest('base64url').slice(0, 22);

// Para pruebas: obliga a releer CLAVE_DATOS.
export function reiniciarLlave() { llave = undefined; }
