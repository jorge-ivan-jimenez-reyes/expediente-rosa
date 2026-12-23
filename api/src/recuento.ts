// Lo que el panel necesita de todas las pacientes, ya sumado: con 60,000, leerlas en cada petición tardaba
// segundos y detenía a todos los demás. Se deriva de las fichas y se puede rehacer completo.
//
// - Cada renglón de la bitácora anota, en la misma unidad que lo que cambió, de qué pacientes habla
//   (`anotar` en LUA_ANOTAR). De ahí salen la bitácora de una paciente y a quiénes hay que volver a contar.
// - Antes de contestar, `recontar` lee solo a esas, quita lo que sumaban y pone lo de ahora. Si la ficha
//   cambió mientras se leía, su número ya no es el mismo y se queda por contar.
import type Valkey from 'iovalkey';

export const R = {
  /** Hash paciente → cuántos cambios lleva sin contar. */
  porContar: 'recuento:por-contar',
  /** Hash paciente → lo que suma hoy (Suma, en JSON). */
  sumas: 'recuento:pacientes',
  /** Hash campo → total. */
  totales: 'recuento:totales',
  /** Pacientes con algo por hacer (set). */
  lista: (l: Lista) => `recuento:${l}`,
  /** Los renglones de `eventos` que hablan de una paciente (score = cuándo). */
  bitacora: (id: string) => `bitacora:paciente:${id}`,
  /** Está si todo lo anterior se armó. La quita quien encuentra renglones sin anotar. */
  listo: 'migracion:recuento-v1',
};
export type Lista = 'por-avisar' | 'incompletos';
/** `c`: cuánto suma a cada campo de `totales`. `en`: en qué listas está. */
export type Suma = { c: Record<string, number>; en: Lista[] };

/** Va dentro de LUA_COMANDOS: necesita `esperar` y `contador`. */
export const LUA_ANOTAR = `
local function anotados(i, fn)
  if ARGV[i + 1] ~= 'xadd' or ARGV[i + 2] ~= 'eventos' then return end
  for j = i + 4, i + ARGV[i] - 1, 2 do
    if ARGV[j] == 'pacienteId' or ARGV[j] == 'otraPacienteId' then fn(ARGV[j + 1]) end
  end
end
local function revisarAnotados(i)
  anotados(i, function(de) esperar('bitacora:paciente:' .. de, 'zset'); contador('${R.porContar}', de) end)
end
local function anotar(i, id)
  anotados(i, function(de)
    redis.call('ZADD', 'bitacora:paciente:' .. de, string.match(id, '^%d+'), id)
    redis.call('HINCRBY', '${R.porContar}', de, 1)
  end)
end
`;

// ARGV: paciente, el número que tenía al leerla y su suma nueva; las que hagan falta.
const SCRIPT_RECONTAR = `
local function poner(id, texto, signo)
  if not texto or texto == '' then return end
  local s = cjson.decode(texto)
  for campo, n in pairs(s.c) do
    if redis.call('HINCRBY', KEYS[3], campo, signo * n) == 0 then redis.call('HDEL', KEYS[3], campo) end
  end
  for _, l in ipairs(s.en) do redis.call(signo > 0 and 'SADD' or 'SREM', 'recuento:' .. l, id) end
end
for i = 1, #ARGV, 3 do
  local id, visto, nueva = ARGV[i], ARGV[i + 1], ARGV[i + 2]
  if redis.call('HGET', KEYS[1], id) == visto then
    local antes = redis.call('HGET', KEYS[2], id) or ''
    if antes ~= nueva then
      poner(id, antes, -1)
      poner(id, nueva, 1)
      if nueva == '' then redis.call('HDEL', KEYS[2], id) else redis.call('HSET', KEYS[2], id, nueva) end
    end
    redis.call('HDEL', KEYS[1], id)
  end
end`;

const LOTE = 200;
/** `sumar` da la suma de cada paciente viva; la que falte ya no cuenta. */
export async function recontar(valkey: Valkey, sumar: (ids: string[]) => Promise<Map<string, Suma>>) {
  let cursor = '0';
  do {
    const [sigue, plano] = await valkey.hscan(R.porContar, cursor, 'COUNT', LOTE);
    cursor = sigue;
    // Un hash chico contesta completo aunque pase de COUNT.
    for (let i = 0; i < plano.length; i += 2 * LOTE) {
      const parte = plano.slice(i, i + 2 * LOTE), ids = parte.filter((_, j) => j % 2 === 0);
      const sumas = await sumar(ids);
      await valkey.eval(SCRIPT_RECONTAR, 3, R.porContar, R.sumas, R.totales, ...ids.flatMap((id, j) => { const s = sumas.get(id); return [id, parte[2 * j + 1], s ? JSON.stringify(s) : '']; }));
    }
  } while (cursor !== '0');
}

/** De quién habla un renglón de la bitácora. Los de antes usaban a/b. */
const deQuienes = (plano: string[]) => {
  const f: Record<string, string> = {};
  for (let i = 0; i < plano.length; i += 2) f[plano[i]] = plano[i + 1];
  return [f.pacienteId ?? f.a, f.otraPacienteId ?? f.b].filter((x): x is string => !!x);
};

/**
 * Si lo armado sigue completo. Una versión anterior de la API escribe sin anotar: si se regresó a ella, el
 * último renglón no está anotado y todo se rehace. Tiene que ser lo primero que se le pide a Valkey al arrancar.
 */
export async function recuentoListo(valkey: Valkey): Promise<boolean> {
  const [[, listo], [falla, ultimas]] = (await valkey.multi().exists(R.listo).xrevrange('eventos', '+', '-', 'COUNT', 50).exec())!;
  if (falla) throw falla;
  let bien = listo === 1;
  const fila = (ultimas as [string, string[]][]).find(([, c]) => deQuienes(c).length);
  if (bien && fila) bien = (await valkey.zscore(R.bitacora(deQuienes(fila[1])[0]), fila[0])) != null;
  if (!bien) await valkey.del(R.listo);
  return bien;
}

/** Anota toda la bitácora y pone a todas por contar. Se puede cortar y repetir. */
export async function rehacer(valkey: Valkey, pacientes: string[]) {
  for (let desde = '-'; ;) {
    const filas = (await valkey.xrange('eventos', desde, '+', 'COUNT', 2000)) as [string, string[]][];
    const p = valkey.pipeline();
    for (const [id, c] of filas) for (const de of deQuienes(c)) p.zadd(R.bitacora(de), id.split('-')[0], id);
    for (const [e] of (await p.exec()) ?? []) if (e) throw e;
    if (filas.length < 2000) break;
    desde = `(${filas[filas.length - 1][0]}`;
  }
  // También las que se habían contado y ya no están: hay que quitar lo que sumaban.
  const todas = [...new Set([...pacientes, ...await valkey.hkeys(R.sumas)])];
  for (let i = 0; i < todas.length; i += 1000) {
    const p = valkey.pipeline();
    for (const id of todas.slice(i, i + 1000)) p.hincrby(R.porContar, id, 1);
    for (const [e] of (await p.exec()) ?? []) if (e) throw e;
  }
}
/** Los renglones de una paciente, del más nuevo al más viejo. */
export async function bitacoraDe(valkey: Valkey, id: string, limite: number): Promise<[string, string[]][]> {
  const p = valkey.pipeline();
  for (const sid of await valkey.zrevrange(R.bitacora(id), 0, limite - 1)) p.xrange('eventos', sid, sid);
  const filas = ((await p.exec()) ?? []).flatMap(([e, f]) => { if (e) throw e; return f as [string, string[]][]; });
  // Dentro del mismo milisegundo, el set ordena «-10» antes que «-9».
  const orden = (s: string) => s.split('-').map(Number);
  return filas.sort(([a], [b]) => { const [x, y] = [orden(a), orden(b)]; return y[0] - x[0] || y[1] - x[1]; });
}
