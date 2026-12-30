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
//
// El corte se calcula con el reloj de Valkey (el que puso los ids), nunca con el de este proceso, y hay
// tres frenos contra un reloj adelantado: ver archivarConCandado.
//
// Dos corridas a la vez no se estorban, por tres cosas que no dependen una de otra:
//   - Un candado en Valkey: solo una corrida archiva o borra; la otra se niega.
//   - Cada corrida escribe en un archivo con nombre propio, que se abre solo si no existe.
//   - La huella y el peso del manifiesto son los de los bytes que esta corrida recibió del cifrador,
//     no los de lo que haya en el disco: si el archivo en disco es otra cosa, no hay manifiesto, y sin
//     manifiesto no se borra.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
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
  /** Del archivo cifrado: de los bytes que entregó el cifrador en esa corrida. */
  sha256: string;
  /** Cuánto pesa el archivo cifrado, exacto. Los manifiestos de antes no lo traen. */
  bytes?: number;
  bloques: Bloque[];
  /** Cuándo se terminó de borrar de Valkey. Mientras falte, el archivado está pendiente. */
  borrado?: string;
};
export type Opciones = {
  carpeta: string;
  /** Con qué se cifra: lee claro por la entrada y escribe cifrado por la salida. */
  cifrador: string[];
  /** El reloj de este proceso. Solo se compara con el de Valkey: el corte nunca sale de aquí. */
  ahora?: () => number;
  /** Solo para las pruebas: el reloj de Valkey (por defecto, su comando TIME), en milisegundos. */
  ahoraValkey?: () => number | Promise<number>;
  /**
   * Alguien revisó la fecha de la máquina y pide seguir aunque el reloj del proceso y el de Valkey no
   * coincidan, o aunque desde la corrida anterior haya pasado más de lo que el reloj debería avanzar.
   */
  relojRevisado?: boolean;
  /** Avisos que no son error: por ejemplo, que nadie escribió en mucho tiempo y el corte se ancló al último renglón. */
  aviso?: (texto: string) => void;
  porBloque?: number;
  /** Solo para las pruebas: corre antes de borrar cada bloque. */
  antesDeBloque?: (i: number) => void | Promise<void>;
  /**
   * Archivar aunque el corte quede después del último renglón escrito, es decir, la bitácora entera.
   * Sin esto el corte se cuenta desde el último renglón escrito y nunca se va todo.
   */
  bitacoraEntera?: boolean;
  /** Solo para las pruebas: otra llave para el candado, y cuánto dura sin renovarse. */
  candado?: string;
  candadoMs?: number;
};
export class ArchivoNoConfiable extends Error {}
/** Hay otra corrida archivando o borrando, o esta perdió su candado. */
export class Ocupado extends Error {}
/** El corte no es creíble: se llevaría hasta el último renglón. */
export class CorteDudoso extends Error {}
/** Los relojes no cuadran: el del proceso contra el de Valkey, o el de Valkey contra la corrida anterior. */
export class RelojDudoso extends CorteDudoso {}

const DIA = 24 * 60 * 60 * 1000;
/** Cuánto pueden diferir el reloj del proceso y el de Valkey. */
export const MARGEN_RELOJ_MS = DIA;
/** Entre una corrida y la siguiente el reloj de Valkey no debería avanzar más que esto (o que los días que se conservan, si son menos). */
export const SALTO_MAXIMO_DIAS = 8;
/**
 * Lo que el archivado recuerda en Valkey: `corrida` (la hora de Valkey de la última corrida aceptada),
 * `hasta` (todo lo anterior a ese instante que ya se borró está en archivos) y `renglones` (cuántos se han borrado).
 */
export const ESTADO = 'bitacora:archivado';
/** La hora de Valkey, que es la que pone los ids de la bitácora. */
export async function horaDeValkey(db: Valkey) { const [s, us] = (await db.time()) as unknown as [string | number, string | number]; return Number(s) * 1000 + Math.floor(Number(us) / 1000); }
/** null si nunca se ha borrado nada por archivado. */
export async function historiaArchivada(db: Valkey): Promise<{ hasta: string; renglones: number } | null> {
  const [hasta, renglones] = await db.hmget(ESTADO, 'hasta', 'renglones');
  return hasta ? { hasta, renglones: Number(renglones ?? 0) } : null;
}

// --- Candado ------------------------------------------------------------------
// Una llave con vencimiento: si la corrida muere, se suelta sola en un minuto. Mientras corre se
// renueva, y solo la suelta o la renueva quien la puso (su ficha).
export const CANDADO = 'candado:bitacora-archivado';
const LUA_RENOVAR = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0`;
const LUA_SOLTAR = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;
type Candado = Pick<Opciones, 'candado' | 'candadoMs'>;
/** `mio` renueva el candado y revienta si ya no es de esta corrida: se llama antes de cada paso que escribe o borra. */
async function conCandado<T>(db: Valkey, o: Candado, hacer: (mio: () => Promise<void>) => Promise<T>): Promise<T> {
  const llave = o.candado ?? CANDADO, ms = o.candadoMs ?? 60_000, ficha = randomBytes(16).toString('hex');
  if ((await db.set(llave, ficha, 'PX', ms, 'NX')) !== 'OK') throw new Ocupado('hay otra corrida archivando o borrando la bitácora: esta no hizo nada. Si esa corrida murió, su candado se suelta solo en un minuto');
  const mio = async () => {
    if ((await db.eval(LUA_RENOVAR, 1, llave, ficha, ms)) !== 1) throw new Ocupado('esta corrida perdió su candado (tardó demasiado o alguien lo quitó): se detuvo sin borrar nada más');
  };
  const reloj = setInterval(() => { mio().catch(() => {}); }, Math.max(1, Math.floor(ms / 3)));
  reloj.unref();
  try { return await hacer(mio); } finally {
    clearInterval(reloj);
    await db.eval(LUA_SOLTAR, 1, llave, ficha).catch(() => {});
  }
}

const CABECERA = 'age-encryption.org/v1\n';
/** Lo menos que puede pesar un archivo de age con ese contenido: cabecera, nonce y 16 bytes por cada 64 KiB. */
const pesoMinimo = (bytesClaro: number) => bytesClaro + 16 * Math.max(1, Math.ceil(bytesClaro / 65536)) + 16 + CABECERA.length;
const huellaDeArchivo = async (ruta: string) => { const h = createHash('sha256'); for await (const t of createReadStream(ruta)) h.update(t as Buffer); return h.digest('hex'); };
/** La fecha ordena los archivos; el final al azar hace que dos corridas del mismo segundo no compartan nombre. */
const nombreDe = (ms: number) => `bitacora-${new Date(ms).toISOString().replace(/[-:]|\.\d+/g, '')}-${randomBytes(4).toString('hex')}.jsonl.age`;
const ES_MANIFIESTO = /^bitacora-[0-9TZ]+(-[0-9a-f]+)?\.jsonl\.age\.json$/;
const rutaManifiesto = (carpeta: string, archivo: string) => join(carpeta, `${archivo}.json`);

/** Mueve sin pisar: si el destino ya existe, falla. Donde no hay enlaces duros se revisa antes y se renombra. */
async function moverSinPisar(de: string, a: string) {
  try { await link(de, a); } catch (e) {
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
    if (await stat(a).then(() => true, () => false)) throw new Error(`${a} ya existe`);
    return rename(de, a);
  }
  await rm(de, { force: true });
}
/** Completo o nada, sin pisar el parcial de nadie. `nuevo`: falla si `ruta` ya existe en vez de reemplazarla. */
async function escribirSeguro(ruta: string, texto: string, nuevo = false) {
  const parcial = `${ruta}.${randomBytes(4).toString('hex')}.parcial`, f = await open(parcial, 'wx', 0o600);
  try {
    try { await f.writeFile(texto); await f.sync(); } finally { await f.close(); }
    if (nuevo) await moverSinPisar(parcial, ruta); else await rename(parcial, ruta);
  } finally { await rm(parcial, { force: true }); }
}

/**
 * El servidor no tiene la llave privada, así que NO descifra: no puede saber si el archivo se abre.
 * Comprueba lo que sí puede: que pesa lo que debe, que empieza como un archivo de age y que su huella
 * es la de los bytes que entregó el cifrador. Abrirlo de verdad es `verificarConLlave`, fuera del servidor.
 */
async function comprobarArchivo(ruta: string, m: Pick<Manifiesto, 'bytesClaro' | 'sha256' | 'bytes'>) {
  const { size } = await stat(ruta).catch(() => { throw new ArchivoNoConfiable(`falta ${ruta}`); });
  if (size < pesoMinimo(m.bytesClaro)) throw new ArchivoNoConfiable(`${ruta} pesa ${size} bytes y su contenido son ${m.bytesClaro}: está incompleto`);
  const f = await open(ruta, 'r');
  try {
    const { buffer } = await f.read(Buffer.alloc(CABECERA.length), 0, CABECERA.length, 0);
    if (buffer.toString() !== CABECERA) throw new ArchivoNoConfiable(`${ruta} no es un archivo de age`);
  } finally { await f.close(); }
  if (m.bytes !== undefined && size !== m.bytes) throw new ArchivoNoConfiable(`${ruta} pesa ${size} bytes y se escribieron ${m.bytes}: no es el que se escribió`);
  if (await huellaDeArchivo(ruta) !== m.sha256) throw new ArchivoNoConfiable(`${ruta} no es el que se escribió: su huella cambió`);
}

async function* pendientesEn(carpeta: string, solo?: string[]) {
  for (const n of (await readdir(carpeta).catch(() => [] as string[])).filter((x) => ES_MANIFIESTO.test(x)).sort()) {
    const m = JSON.parse(await readFile(join(carpeta, n), 'utf8')) as Manifiesto;
    if (!m.borrado && (!solo || solo.includes(m.archivo))) yield m;
  }
}
/** Lo que dejó a medias una corrida que murió (kill -9, se fue la luz): parciales que ya nadie está escribiendo. */
async function limpiarParciales(carpeta: string, ahora: number, masViejosQueMs: number) {
  for (const n of await readdir(carpeta).catch(() => [] as string[])) {
    if (!/^\.?bitacora-[0-9TZ]+.*\.parcial$/.test(n)) continue;
    const ruta = join(carpeta, n), s = await stat(ruta).catch(() => null);
    if (s?.isFile() && ahora - s.mtimeMs > masViejosQueMs) await rm(ruta, { force: true });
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
  await mkdir(o.carpeta, { recursive: true, mode: 0o700 });
  return conCandado(db, o, (mio) => archivarConCandado(db, dias, o, mio));
}

async function archivarConCandado(db: Valkey, dias: number, o: Opciones, mio: () => Promise<void>): Promise<Manifiesto | null> {
  if ((await pendientes(o.carpeta)).length) throw new Error('hay un archivado sin terminar: primero se borra lo que ya está archivado');
  // Sin el índice al día, borrar dejaría entradas que apuntan a nada. La API lo pone al arrancar.
  if (!(await db.exists(MARCA_INDICE))) throw new Error('esta base todavía no tiene el índice de la bitácora: arranca la API una vez con esta versión');
  // El corte sale del reloj de Valkey, que es el que puso los ids de la bitácora, no del de este proceso.
  const ahora = await (o.ahoraValkey ? o.ahoraValkey() : horaDeValkey(db)), proceso = (o.ahora ?? Date.now)(), porBloque = o.porBloque ?? 500;
  const fecha = (ms: number) => new Date(ms).toISOString();
  // Un parcial solo lo escribe quien tiene el candado, y el candado de una corrida muerta dura lo que su vencimiento:
  // lo que sea más viejo que eso (con la hora real de Valkey, que es la del disco) es de una corrida que ya no existe.
  await limpiarParciales(o.carpeta, await horaDeValkey(db), o.candadoMs ?? 60_000);
  // Freno 1: los dos relojes tienen que decir lo mismo. Si no, uno está mal y no se sabe cuál.
  if (!o.relojRevisado && Math.abs(proceso - ahora) > MARGEN_RELOJ_MS) {
    throw new RelojDudoso(`el reloj de este proceso (${fecha(proceso)}) y el de Valkey (${fecha(ahora)}) difieren más de un día. No se archivó ni se borró nada`);
  }
  // Freno 2: un reloj adelantado que también puso el id del último renglón no se distingue, con los datos, de
  // un servidor que estuvo callado. Lo que sí se nota es que el reloj avanzó de golpe desde la corrida anterior.
  const previa = Number((await db.hget(ESTADO, 'corrida')) ?? 0), salto = Math.min(dias, SALTO_MAXIMO_DIAS) * DIA;
  if (!o.relojRevisado && previa && ahora - previa > salto) {
    throw new RelojDudoso(`la corrida anterior fue el ${fecha(previa)} y el reloj de Valkey dice ${fecha(ahora)}: pasaron más de ${salto / DIA} días. O el reloj saltó, o el archivado estuvo detenido. No se archivó ni se borró nada`);
  }
  await db.hset(ESTADO, 'corrida', ahora);
  const [masNuevo] = (await db.xrevrange(EVENTOS, '+', '-', 'COUNT', 1)) as Fila[];
  if (!masNuevo) return null;
  // Freno 3: el último renglón escrito es otro reloj. Si el corte queda después de él se iría la bitácora
  // entera; eso solo lo decide una persona (bitacoraEntera). El cron cuenta los días desde ese último renglón:
  // un servidor callado conserva sus últimos `dias` días de actividad y no es un error.
  const ultimoMs = partes(masNuevo[0])[0];
  let corte = ahora - dias * DIA;
  if (corte > ultimoMs && !o.bitacoraEntera) {
    corte = ultimoMs - dias * DIA;
    o.aviso?.(`Nadie ha escrito en la bitácora desde el ${fecha(ultimoMs)}, hace más de ${dias} días: no se archiva entera. Se conservan los ${dias} días anteriores a ese último renglón (para archivar todo: --bitacora-entera).`);
  }
  const archivo = nombreDe(ahora), final = join(o.carpeta, archivo), parcial = join(o.carpeta, `.${archivo}.parcial`);
  // 'wx': si ya existe no se abre. Lo que no abrió esta corrida, esta corrida no lo escribe ni lo quita.
  const f = await open(parcial, 'wx', 0o600);
  const salida = f.createWriteStream();

  const [programa, ...args] = o.cifrador;
  const cifra = spawn(programa!, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let queja = ''; cifra.stderr.on('data', (t) => { queja += t; });
  const termino = new Promise<number>((si, no) => { cifra.on('error', no); cifra.on('close', (codigo) => si(codigo ?? 1)); });
  const escrito = new Promise<void>((si, no) => { salida.on('error', no); salida.on('finish', si); });
  cifra.stdin.on('error', () => {}); // si el cifrador muere, se sabe por su código de salida
  termino.catch(() => {}); escrito.catch(() => {}); // se esperan más abajo; si antes falla otra cosa, no quedan sueltas
  // La huella y el peso salen de lo que entrega el cifrador, no del disco: es lo que esta corrida escribió.
  const cifrado = createHash('sha256'); let bytes = 0;
  cifra.stdout.on('data', (t: Buffer) => { cifrado.update(t); bytes += t.length; });
  cifra.stdout.pipe(salida);

  const claro = createHash('sha256'), bloques: Bloque[] = [];
  let renglones = 0, bytesClaro = 0;
  try {
    for (let desde = '-'; ;) {
      await mio();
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
    await escrito; // el archivo ya está cerrado
    if (codigo !== 0) throw new ArchivoNoConfiable(`el cifrado falló (${codigo}): ${queja.trim()}`);
    if (!renglones) { await rm(parcial, { force: true }); return null; }
    const g = await open(parcial, 'r'); try { await g.sync(); } finally { await g.close(); }
    const m: Manifiesto = { version: 1, archivo, creado: new Date(ahora).toISOString(), antesDe: new Date(corte).toISOString(), renglones, bytesClaro, sha256Claro: claro.digest('hex'), sha256: cifrado.digest('hex'), bytes, bloques };
    await comprobarArchivo(parcial, m); // lo que quedó en disco es, byte por byte, lo que entregó el cifrador
    await mio();
    await moverSinPisar(parcial, final);
    await escribirSeguro(`${final}.sha256`, `${m.sha256}  ${archivo}\n`, true);
    await escribirSeguro(rutaManifiesto(o.carpeta, archivo), JSON.stringify(m, null, 1), true); // a partir de aquí se puede borrar
    return m;
  } catch (e) {
    cifra.kill();
    salida.destroy();
    await rm(parcial, { force: true });
    throw e;
  }
}

// Borra un bloque y sus entradas del índice, todo o nada. Solo si lo que hay es lo que se comparó.
// Deja anotado en ESTADO que hay historia fuera de Valkey, en la misma unidad que el borrado.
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
redis.call('HINCRBY', KEYS[3], 'renglones', #filas)
if (redis.call('HGET', KEYS[3], 'hasta') or '') < ARGV[5] then redis.call('HSET', KEYS[3], 'hasta', ARGV[5]) end
return #filas`;

/**
 * Borra de Valkey lo que ya está en archivos comprobados. Un bloque que ya no está se salta (se
 * borró antes de una caída); uno que está pero no coincide con lo archivado detiene todo.
 */
export async function borrarArchivado(db: Valkey, o: Pick<Opciones, 'carpeta' | 'antesDeBloque' | 'ahora' | 'candado' | 'candadoMs'> & {
  /** Solo estos archivos (su nombre, sin carpeta). Quien sube los archivos a otro lado pasa aquí los que subió y confirmó: los demás no se tocan. */
  solo?: string[];
}) {
  return conCandado(db, o, async (mio) => {
    let borrados = 0, archivos = 0;
    for await (const m of pendientesEn(o.carpeta, o.solo)) {
      await comprobarArchivo(join(o.carpeta, m.archivo), m);
      for (const [i, b] of m.bloques.entries()) {
        const filas = (await db.xrange(EVENTOS, b.primero, b.ultimo)) as Fila[];
        if (!filas.length) continue;
        if (filas.length !== b.n || sha256(filas.map(linea).join('')) !== b.sha256) throw new ArchivoNoConfiable(`del ${b.primero} al ${b.ultimo} la bitácora no es la que está en ${m.archivo}: no se borró. Para seguir sin borrar nada: «pnpm bitacora apartar ${m.archivo}» (docs/despliegue.md, «Bitácora»)`);
        await o.antesDeBloque?.(i);
        await mio();
        const n = (await db.eval(LUA_BORRAR, 3, EVENTOS, bitacoraDe(''), ESTADO, b.primero, b.ultimo, b.n, sello(filas), m.antesDe)) as number;
        if (n === 0) continue; // entre leerlo y borrarlo ya no estaba: lo borró otra corrida con el mismo contenido archivado
        if (n !== b.n) throw new ArchivoNoConfiable(`del ${b.primero} al ${b.ultimo} la bitácora cambió mientras se borraba: no se borró`);
        borrados += n;
      }
      await escribirSeguro(rutaManifiesto(o.carpeta, m.archivo), JSON.stringify({ ...m, borrado: new Date(await horaDeValkey(db)).toISOString() }, null, 1));
      archivos++;
    }
    return { borrados, archivos };
  });
}

export const APARTADO = '.apartado';
/**
 * La salida cuando un archivado pendiente ya no coincide con la bitácora y atora las corridas: su
 * manifiesto se renombra a `.json.apartado` y deja de contar como pendiente. No borra nada, ni de
 * Valkey ni del disco: lo que seguía en Valkey se vuelve a archivar completo en la corrida siguiente,
 * y el archivo apartado se conserva porque puede ser la única copia de los bloques que sí se borraron.
 */
export async function apartar(db: Valkey, o: Pick<Opciones, 'carpeta' | 'candado' | 'candadoMs'>, archivo: string) {
  if (!ES_MANIFIESTO.test(`${archivo}.json`)) throw new Error(`${archivo} no es el nombre de un archivo de bitácora`);
  return conCandado(db, o, async () => {
    const ruta = rutaManifiesto(o.carpeta, archivo);
    const m = JSON.parse(await readFile(ruta, 'utf8').catch(() => { throw new Error(`no hay manifiesto de ${archivo} en ${o.carpeta}`); })) as Manifiesto;
    if (m.borrado) throw new Error(`${archivo} ya se terminó de borrar el ${m.borrado}: no está pendiente`);
    await moverSinPisar(ruta, ruta + APARTADO);
    return ruta + APARTADO;
  });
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
