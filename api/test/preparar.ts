// Se carga antes que cada archivo de pruebas.
import { vi } from 'vitest';

// Las pruebas hacen FLUSHDB, también al fallar. La base 0 es la de la demo y la de cualquier
// despliegue: si una URL de pruebas apunta ahí, el archivo ni siquiera empieza.
for (const [nombre, url] of Object.entries(process.env)) {
  if (!/^VALKEY_(URL_TEST|BUNDLE_URL)/.test(nombre) || !url) continue;
  if (!/^rediss?:\/\/[^/?#]+\/([1-9]|1[0-5])$/.test(url)) throw new Error(`${nombre} tiene que terminar en /1 a /15: las pruebas borran esa base`);
}

// Corre la suite con otra fecha, para cazar pruebas que caducan:
//   RELOJ=2028-01-01T12:00:00Z pnpm test
if (process.env.RELOJ) vi.setSystemTime(new Date(process.env.RELOJ));
