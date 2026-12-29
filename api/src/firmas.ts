// La firma del consentimiento es lo que más pesa en Valkey. Se puede guardar comprimida antes de cifrarla.
// Hay dos formatos y esta versión lee los dos:
//   sin comprimir  el JSON de la firma, cifrado (o en claro si no hay CLAVE_DATOS). Es el de siempre.
//   comprimida     los bytes `z1:` y el JSON pasado por deflate, cifrado. Un JSON nunca empieza con `z`.
// Escribir comprimida va detrás de FIRMAS_COMPRIMIDAS=1, apagado por omisión: una API anterior a esta no
// las sabe leer, así que primero se despliega la lectura y después se enciende la escritura. Para regresar
// a una versión anterior, `reescribirFirmas(valkey, 'sin-comprimir')` las deja como antes.
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type Valkey from 'iovalkey';
import { abrirBytes, cifrar, cifrarBytes, estaCifrado } from './cifrado';

const MARCA = Buffer.from('z1:');
// Una firma de 5,000 puntos pesa unos 240 KB. Lo que diga ser más grande no es una firma.
const TOPE = 2 * 1024 * 1024;

export const escribeComprimidas = () => process.env.FIRMAS_COMPRIMIDAS === '1';

/** La firma como se guarda. Sin CLAVE_DATOS (demo local) va en claro y sin comprimir, pida lo que pida el ajuste. */
export const sellarFirma = (firma: unknown, comprimida = escribeComprimidas()) => sellarTexto(JSON.stringify(firma), comprimida);

const sellarTexto = (texto: string, comprimida: boolean) => (comprimida && sellarBytes(Buffer.from(texto, 'utf8'), true)) || cifrar(texto);
/** Los bytes tal cual, sin leerlos como JSON ni como texto: al abrirlos vuelven idénticos. null sin CLAVE_DATOS. */
const sellarBytes = (bytes: Buffer, comprimida: boolean) => cifrarBytes(comprimida ? Buffer.concat([MARCA, deflateRawSync(bytes, { level: 9 })]) : bytes);

type Leida = { bytes: Buffer; comprimida: boolean };
/** Lo guardado, sin interpretarlo. null: está cifrado y la CLAVE_DATOS de ahora no lo abre, o lo comprimido está dañado. */
function leer(guardado: string): Leida | null {
  if (!estaCifrado(guardado)) return { bytes: Buffer.from(guardado, 'utf8'), comprimida: false };
  const bytes = abrirBytes(guardado);
  if (!bytes) return null;
  if (!bytes.subarray(0, MARCA.length).equals(MARCA)) return { bytes, comprimida: false };
  try {
    return { bytes: inflateRawSync(bytes.subarray(MARCA.length), { maxOutputLength: TOPE }), comprimida: true };
  } catch {
    return null;
  }
}

/** La firma guardada en cualquiera de los dos formatos. null si no se puede abrir: una sola no tumba la lista. */
export function abrirFirma(guardado: string): unknown {
  const leida = leer(guardado);
  if (leida) return JSON.parse(leida.bytes.toString('utf8'));
  console.error('[firmas] una firma no se pudo abrir con la CLAVE_DATOS actual');
  return null;
}

/** El texto de la firma como se guardó, sin leerlo como JSON. null si no se puede abrir. */
export const textoDeFirma = (guardado: string) => leer(guardado)?.bytes.toString('utf8') ?? null;

export const firmaComprimida = (guardado: string) => leer(guardado)?.comprimida === true;

// Solo cambia la firma si sigue siendo la que se leyó: la API puede estar reponiendo una al mismo tiempo.
const SCRIPT_CAMBIAR = `
if redis.call('HGET', KEYS[1], 'firma') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'firma', ARGV[2])
return 1`;

export type CuentaFirmas = {
  comprimidas: number; sinComprimir: number;
  /** Caracteres que ocupan en Valkey las de cada formato, como estaban al leerlas. */
  caracteresComprimidas: number; caracteresSinComprimir: number;
  /** Cifradas con otra CLAVE_DATOS, dañadas o que no se pudieron leer: no se tocan. */
  sinAbrir: number;
  /** Las llaves de esas, sin su contenido, para ir a verlas. */
  llavesSinAbrir: string[];
  cambiadas: number;
  /** Cambiaron mientras se leían: vuelve a correr el comando. */
  movidas: number;
};

/**
 * Recorre todas las firmas guardadas. Sin `destino` solo cuenta. Con él, vuelve a escribir en ese formato las
 * que estén en el otro, de una en una y sin perder ninguna: se puede cortar y repetir. El texto de la firma
 * no se interpreta: queda byte por byte como estaba. Una que no se puede leer se cuenta y sigue con las demás.
 */
export async function reescribirFirmas(valkey: Valkey, destino?: 'comprimida' | 'sin-comprimir'): Promise<CuentaFirmas> {
  const c: CuentaFirmas = { comprimidas: 0, sinComprimir: 0, caracteresComprimidas: 0, caracteresSinComprimir: 0, sinAbrir: 0, llavesSinAbrir: [], cambiadas: 0, movidas: 0 };
  const sinAbrir = (llave: string) => { c.sinAbrir++; c.llavesSinAbrir.push(llave); };
  // SCAN puede dar la misma llave dos veces: la segunda vería la firma ya cambiada.
  const vistas = new Set<string>();
  let cursor = '0';
  do {
    const [sigue, encontradas] = await valkey.scan(cursor, 'MATCH', 'consentimiento:*', 'COUNT', 1000);
    cursor = sigue;
    const llaves = encontradas.filter((k) => !vistas.has(k) && !!vistas.add(k));
    if (!llaves.length) continue;
    const lote = valkey.pipeline();
    for (const k of llaves) lote.hget(k, 'firma');
    const firmas = await lote.exec() ?? [];
    for (const [i, llave] of llaves.entries()) {
      const [error, guardada] = (firmas[i] ?? [new Error('sin respuesta'), null]) as [Error | null, string | null];
      if (error) { sinAbrir(llave); continue; } // no es un consentimiento: otra cosa con ese nombre
      if (!guardada) continue;
      const leida = leer(guardada);
      if (!leida) { sinAbrir(llave); continue; }
      if (leida.comprimida) { c.comprimidas++; c.caracteresComprimidas += guardada.length; } else { c.sinComprimir++; c.caracteresSinComprimir += guardada.length; }
      // En claro se queda en claro: no hay llave con qué cifrar lo comprimido.
      if (!destino || leida.comprimida === (destino === 'comprimida') || !estaCifrado(guardada)) continue;
      const nueva = sellarBytes(leida.bytes, destino === 'comprimida');
      // Antes de cambiarla: lo nuevo tiene que abrir y traer exactamente los mismos bytes.
      if (!nueva || leer(nueva)?.bytes.equals(leida.bytes) !== true) { sinAbrir(llave); continue; }
      if (await valkey.eval(SCRIPT_CAMBIAR, 1, llave, guardada, nueva) === 1) c.cambiadas++; else c.movidas++;
    }
  } while (cursor !== '0');
  return c;
}
