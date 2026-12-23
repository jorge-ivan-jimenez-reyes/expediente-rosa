// La cola de duplicados por páginas. El orden es el del sorted set: puntaje de mayor a menor y, si
// empatan, la llave del par al revés. El cursor es el último par que se vio, no una posición: así
// lo que se resuelva o entre entre dos páginas no hace que un par se repita ni se salte.
import type Valkey from 'iovalkey';

type Cursor = [puntaje: string, llave: string];
const aCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url');
/** null si no es un cursor que haya dado aCursor. */
export function deCursor(texto: string): Cursor | null {
  try {
    const c = JSON.parse(Buffer.from(texto, 'base64url').toString('utf8')) as unknown;
    return Array.isArray(c) && c.length === 2 && c.every((x) => typeof x === 'string') && c[0] !== '' && Number.isFinite(Number(c[0])) ? (c as Cursor) : null;
  } catch { return null; }
}

// Pares, total y si hay más salen del mismo instante. La posición se busca a la mitad cada vez: con
// miles de pares empatados no se recorren. `menor` compara bytes, como Valkey: el `<` de Lua usa el idioma.
const SCRIPT_PAGINA = `
local function menor(x, y)
  for i = 1, math.min(#x, #y) do
    local bx, by = string.byte(x, i), string.byte(y, i)
    if bx ~= by then return bx < by end
  end
  return #x < #y
end
local total, desde, limite = redis.call('ZCARD', KEYS[1]), 0, tonumber(ARGV[1])
if ARGV[2] then
  local puntaje, fin = tonumber(ARGV[2]), total
  while desde < fin do
    local medio = math.floor((desde + fin) / 2)
    local par = redis.call('ZREVRANGE', KEYS[1], medio, medio, 'WITHSCORES')
    local suyo = tonumber(par[2])
    if suyo < puntaje or (suyo == puntaje and menor(par[1], ARGV[3])) then fin = medio else desde = medio + 1 end
  end
end
local crudos, filas = redis.call('ZREVRANGE', KEYS[1], desde, desde + limite - 1, 'WITHSCORES'), {}
for i = 1, #crudos, 2 do
  local d = redis.call('HMGET', crudos[i], 'a', 'b', 'puntaje', 'razones')
  filas[#filas + 1] = {crudos[i], crudos[i + 1], d[1] or '', d[2] or '', d[3] or crudos[i + 1], d[4] or ''}
end
return {total, desde + #filas < total and 1 or 0, filas}`;

export async function paginaDuplicados(valkey: Valkey, cola: string, limite: number, cursor?: Cursor) {
  const [total, hayMas, filas] = (await valkey.eval(SCRIPT_PAGINA, 1, cola, limite, ...(cursor ?? []))) as [number, number, string[][]];
  const pares = filas.map(([llave, , a, b, puntaje, razones]) => ({ llave, a, b, puntaje: Number(puntaje), razones }));
  const ultimo = filas.at(-1);
  return { pares, total, siguiente: hayMas && ultimo ? aCursor([ultimo[1], ultimo[0]]) : null };
}
