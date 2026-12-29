// La bitácora por paciente y su archivado.
//
// Índice: `bitacora:paciente:<id>` es un sorted set con los ids de sus renglones en el stream
// `eventos` (puntaje = milisegundos del id). Se llena en el mismo script que escribe el renglón.
//
// Archivado: saca de Valkey los renglones más viejos que N días a un archivo cifrado con age.
// La bitácora es evidencia, así que el orden no se negocia:
//   1. Se escribe el archivo cifrado y se comprueba.
//   2. Se escribe el manifiesto junto al archivo. Sin manifiesto no se borra nada.
//   3. Se borra por bloques. Antes de cada bloque se vuelve a leer de Valkey y se compara con la
//      huella que quedó en el manifiesto: solo se borra lo que es idéntico a lo archivado.
// Si se corta en cualquier punto, volver a correrlo termina lo pendiente o no hace nada.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import type Valkey from 'iovalkey';

export const EVENTOS = 'eventos';
export const bitacoraDe = (pacienteId: string) => `bitacora:paciente:${pacienteId}`;
/** Hasta qué renglón llegó el índice la última vez que arrancó la API. Como `migracion:*`, no cuenta como dato. */
export const MARCA_INDICE = 'migracion:bitacora-paciente-v1';

const sha256 = (x: string | Buffer) => createHash('sha256').update(x).digest('hex');
const sha1 = (x: string) => createHash('sha1').update(x).digest('hex');
type Fila = [id: string, campos: string[]];
/** Un renglón del archivo: el id del stream y sus campos tal como estaban, en orden. */
const linea = ([id, campos]: Fila) => `${JSON.stringify({ id, campos })}\n`;
/** Lo mismo que arma LUA_BORRAR con lo que encuentra: así el script solo borra lo que se acaba de comparar. */
const sello = (filas: Fila[]) => sha1(filas.map(([id, campos]) => `${[id, ...campos].join('\0')}\n`).join(''));

// --- Índice -------------------------------------------------------------------
// Los renglones de antes usaban a/b en vez de pacienteId/otraPacienteId.
const LUA_INDEXAR = `
local filas = redis.call('XRANGE', KEYS[1], '(' .. ARGV[1], '+', 'COUNT', ARGV[2])
local ultimo = ARGV[1]
for _, fila in ipairs(filas) do
  local id, c, t = fila[1], fila[2], {}
  for j = 1, #c, 2 do t[c[j]] = c[j + 1] end
  local ms = string.match(id, '^(%d+)')
  for _, p in ipairs({t.pacienteId or t.a or '', t.otraPacienteId or t.b or ''}) do
    if p ~= '' then redis.call('ZADD', KEYS[2] .. p, ms, id) end
  end
  ultimo = id
end
if #filas > 0 then redis.call('SET', KEYS[3], ultimo) end
return {ultimo, #filas}`;

/**
 * Pone en el índice lo que le falte, desde donde se quedó la vez anterior. Se puede repetir: un
 * renglón que ya está no se duplica. Corre en cada arranque, y por eso también recoge lo que haya
 * escrito una versión anterior de la API si se regresó a ella un tiempo.
 */
export async function indexarBitacora(db: Valkey, pagina = 1000) {
  let desde = (await db.get(MARCA_INDICE)) ?? '0-0', total = 0;
  for (;;) {
    const [ultimo, n] = (await db.eval(LUA_INDEXAR, 3, EVENTOS, bitacoraDe(''), MARCA_INDICE, desde, pagina)) as [string, number];
    total += n; desde = ultimo;
    if (n < pagina) break;
  }
  await db.set(MARCA_INDICE, desde);
  return total;
}

const partes = (id: string) => id.split('-').map(Number) as [number, number];
const masNuevoPrimero = (a: string, b: string) => { const [x, i] = partes(a), [y, j] = partes(b); return y - x || j - i; };
/** Los renglones de una paciente, del más nuevo al más viejo, sin recorrer la bitácora. */
export async function renglonesDe(db: Valkey, pacienteId: string, limite: number): Promise<Fila[]> {
  const llave = bitacoraDe(pacienteId);
  const ids = new Set(await db.zrevrange(llave, 0, limite - 1));
  if (ids.size === limite) {
    // Dentro del mismo milisegundo el sorted set ordena como texto (10 antes que 9): se traen todos los de ese instante.
    const corte = String(partes([...ids][ids.size - 1]!)[0]);
    for (const id of await db.zrangebyscore(llave, corte, corte)) ids.add(id);
  }
  const orden = [...ids].sort(masNuevoPrimero).slice(0, limite);
  if (!orden.length) return [];
  const lote = db.pipeline();
  for (const id of orden) lote.xrange(EVENTOS, id, id);
  const leidas = await lote.exec();
  if (!leidas) throw new Error('Valkey no contestó el lote');
  return leidas.flatMap(([error, filas]) => { if (error) throw error; return filas as Fila[]; });
}

// --- Archivado ----------------------------------------------------------------
type Bloque = { primero: string; ultimo: string; n: number; sha256: string };
export type Manifiesto = {
  version: 1; archivo: string; creado: string;
  /** Todo lo archivado es anterior a este instante. */
  antesDe: string;
  renglones: number; bytesClaro: number;
  /** Del contenido sin cifrar: quien tenga la llave privada lo comprueba con `age -d … | sha256sum`. */
  sha256Claro: string;
  /** Del archivo cifrado. */
  sha256: string;
  bloques: Bloque[];
  /** Cuándo se terminó de borrar de Valkey. Mientras falte, el archivado está pendiente. */
  borrado?: string;
};
export type Opciones = {
  carpeta: string;
  /** Con qué se cifra: lee claro por la entrada y escribe cifrado por la salida. */
  cifrador: string[];
  ahora?: () => number;
  porBloque?: number;
  /** Solo para las pruebas: corre antes de borrar cada bloque. */
  antesDeBloque?: (i: number) => void | Promise<void>;
};
export class ArchivoNoConfiable extends Error {}

const CABECERA = 'age-encryption.org/v1\n';
/** Lo menos que puede pesar un archivo de age con ese contenido: cabecera, nonce y 16 bytes por cada 64 KiB. */
const pesoMinimo = (bytesClaro: number) => bytesClaro + 16 * Math.max(1, Math.ceil(bytesClaro / 65536)) + 16 + CABECERA.length;
const huellaDeArchivo = async (ruta: string) => { const h = createHash('sha256'); for await (const t of createReadStream(ruta)) h.update(t as Buffer); return h.digest('hex'); };
const nombreDe = (ms: number) => `bitacora-${new Date(ms).toISOString().replace(/[-:]|\.\d+/g, '')}.jsonl.age`;
const rutaManifiesto = (carpeta: string, archivo: string) => join(carpeta, `${archivo}.json`);

async function escribirSeguro(ruta: string, texto: string) {
  const parcial = `${ruta}.parcial`, f = await open(parcial, 'w', 0o600);
  try { await f.writeFile(texto); await f.sync(); } finally { await f.close(); }
  await rename(parcial, ruta);
}

/** El servidor no tiene la llave privada: comprueba lo que sí puede. Con peso de menos, el archivo está cortado. */
async function comprobarArchivo(ruta: string, m: Pick<Manifiesto, 'bytesClaro' | 'sha256'>) {
  const { size } = await stat(ruta).catch(() => { throw new ArchivoNoConfiable(`falta ${ruta}`); });
  if (size < pesoMinimo(m.bytesClaro)) throw new ArchivoNoConfiable(`${ruta} pesa ${size} bytes y su contenido son ${m.bytesClaro}: está incompleto`);
  const f = await open(ruta, 'r');
  try {
    const { buffer } = await f.read(Buffer.alloc(CABECERA.length), 0, CABECERA.length, 0);
    if (buffer.toString() !== CABECERA) throw new ArchivoNoConfiable(`${ruta} no es un archivo de age`);
  } finally { await f.close(); }
  if (await huellaDeArchivo(ruta) !== m.sha256) throw new ArchivoNoConfiable(`${ruta} no es el que se escribió: su huella cambió`);
}

async function* pendientesEn(carpeta: string) {
  for (const n of (await readdir(carpeta).catch(() => [] as string[])).filter((x) => /^bitacora-[0-9TZ]+\.jsonl\.age\.json$/.test(x)).sort()) {
    const m = JSON.parse(await readFile(join(carpeta, n), 'utf8')) as Manifiesto;
    if (!m.borrado) yield m;
  }
}
/** Los archivados que ya tienen archivo y manifiesto pero todavía no se borran de Valkey. */
export async function pendientes(carpeta: string) { const out: Manifiesto[] = []; for await (const m of pendientesEn(carpeta)) out.push(m); return out; }

/**
 * Escribe el archivo cifrado con los renglones de hace más de `dias` días, lo comprueba y deja su
 * manifiesto. No borra nada. Devuelve null si no hay nada tan viejo.
 */
export async function archivar(db: Valkey, dias: number, o: Opciones): Promise<Manifiesto | null> {
  if (!Number.isInteger(dias) || dias < 1) throw new Error('los días tienen que ser un entero de 1 o más');
  if ((await pendientes(o.carpeta)).length) throw new Error('hay un archivado sin terminar: primero se borra lo que ya está archivado');
  // Sin el índice al día, borrar dejaría entradas que apuntan a nada. La API lo pone al arrancar.
  if (!(await db.exists(MARCA_INDICE))) throw new Error('esta base todavía no tiene el índice de la bitácora: arranca la API una vez con esta versión');
  const ahora = (o.ahora ?? Date.now)(), corte = ahora - dias * 24 * 60 * 60 * 1000, porBloque = o.porBloque ?? 500;
  await mkdir(o.carpeta, { recursive: true, mode: 0o700 });
  const archivo = nombreDe(ahora), final = join(o.carpeta, archivo), parcial = join(o.carpeta, `.${archivo}.parcial`);
  if (await stat(final).then(() => true, () => false)) throw new Error(`${final} ya existe`);

  const [programa, ...args] = o.cifrador;
  const cifra = spawn(programa!, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let queja = ''; cifra.stderr.on('data', (t) => { queja += t; });
  const salida = createWriteStream(parcial, { mode: 0o600 });
  const termino = new Promise<number>((si, no) => { cifra.on('error', no); cifra.on('close', (codigo) => si(codigo ?? 1)); });
  const escrito = new Promise<void>((si, no) => { salida.on('error', no); salida.on('finish', si); });
  cifra.stdin.on('error', () => {}); // si el cifrador muere, se sabe por su código de salida
  termino.catch(() => {}); escrito.catch(() => {}); // se esperan más abajo; si antes falla otra cosa, no quedan sueltas
  cifra.stdout.pipe(salida);

  const claro = createHash('sha256'), bloques: Bloque[] = [];
  let renglones = 0, bytesClaro = 0;
  try {
    for (let desde = '-'; ;) {
      // Un id sin secuencia, como final, incluye todas las del milisegundo: llega hasta el último antes del corte.
      const filas = (await db.xrange(EVENTOS, desde, String(corte - 1), 'COUNT', porBloque)) as Fila[];
      if (!filas.length) break;
      const texto = filas.map(linea).join('');
      claro.update(texto); renglones += filas.length; bytesClaro += Buffer.byteLength(texto);
      bloques.push({ primero: filas[0]![0], ultimo: filas[filas.length - 1]![0], n: filas.length, sha256: sha256(texto) });
      if (!cifra.stdin.write(texto)) await Promise.race([once(cifra.stdin, 'drain'), termino]);
      if (filas.length < porBloque) break;
      desde = `(${filas[filas.length - 1]![0]}`;
    }
    cifra.stdin.end();
    const codigo = await termino;
    await escrito;
    if (codigo !== 0) throw new ArchivoNoConfiable(`el cifrado falló (${codigo}): ${queja.trim()}`);
    if (!renglones) { await rm(parcial, { force: true }); return null; }
    const f = await open(parcial, 'r'); try { await f.sync(); } finally { await f.close(); }
    const m: Manifiesto = { version: 1, archivo, creado: new Date(ahora).toISOString(), antesDe: new Date(corte).toISOString(), renglones, bytesClaro, sha256Claro: claro.digest('hex'), sha256: await huellaDeArchivo(parcial), bloques };
    await comprobarArchivo(parcial, m);
    await rename(parcial, final);
    await writeFile(`${final}.sha256`, `${m.sha256}  ${archivo}\n`, { mode: 0o600 });
    await escribirSeguro(rutaManifiesto(o.carpeta, archivo), JSON.stringify(m, null, 1)); // a partir de aquí se puede borrar
    return m;
  } catch (e) {
    cifra.kill();
    salida.destroy();
    await rm(parcial, { force: true });
    throw e;
  }
}

// Borra un bloque y sus entradas del índice, todo o nada. Solo si lo que hay es lo que se comparó.
const LUA_BORRAR = `
local filas = redis.call('XRANGE', KEYS[1], ARGV[1], ARGV[2])
if #filas == 0 then return 0 end
local partes, ids = {}, {}
for i, fila in ipairs(filas) do
  partes[i] = fila[1] .. '\\0' .. table.concat(fila[2], '\\0') .. '\\n'
  ids[i] = fila[1]
end
if #filas ~= tonumber(ARGV[3]) or redis.sha1hex(table.concat(partes)) ~= ARGV[4] then return -1 end
for _, fila in ipairs(filas) do
  local id, c, t = fila[1], fila[2], {}
  for j = 1, #c, 2 do t[c[j]] = c[j + 1] end
  for _, p in ipairs({t.pacienteId or t.a or '', t.otraPacienteId or t.b or ''}) do
    if p ~= '' then redis.call('ZREM', KEYS[2] .. p, id) end
  end
end
redis.call('XDEL', KEYS[1], unpack(ids))
return #filas`;

/**
 * Borra de Valkey lo que ya está en archivos comprobados. Un bloque que ya no está se salta (se
 * borró antes de una caída); uno que está pero no coincide con lo archivado detiene todo.
 */
export async function borrarArchivado(db: Valkey, o: Pick<Opciones, 'carpeta' | 'antesDeBloque' | 'ahora'>) {
  let borrados = 0, archivos = 0;
  for await (const m of pendientesEn(o.carpeta)) {
    await comprobarArchivo(join(o.carpeta, m.archivo), m);
    for (const [i, b] of m.bloques.entries()) {
      const filas = (await db.xrange(EVENTOS, b.primero, b.ultimo)) as Fila[];
      if (!filas.length) continue;
      if (filas.length !== b.n || sha256(filas.map(linea).join('')) !== b.sha256) throw new ArchivoNoConfiable(`del ${b.primero} al ${b.ultimo} la bitácora no es la que está en ${m.archivo}: no se borró`);
      await o.antesDeBloque?.(i);
      const n = (await db.eval(LUA_BORRAR, 2, EVENTOS, bitacoraDe(''), b.primero, b.ultimo, b.n, sello(filas))) as number;
      if (n !== b.n) throw new ArchivoNoConfiable(`del ${b.primero} al ${b.ultimo} la bitácora cambió mientras se borraba: no se borró`);
      borrados += n;
    }
    await escribirSeguro(rutaManifiesto(o.carpeta, m.archivo), JSON.stringify({ ...m, borrado: new Date((o.ahora ?? Date.now)()).toISOString() }, null, 1));
    archivos++;
  }
  return { borrados, archivos };
}

/** Con la llave privada, fuera del servidor: abre el archivo y compara renglón por renglón con su manifiesto. */
export async function verificarConLlave(carpeta: string, m: Manifiesto, descifrador: string[]) {
  await comprobarArchivo(join(carpeta, m.archivo), m);
  const [programa, ...args] = descifrador;
  const abre = spawn(programa!, [...args, join(carpeta, m.archivo)], { stdio: ['ignore', 'pipe', 'pipe'] });
  const h = createHash('sha256'); let bytes = 0, queja = '';
  abre.stderr.on('data', (t) => { queja += t; });
  abre.stdout.on('data', (t: Buffer) => { h.update(t); bytes += t.length; });
  const [codigo] = (await once(abre, 'close')) as [number];
  if (codigo !== 0) throw new ArchivoNoConfiable(`no se pudo abrir ${m.archivo}: ${queja.trim()}`);
  if (bytes !== m.bytesClaro || h.digest('hex') !== m.sha256Claro) throw new ArchivoNoConfiable(`${m.archivo} se abre, pero su contenido no es el del manifiesto`);
  return m.renglones;
}
