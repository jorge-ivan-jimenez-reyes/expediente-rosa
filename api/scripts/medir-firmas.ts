// Cuánto ocupa una firma en Valkey sin comprimir y comprimida. Datos ficticios, los mismos trazos que
// `pnpm carga:generar`; no necesita Valkey.
//
//   pnpm carga:firmas [cuántas]     (por defecto 2,000)
import { randomBytes } from 'node:crypto';
import { fabrica } from './generar';

process.env.CLAVE_DATOS ??= randomBytes(32).toString('base64');
const { sellarFirma, abrirFirma } = await import('../src/firmas');

const total = Number(process.argv[2] ?? 2000), f = fabrica(1, total);
let antes = 0, despues = 0, ms = 0;
for (let i = 0; i < total; i++) {
  const firma = f.firma(), t = performance.now(), comprimida = sellarFirma(firma, true);
  ms += performance.now() - t;
  if (JSON.stringify(abrirFirma(comprimida)) !== JSON.stringify(firma)) throw new Error('una firma no volvió igual');
  antes += sellarFirma(firma, false).length;
  despues += comprimida.length;
}
const n = (x: number) => Math.round(x).toLocaleString('es-MX');
console.log(`${n(total)} firmas ficticias. Sin comprimir: ${n(antes / total)} caracteres cada una. Comprimida: ${n(despues / total)} (${Math.round(100 - (100 * despues) / antes)}% menos). Comprimir y cifrar: ${(ms / total).toFixed(2)} ms cada una.`);
