// Archiva la bitácora vieja: la saca de Valkey a un archivo cifrado con age y solo entonces la borra.
// Se corre en el servidor (o donde esté el Valkey). Sin BITACORA_ARCHIVAR_DIAS no hace nada.
//
//   pnpm bitacora archivar            escribe el archivo cifrado y su manifiesto, y borra de Valkey lo archivado
//   pnpm bitacora archivar --sin-borrar   solo el archivo: para copiarlo a otro lado antes de borrar
//   pnpm bitacora borrar              borra lo que ya está en archivos comprobados (termina uno que se cortó)
//   pnpm bitacora borrar ARCHIVO…     solo lo de esos archivos: quien los copia a otro lado pasa los que copió y confirmó
//   pnpm bitacora pendientes          los archivos que todavía no se borran de Valkey
//   pnpm bitacora apartar ARCHIVO     un pendiente que ya no coincide con la bitácora deja de contar; no borra
//                                     nada, y lo que sigue en Valkey se archiva otra vez en la corrida siguiente
//   pnpm bitacora archivar --bitacora-entera   archiva aunque el corte quede después del último renglón escrito.
//                                     Sin esto los días se cuentan desde ese último renglón y nunca se va todo.
//   pnpm bitacora archivar --reloj-revisado    sigue aunque el reloj del proceso y el de Valkey difieran más de un día,
//                                     o aunque desde la corrida anterior hayan pasado más de 8 días. Antes revisa la fecha.
//   pnpm bitacora verificar --llave ARCHIVO   con la llave privada, fuera del servidor: abre cada archivo
//                                             de la carpeta y lo compara con su manifiesto. El servidor no
//                                             tiene esa llave y no descifra: solo esto prueba que se abren.
//
// Solo corre una a la vez: si otra corrida está archivando o borrando, esta se niega y no hace nada.
//
//   BITACORA_ARCHIVAR_DIAS   cuántos días se quedan en Valkey. Vacía: no se archiva nada.
//   RESPALDO_LLAVE_PUBLICA   la misma llave pública de age de los respaldos. Obligatoria para archivar.
//   BITACORA_ARCHIVO_DIR     dónde quedan los archivos (por defecto archivo-bitacora).
//   VALKEY_URL               a qué Valkey (por defecto redis://localhost:6379).
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import Valkey from 'iovalkey';
import { apartar, archivar, borrarArchivado, RelojDudoso, pendientes, verificarConLlave, type Manifiesto } from '../src/archivado';

const [accion, ...resto] = process.argv.slice(2);
const carpeta = process.env.BITACORA_ARCHIVO_DIR || 'archivo-bitacora', age = process.env.AGE || 'age';
const falla = (texto: string): never => { console.error(`bitacora: ${texto}`); process.exit(1); };
const opcion = (nombre: string) => { const i = resto.indexOf(`--${nombre}`); return i < 0 ? undefined : resto[i + 1]; };

if (accion === 'verificar') {
  const llave = opcion('llave') ?? falla('uso: pnpm bitacora verificar --llave ARCHIVO');
  let mal = 0;
  for (const n of (await readdir(carpeta)).filter((x) => /\.jsonl\.age\.json(\.apartado)?$/.test(x)).sort()) {
    const m = JSON.parse(await readFile(join(carpeta, n), 'utf8')) as Manifiesto;
    try { console.log(`${m.archivo}: ${await verificarConLlave(carpeta, m, [age, '-d', '-i', llave])} renglones, completo`); } catch (e) { mal++; console.error(`${m.archivo}: ${(e as Error).message}`); }
  }
  process.exit(mal ? 1 : 0);
}
if (!['archivar', 'borrar', 'pendientes', 'apartar'].includes(accion ?? '')) { console.error('Uso: pnpm bitacora archivar [--sin-borrar] [--bitacora-entera] [--reloj-revisado] | borrar [ARCHIVO…] | pendientes | apartar ARCHIVO | verificar --llave ARCHIVO'); process.exit(2); }
if (accion === 'apartar' && !resto[0]) falla('uso: pnpm bitacora apartar ARCHIVO (el nombre que da «pnpm bitacora pendientes»)');

const dias = process.env.BITACORA_ARCHIVAR_DIAS ?? '', llave = process.env.RESPALDO_LLAVE_PUBLICA ?? '';
if (accion === 'archivar') {
  if (!dias) { console.log('BITACORA_ARCHIVAR_DIAS no está puesta: la bitácora se queda completa en Valkey. No se hizo nada.'); process.exit(0); }
  if (!/^[1-9]\d*$/.test(dias)) falla('BITACORA_ARCHIVAR_DIAS tiene que ser un número de días, de 1 en adelante');
  if (!/^age1[0-9a-z]+$/.test(llave)) falla('falta RESPALDO_LLAVE_PUBLICA (age1…): sin ella no se archiva ni se borra nada');
}
let antes = { borrados: 0, archivos: 0 };
const db = new Valkey(process.env.VALKEY_URL ?? 'redis://localhost:6379');
try {
  if (accion === 'apartar') {
    const donde = await apartar(db, { carpeta }, resto[0]!.split('/').pop()!);
    console.log(`Apartado: ${donde}. No se borró nada. Conserva el archivo: puede ser la única copia de lo que ya se había borrado. Lo que sigue en Valkey se archiva otra vez en la próxima corrida.`);
  }
  if (accion === 'pendientes') for (const m of await pendientes(carpeta)) console.log(join(carpeta, m.archivo));
  if (accion === 'archivar') {
    // Lo que se cortó la vez anterior va primero: su archivo ya está comprobado.
    if (!resto.includes('--sin-borrar')) antes = await borrarArchivado(db, { carpeta });
    if ((await pendientes(carpeta)).length) falla('hay archivos sin borrar de Valkey: corre «pnpm bitacora borrar» cuando ya estén copiados');
    const m = await archivar(db, Number(dias), { carpeta, cifrador: [age, '-r', llave], bitacoraEntera: resto.includes('--bitacora-entera'), relojRevisado: resto.includes('--reloj-revisado'), aviso: (t) => console.log(t) });
    console.log(m ? `${join(carpeta, m.archivo)}: ${m.renglones} renglones anteriores al ${m.antesDe}` : `No había nada que archivar: no hay bitácora de hace más de ${dias} días.`);
  }
  if (accion === 'borrar' || (accion === 'archivar' && !resto.includes('--sin-borrar'))) {
    // Con nombres, solo esos: lo que otra corrida haya archivado entre tanto no se toca.
    const solo = accion === 'borrar' && resto.length ? resto.map((x) => x.split('/').pop()!) : undefined;
    const r = await borrarArchivado(db, { carpeta, solo });
    console.log(`Se borraron de Valkey ${r.borrados + antes.borrados} renglones que ya están en ${r.archivos + antes.archivos} archivo(s). Quedan ${await db.xlen('eventos')}.`);
  }
} catch (e) {
  falla((e as Error).message + (e instanceof RelojDudoso ? '. Revisa la fecha de la máquina y la del Valkey; si son correctas, repite con --reloj-revisado' : ''));
} finally { db.disconnect(); }
