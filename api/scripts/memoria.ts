// Cuánta memoria ocupa cada tipo de llave y si la base cabe en el `maxmemory` de producción:
// VALKEY_MAXMEMORY (512mb, 1gb) si viene; si no, el de despliegue/valkey.conf.
//   VALKEY_URL=redis://127.0.0.1:6418 pnpm carga:memoria
// Solo lee. La cuenta es lineal, con lo que ocupa hoy cada paciente: firmas, reintentos y bitácora crecen por su lado.
import { readFileSync } from 'node:fs';
import Valkey from 'iovalkey';

if (!process.env.VALKEY_URL) { console.error('Falta VALKEY_URL.'); process.exit(2); }
const db = new Valkey(process.env.VALKEY_URL), MB = 1024 * 1024;
/** paciente:<uuid>:visitas → paciente:…:visitas */
const familia = (k: string) => k.replace(/[0-9a-f]{8}-[0-9a-f-]{27}(\|[0-9a-f-]{36})?/g, '…').replace(/^(bloque:[\w-]+|jornada|pacientes:comunidad|sesion|dispositivo):(?!…).*/, '$1:…');
const por = new Map<string, { n: number; bytes: number }>();
for (let c = '0', i = 0; i === 0 || c !== '0'; i++) {
  const [sigue, llaves] = await db.scan(c, 'COUNT', 1000);
  c = sigue;
  const p = db.pipeline();
  for (const k of llaves) p.call('MEMORY', 'USAGE', k, 'SAMPLES', '200');
  for (const [j, [e, b]] of (await p.exec())!.entries()) {
    if (e) throw e;
    const f = familia(llaves[j]), x = por.get(f) ?? { n: 0, bytes: 0 };
    por.set(f, { n: x.n + 1, bytes: x.bytes + Number(b ?? 0) });
  }
}
const info = await db.info('memory'), dato = (k: string) => Number(new RegExp(`^${k}:([\\d.]+)`, 'm').exec(info)![1]);
const usada = dato('used_memory'), pacientes = await db.scard('pacientes');
for (const [f, { n, bytes }] of [...por].sort((a, b) => b[1].bytes - a[1].bytes)) if (bytes > 0.2 * MB) console.log([f.padEnd(36), String(n).padStart(7), `${(bytes / MB).toFixed(1).padStart(7)} MB`, `${Math.round(bytes / n)} B`].join('\t'));
const ajuste = process.env.VALKEY_MAXMEMORY, partes = /^maxmemory (\d+)(mb|gb)$/m.exec(ajuste ? `maxmemory ${ajuste}` : readFileSync(new URL('../../despliegue/valkey.conf', import.meta.url), 'utf8'));
if (!partes) { console.error(ajuste ? `VALKEY_MAXMEMORY (${ajuste}) se escribe como 512mb o 1gb.` : 'despliegue/valkey.conf no trae un maxmemory en mb o gb.'); process.exit(2); }
const [, cifra, unidad] = partes;
const tope = Number(cifra) * (unidad === 'gb' ? 1024 : 1);
console.log(`\nTotal ${(usada / MB).toFixed(0)} MB (RSS ${(dato('used_memory_rss') / MB).toFixed(0)}) · ${pacientes} pacientes, ${Math.round(usada / pacientes)} B cada una · tope de producción ${tope} MB: ${usada / MB < tope ? `cabe, al ${Math.round((usada / MB / tope) * 100)}%` : 'NO CABE'}`);
// El tope no es la meta: al pasar del 75% ya hay que hacer algo (docs/despliegue.md).
for (const mb of new Set([tope, 1024])) console.log(`Con maxmemory ${mb} MB: ${Math.floor((mb * MB * 0.75) / (usada / pacientes)).toLocaleString('es-MX')} pacientes al 75%, ${Math.floor((mb * MB) / (usada / pacientes)).toLocaleString('es-MX')} con la memoria agotada`);
await db.quit();
