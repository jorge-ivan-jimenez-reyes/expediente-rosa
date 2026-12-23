// Para las pruebas de caídas y cruces: fotos comparables de la base, fallas inyectadas en la
// conexión y los eventos que mandaría un teléfono.
import { randomUUID } from 'node:crypto';
import type Valkey from 'iovalkey';

export const paciente = (o: Record<string, unknown>) => ({
  id: randomUUID(), folio: 'F-1', consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-1', creada: '2026-11-21T10:00:00Z', comunidad: 'Tuxpan', ...o,
});
export const estudio = (pacienteId: string, o: Record<string, unknown> = {}) => ({
  id: randomUUID(), pacienteId, tipo: 'mastografia', fecha: '2026-11-21', resultado: 'normal', registradoPor: 'med-1', ...o,
});
export const visita = (pacienteId: string, o: Record<string, unknown> = {}) => ({
  id: randomUUID(), pacienteId, fecha: '2026-11-21T09:00:00-06:00', comunidad: 'Tuxpan', registradaPor: 'enf-1', ...o,
});
export type Ev = { llave: string; tipo: string } & Record<string, unknown>;
export const alta = (p: object): Ev => ({ llave: randomUUID(), tipo: 'alta', paciente: p });
export const est = (e: object): Ev => ({ llave: randomUUID(), tipo: 'estudio', estudio: e });
export const vis = (v: object): Ev => ({ llave: randomUUID(), tipo: 'visita', visita: v });
export const act = (pacienteId: string, campos: object, versionBase = 1, autor = 'enf-1'): Ev => ({ llave: randomUUID(), tipo: 'actualizacion', actualizacion: { pacienteId, campos, versionBase, autor } });
export const consentimiento = (pacienteId: string, o: Record<string, unknown> = {}) => ({
  id: randomUUID(), pacienteId, version: 'demo-1', huellaTexto: 'a'.repeat(64), aceptado: '2026-11-21T10:05:00-06:00', registradoPor: 'enf-1', firma: { metodo: 'dedo', trazos: [[[0.1, 0.2], [0.5, 0.6]]] }, ...o,
});
export const con = (c: object): Ev => ({ llave: randomUUID(), tipo: 'consentimiento', consentimiento: c });
export const conOtraLlave = (ev: Ev): Ev => ({ ...ev, llave: randomUUID() });

const ESCRIBE = new Set(['set', 'hset', 'hsetnx', 'hincrby', 'sadd', 'srem', 'zadd', 'zrem', 'rpush', 'xadd', 'expire', 'publish', 'multi', 'eval', 'evalsha']);

/** `valkey` es la conexión de la API; `otro`, una segunda conexión sin las fallas inyectadas. */
export function inyectar(valkey: Valkey, otro: Valkey) {
  const enviarOriginal = valkey.sendCommand.bind(valkey);
  const restaurar = () => { (valkey as any).sendCommand = enviarOriginal; };

  // Caída inyectada: la n-ésima escritura y todo lo que sigue ya no llegan a Valkey,
  // como si el proceso hubiera muerto justo antes. Un MULTI cuenta como una escritura.
  function caerEn(n: number) {
    let cuenta = 0, muerto = false, enMulti = false;
    (valkey as any).sendCommand = (cmd: any, stream: any) => {
      const deLaSesion = String(cmd.args[0]).startsWith('sesion:'); // renovar la sesión no es del evento
      if (!enMulti && !deLaSesion && ESCRIBE.has(cmd.name) && ++cuenta === n) muerto = true;
      if (cmd.name === 'multi') enMulti = true;
      if (cmd.name === 'exec') enMulti = false;
      if (muerto) { cmd.reject(new Error('caída inyectada')); return cmd.promise; }
      return enviarOriginal(cmd, stream);
    };
    return () => { restaurar(); return muerto; };
  }

  // Todo lo que hay en la base, comparable entre corridas: sin ids del stream y con el
  // id de cada conflicto (aleatorio) cambiado por su posición.
  async function foto() {
    const out: Record<string, unknown> = {};
const anotados: string[] = [];
    for (const k of (await otro.keys('*')).sort()) {
      if (/^(usuario|sesion|dispositivo|limite):|^epoca$/.test(k)) continue; // de quien entra o de la base, no del evento
      if (k.startsWith('bitacora:paciente:')) { for (const id of await otro.zrange(k, 0, -1)) anotados.push(`${k.slice(18)} ${id}`); continue; }
      if (k.startsWith('recuento:')) continue; // sale de las fichas y depende de cuándo se preguntó: lo revisa «recuento» en unir.test.ts
      const t = await otro.type(k);
      if (t === 'string') out[k] = await otro.get(k);
      else if (t === 'hash') out[k] = Object.fromEntries(Object.entries(await otro.hgetallBuffer(k)).map(([c, v]) => [c, c === 'v' ? v.toString('hex') : v.toString()]).sort());
      else if (t === 'set') out[k] = (await otro.smembers(k)).sort();
      else if (t === 'list') out[k] = await otro.lrange(k, 0, -1);
      else if (t === 'zset') out[k] = await otro.zrange(k, 0, -1, 'WITHSCORES');
      else if (t === 'stream') out[k] = ((await otro.xrange(k, '-', '+')) as [string, string[]][]).map(([, campos]) => campos.join(' '));
      else throw new Error(`tipo ${t} sin comparar`);
    }
    // El índice de la bitácora por paciente trae ids del stream: solo se ve si no dice lo mismo que `eventos`.
    const filas = await otro.type('eventos') === 'stream' ? (await otro.xrange('eventos', '-', '+')) as [string, string[]][] : null;
    const debidos = filas?.flatMap(([id, c]) => c.flatMap((x, i) => (i % 2 === 0 && /^(otraP|p)acienteId$/.test(x) ? [`${c[i + 1]} ${id}`] : []))) ?? anotados;
    if (JSON.stringify([...new Set(debidos)].sort()) !== JSON.stringify(anotados.sort())) out['bitácora mal anotada'] = { debidos, anotados };
    let texto = JSON.stringify(out, null, 1);
    for (const [i, id] of (await otro.zrange('conflictos', 0, -1)).entries()) texto = texto.replaceAll(id, `conflicto-${i}`);
    return JSON.parse(texto);
  }
  const bitacoraDe = async (llave: string) => ((await otro.xrange('eventos', '-', '+')) as [string, string[]][]).filter(([, c]) => c.includes(llave)).map(([, c]) => c);

  // La base 0 (la de la demo) la rechaza test/preparar.ts antes de cargar cada archivo.
  // Vacía la base pero conserva las cuentas y sesiones: entrar de nuevo cuesta un scrypt cada vez.
  async function vaciar() {
    const llaves = (await otro.keys('*')).filter((k) => /^(usuario|sesion):/.test(k));
    const copias = await Promise.all(llaves.map(async (k) => [k, await otro.dumpBuffer(k), await otro.pttl(k)] as const));
    await otro.flushdb();
    for (const [k, copia, ttl] of copias) await otro.restore(k, Math.max(0, ttl), copia!);
  }

  return { enviarOriginal, restaurar, caerEn, foto, bitacoraDe, vaciar };
}
