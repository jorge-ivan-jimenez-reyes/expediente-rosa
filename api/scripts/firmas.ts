// Las firmas del consentimiento se pueden guardar comprimidas (FIRMAS_COMPRIMIDAS=1 en la API). Esto dice
// cuántas hay de cada formato y las pasa de uno a otro. Se corre en el servidor, con la API andando:
//
//   pnpm firmas estado          cuántas hay comprimidas y sin comprimir, y cuánto ocupan. Solo lee.
//   pnpm firmas descomprimir    el camino de regreso: deja todas sin comprimir, como las lee una versión
//                               anterior de la API. Antes apaga FIRMAS_COMPRIMIDAS, o la API sigue
//                               escribiendo comprimidas.
//   pnpm firmas comprimir       comprime las que ya estaban guardadas. Solo cuando ninguna API anterior
//                               vaya a leer esta base.
//
// VALKEY_URL dice a qué Valkey (por defecto redis://localhost:6379) y CLAVE_DATOS tiene que ser la de la base.
// Se puede cortar y repetir: cada firma se cambia sola, y solo si sigue como se leyó.
import Valkey from 'iovalkey';
import { reescribirFirmas } from '../src/firmas';

const DESTINO = { estado: undefined, descomprimir: 'sin-comprimir', comprimir: 'comprimida' } as const;
const accion = process.argv[2] as keyof typeof DESTINO;
if (!(accion in DESTINO)) { console.error('Uso: pnpm firmas estado | descomprimir | comprimir'); process.exit(2); }
if (accion === 'descomprimir' && process.env.FIRMAS_COMPRIMIDAS === '1') console.error('Aviso: FIRMAS_COMPRIMIDAS=1 sigue encendido. Si la API corre así, vuelve a escribir comprimidas: apágalo y repite.');

const valkey = new Valkey(process.env.VALKEY_URL ?? 'redis://localhost:6379');
try {
  const c = await reescribirFirmas(valkey, DESTINO[accion]);
  const n = (x: number) => x.toLocaleString('es-MX');
  console.log(`${accion === 'estado' ? 'Hay' : 'Había'}: ${n(c.comprimidas)} comprimidas (${n(c.caracteresComprimidas)} caracteres) y ${n(c.sinComprimir)} sin comprimir (${n(c.caracteresSinComprimir)} caracteres).`);
  if (accion !== 'estado') console.log(`Reescritas: ${n(c.cambiadas)}.`);
  if (c.sinAbrir) {
    console.log(`${n(c.sinAbrir)} no se pudieron leer (otra CLAVE_DATOS, dañadas o no son un consentimiento) y no se tocaron:`);
    for (const llave of c.llavesSinAbrir.slice(0, 100)) console.log(`  ${llave}`);
    if (c.sinAbrir > 100) console.log(`  y ${n(c.sinAbrir - 100)} más.`);
  }
  if (c.movidas) console.log(`${n(c.movidas)} cambiaron mientras se leían: vuelve a correr el comando.`);
  if (c.sinAbrir || c.movidas) process.exitCode = 1;
} finally {
  valkey.disconnect();
}
