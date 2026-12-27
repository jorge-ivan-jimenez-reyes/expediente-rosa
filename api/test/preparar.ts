// Se carga antes que cada archivo de pruebas.
import { readFileSync } from 'node:fs';
import { expect, vi } from 'vitest';

// Las pruebas hacen FLUSHDB, también al fallar. La base 0 es la de la demo y la de cualquier
// despliegue: si una URL de pruebas apunta ahí, el archivo ni siquiera empieza.
for (const [nombre, url] of Object.entries(process.env)) {
  if (!/^VALKEY_(URL_TEST|BUNDLE_URL)/.test(nombre) || !url) continue;
  if (!/^rediss?:\/\/[^/?#]+\/([1-9]|1[0-5])$/.test(url)) throw new Error(`${nombre} tiene que terminar en /1 a /15: las pruebas borran esa base`);
}

// Sin Valkey, cada prueba esperaría sus reintentos: minutos para acabar diciendo que no hay conexión. Se
// pregunta antes, solo en los archivos que vacían su base; los demás corren sin él, y el de búsqueda ya avisa.
const fuente = readFileSync(expect.getState().testPath!, 'utf8');
if (/VALKEY_URL_TEST/.test(fuente) && /\.flushdb\(\)/.test(fuente)) {
  const propia = /process\.env\.(VALKEY_URL_TEST_\w+)/.exec(fuente)?.[1];
  const url = (propia && process.env[propia]) || process.env.VALKEY_URL_TEST || 'redis://localhost:6379';
  const { default: Valkey } = await import('iovalkey');
  const valkey = new Valkey(url, { lazyConnect: true, connectTimeout: 800, commandTimeout: 5000, retryStrategy: () => null, maxRetriesPerRequest: 0 });
  let causa = '';
  valkey.on('error', (e) => { causa ||= e.message; });
  try {
    await valkey.connect();
    await valkey.ping();
  } catch (e) {
    const { host } = new URL(url); // sin la contraseña, si la trae
    throw new Error(`No hay Valkey en ${host} (${causa || (e as Error).message}). Levántalo, o pon VALKEY_URL_TEST=redis://host:puerto/15; ver «Pruebas» en README.md.`);
  } finally {
    valkey.disconnect();
  }
}

// Corre la suite con otra fecha, para cazar pruebas que caducan:
//   RELOJ=2028-01-01T12:00:00Z pnpm test
if (process.env.RELOJ) vi.setSystemTime(new Date(process.env.RELOJ));
