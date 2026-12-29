// Archiva la bitácora vieja: la saca de Valkey a un archivo cifrado con age y solo entonces la borra.
// Se corre en el servidor (o donde esté el Valkey). Sin BITACORA_ARCHIVAR_DIAS no hace nada.
//
//   pnpm bitacora archivar            escribe el archivo cifrado y su manifiesto, y borra de Valkey lo archivado
//   pnpm bitacora archivar --sin-borrar   solo el archivo: para copiarlo a otro lado antes de borrar
//   pnpm bitacora borrar              borra lo que ya está en archivos comprobados (termina uno que se cortó)
//   pnpm bitacora pendientes          los archivos que todavía no se borran de Valkey
//   pnpm bitacora verificar --llave ARCHIVO   con la llave privada, fuera del servidor: abre cada archivo
//                                             de la carpeta y lo compara con su manifiesto
//
//   BITACORA_ARCHIVAR_DIAS   cuántos días se quedan en Valkey. Vacía: no se archiva nada.
//   RESPALDO_LLAVE_PUBLICA   la misma llave pública de age de los respaldos. Obligatoria para archivar.
//   BITACORA_ARCHIVO_DIR     dónde quedan los archivos (por defecto archivo-bitacora).
//   VALKEY_URL               a qué Valkey (por defecto redis://localhost:6379).
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import Valkey from 'iovalkey';
import { archivar, borrarArchivado, pendientes, verificarConLlave, type Manifiesto } from '../src/archivado';

const [accion, ...resto] = process.argv.slice(2);
const carpeta = process.env.BITACORA_ARCHIVO_DIR || 'archivo-bitacora', age = process.env.AGE || 'age';
const falla = (texto: string): never => { console.error(`bitacora: ${texto}`); process.exit(1); };
const opcion = (nombre: string) => { const i = resto.indexOf(`--${nombre}`); return i < 0 ? undefined : resto[i + 1]; };

if (accion === 'verificar') {
  const llave = opcion('llave') ?? falla('uso: pnpm bitacora verificar --llave ARCHIVO');
  let mal = 0;
  for (const n of (await readdir(carpeta)).filter((x) => x.endsWith('.jsonl.age.json')).sort()) {
    const m = JSON.parse(await readFile(join(carpeta, n), 'utf8')) as Manifiesto;
    try { console.log(`${m.archivo}: ${await verificarConLlave(carpeta, m, [age, '-d', '-i', llave])} renglones, completo`); } catch (e) { mal++; console.error(`${m.archivo}: ${(e as Error).message}`); }
  }
  process.exit(mal ? 1 : 0);
}
if (!['archivar', 'borrar', 'pendientes'].includes(accion ?? '')) { console.error('Uso: pnpm bitacora archivar [--sin-borrar] | borrar | pendientes | verificar --llave ARCHIVO'); process.exit(2); }

const dias = process.env.BITACORA_ARCHIVAR_DIAS ?? '', llave = process.env.RESPALDO_LLAVE_PUBLICA ?? '';
if (accion === 'archivar') {
  if (!dias) { console.log('BITACORA_ARCHIVAR_DIAS no está puesta: la bitácora se queda completa en Valkey. No se hizo nada.'); process.exit(0); }
  if (!/^[1-9]\d*$/.test(dias)) falla('BITACORA_ARCHIVAR_DIAS tiene que ser un número de días, de 1 en adelante');
  if (!/^age1[0-9a-z]+$/.test(llave)) falla('falta RESPALDO_LLAVE_PUBLICA (age1…): sin ella no se archiva ni se borra nada');
}
let antes = { borrados: 0, archivos: 0 };
const db = new Valkey(process.env.VALKEY_URL ?? 'redis://localhost:6379');
try {
  if (accion === 'pendientes') for (const m of await pendientes(carpeta)) console.log(join(carpeta, m.archivo));
  if (accion === 'archivar') {
    // Lo que se cortó la vez anterior va primero: su archivo ya está comprobado.
    if (!resto.includes('--sin-borrar')) antes = await borrarArchivado(db, { carpeta });
    if ((await pendientes(carpeta)).length) falla('hay archivos sin borrar de Valkey: corre «pnpm bitacora borrar» cuando ya estén copiados');
    const m = await archivar(db, Number(dias), { carpeta, cifrador: [age, '-r', llave] });
    console.log(m ? `${join(carpeta, m.archivo)}: ${m.renglones} renglones anteriores al ${m.antesDe}` : `No hay bitácora de hace más de ${dias} días.`);
  }
  if (accion === 'borrar' || (accion === 'archivar' && !resto.includes('--sin-borrar'))) {
    const r = await borrarArchivado(db, { carpeta });
    console.log(`Se borraron de Valkey ${r.borrados + antes.borrados} renglones que ya están en ${r.archivos + antes.archivos} archivo(s). Quedan ${await db.xlen('eventos')}.`);
  }
} catch (e) { falla((e as Error).message); } finally { db.disconnect(); }
