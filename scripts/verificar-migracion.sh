#!/usr/bin/env bash
# Comprueba con hechos que pasar de la versión anterior (main) a esta no pierde datos y que se puede regresar.
#   scripts/verificar-migracion.sh
# Necesita: git, node 22+, pnpm, curl, valkey-server y valkey-cli (o redis-server y redis-cli). No usa Docker ni AWS.
# Solo datos ficticios: el seed del repo y fichas generadas aquí. Levanta Valkey propios en puertos y carpetas
# temporales; no toca el 6379 ni ninguna base que ya exista.
#
# Qué hace:
#   1. API anterior sobre un Valkey vacío + seed + fichas con idEira, un conflicto y una unión. Inventario.
#   2. Respaldo con `valkey-cli --rdb`, que es lo que hace scripts/respaldar.sh por dentro (sin Docker ni age).
#   3. API de esta rama, en producción, sobre esos mismos datos: se corta la migración a la mitad, se reanuda,
#      se compara ficha por ficha y se arranca otra vez para ver que no cambia nada.
#   4. Respaldo en un Valkey limpio: mismo inventario que en 1 y la API anterior vuelve a funcionar.
#   5. Arranque sin ORGANIZACION, en producción y fuera de ella.
#   6. La API anterior sobre la base ya migrada, sin restaurar: qué se ve del identificador.
#
# Variables: ANTERIOR (ref de git, por defecto e12eea5), ANTERIOR_DIR y NUEVA_DIR (carpetas ya preparadas),
# FICHAS (cuántas fichas extra, por defecto 3000), PUERTO (base, por defecto 17400), CONSERVAR=1 (no borra la carpeta).
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
ANTERIOR=${ANTERIOR:-e12eea5}; FICHAS=${FICHAS:-3000}; PUERTO=${PUERTO:-17400}
T=$(mktemp -d "${TMPDIR:-/tmp}/verificar-migracion.XXXXXX")
SERVIDOR=$(command -v valkey-server || command -v redis-server) || { echo "falta valkey-server"; exit 2; }
CLI=$(command -v valkey-cli || command -v redis-cli) || { echo "falta valkey-cli"; exit 2; }
VA=$PUERTO VB=$((PUERTO + 1)) VC=$((PUERTO + 2)); PA=$((PUERTO + 11)) PB=$((PUERTO + 12))
PIDS=(); FALLAS=0; HECHO_WORKTREE=
R="$T/resultado.txt"; : > "$R"
di() { echo "$*" | tee -a "$R"; }
ok() { di "  bien   $*"; }
falla() { di "  FALLA  $*"; FALLAS=$((FALLAS + 1)); }
igual() { [[ "$2" == "$3" ]] && ok "$1 ($2)" || falla "$1: salió «$2», se esperaba «$3»"; }
limpiar() {
  for p in "${PIDS[@]:-}"; do [[ -n "$p" ]] && kill "$p" 2>/dev/null; done
  sleep 0.5
  for p in "${PIDS[@]:-}"; do [[ -n "$p" ]] && kill -9 "$p" 2>/dev/null; done
  [[ -n "$HECHO_WORKTREE" ]] && git -C "$REPO" worktree remove --force "$T/anterior" 2>/dev/null
  [[ "${CONSERVAR:-}" == 1 ]] && echo "Queda en $T" || rm -rf "$T"
}
trap limpiar EXIT

# --- Código de las dos versiones ---------------------------------------------
NUEVA_DIR=${NUEVA_DIR:-$REPO}
if [[ -z "${ANTERIOR_DIR:-}" ]]; then
  git -C "$REPO" worktree add -q --detach "$T/anterior" "$ANTERIOR" || { echo "no existe el ref $ANTERIOR"; exit 2; }
  HECHO_WORKTREE=1; ANTERIOR_DIR="$T/anterior"
fi
for d in "$ANTERIOR_DIR" "$NUEVA_DIR"; do
  [[ -d "$d/api/node_modules" ]] || (cd "$d/api" && pnpm install --frozen-lockfile >"$T/instalar.log" 2>&1) || { echo "pnpm install falló en $d; ver $T/instalar.log"; exit 2; }
done
di "anterior: $(git -C "$ANTERIOR_DIR" rev-parse --short HEAD) · nueva: $(git -C "$NUEVA_DIR" rev-parse --short HEAD) · $("$SERVIDOR" --version | cut -c1-40) · node $(node -v)"

# --- Valkey y API --------------------------------------------------------------
cli() { local p=$1; shift; "$CLI" -h 127.0.0.1 -p "$p" "$@"; }
valkey_en() { # puerto carpeta
  mkdir -p "$2"
  "$SERVIDOR" --port "$1" --bind 127.0.0.1 --dir "$2" --save '' --appendonly no --logfile "$2/valkey.log" &
  PIDS+=($!)
  for _ in $(seq 1 50); do [[ "$(cli "$1" ping 2>/dev/null)" == PONG ]] && return 0; sleep 0.1; done
  echo "Valkey no arrancó en $1"; exit 2
}
API_PID=
api() { # carpeta puerto bitácora [VAR=valor…]: deja el pid en API_PID. Un solo proceso, para poder cortarlo.
  local dir=$1 puerto=$2 log=$3; shift 3
  (cd "$dir/api" && exec env PORT="$puerto" ASISTENTE_BITACORA=0 "$@" node --import tsx src/index.ts >"$log" 2>&1) &
  API_PID=$!; PIDS+=("$API_PID")
}
espera_http() { for _ in $(seq 1 150); do curl -sf "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; return 1; }
espera_llave() { for _ in $(seq 1 300); do [[ "$(cli "$1" exists "$2")" == 1 ]] && return 0; sleep 0.2; done; return 1; }
apaga() { kill "$1" 2>/dev/null; for _ in $(seq 1 50); do kill -0 "$1" 2>/dev/null || break; sleep 0.1; done; kill -9 "$1" 2>/dev/null; wait "$1" 2>/dev/null; return 0; }
# El resumen sin su hora de corte, y dos cifras que tienen que dar lo mismo en las dos versiones.
# Sin la hora de corte y con las listas en orden fijo: Valkey no promete el orden de un set después de recargarlo.
resumen() { curl -s "$@" | node -e 'const o = (x) => Array.isArray(x) ? x.map(o).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, o(x[k])])) : x; const r = JSON.parse(require("fs").readFileSync(0, "utf8")); delete r.corte; console.log(JSON.stringify(o(r)))'; }
cifras() { grep -oE '"(personasUnicas|visitas|anormales|pendientesPatologia)":[0-9]+' | head -4 | tr '\n' ' '; }

# --- Inventario ------------------------------------------------------------------
# Una línea por llave: tipo, si caduca, huella del contenido en orden fijo y nombre.
cat > "$T/inventario.lua" <<'LUA'
local out, keys = {}, redis.call('KEYS', '*')
table.sort(keys)
for _, k in ipairs(keys) do
  local t, v = redis.call('TYPE', k).ok, '?'
  if t == 'string' then v = redis.call('GET', k)
  elseif t == 'hash' then local h, p = redis.call('HGETALL', k), {}
    for i = 1, #h, 2 do p[#p + 1] = h[i] .. '\1' .. h[i + 1] end
    table.sort(p); v = table.concat(p, '\2')
  elseif t == 'list' then v = table.concat(redis.call('LRANGE', k, 0, -1), '\2')
  elseif t == 'set' then local s = redis.call('SMEMBERS', k); table.sort(s); v = table.concat(s, '\2')
  elseif t == 'zset' then v = table.concat(redis.call('ZRANGE', k, 0, -1, 'WITHSCORES'), '\2')
  elseif t == 'stream' then local p = {}
    for _, e in ipairs(redis.call('XRANGE', k, '-', '+')) do p[#p + 1] = e[1] .. '\1' .. table.concat(e[2], '\1') end
    v = table.concat(p, '\2')
  end
  out[#out + 1] = t .. '\t' .. (redis.call('PTTL', k) >= 0 and 'caduca' or '-') .. '\t' .. redis.sha1hex(v) .. '\t' .. k
end
return out
LUA
# Una línea por ficha: id, idEira, idExterno, version, edad, edadEn, fusionadaEn y la huella de todo lo demás.
cat > "$T/fichas.lua" <<'LUA'
local out, keys = {}, redis.call('KEYS', 'paciente:*')
table.sort(keys)
local aparte = { idEira = true, idExterno = true, version = true, edadEn = true }
for _, k in ipairs(keys) do
  if redis.call('TYPE', k).ok == 'hash' then
    local h, p, c = redis.call('HGETALL', k), {}, {}
    for i = 1, #h, 2 do c[h[i]] = h[i + 1]; if not aparte[h[i]] then p[#p + 1] = h[i] .. '\1' .. h[i + 1] end end
    table.sort(p)
    local f = function(n) return c[n] or '-' end
    out[#out + 1] = table.concat({ f('id'), f('idEira'), f('idExterno'), f('version'), f('edad'), f('edadEn'), f('fusionadaEn'), redis.sha1hex(table.concat(p, '\2')) }, '\t')
  end
end
return out
LUA
inventario() { # puerto nombre: deja $T/<nombre>.llaves y $T/<nombre>.fichas y dice el resumen
  cli "$1" --eval "$T/inventario.lua" > "$T/$2.llaves"
  cli "$1" --eval "$T/fichas.lua" > "$T/$2.fichas"
  local tipos; tipos=$(cut -f1 "$T/$2.llaves" | sort | uniq -c | awk '{printf "%s %s, ", $2, $1}')
  di "  [$2] llaves $(wc -l < "$T/$2.llaves" | tr -d ' ') (${tipos%, }) · fichas $(wc -l < "$T/$2.fichas" | tr -d ' ') · en el set pacientes $(cli "$1" scard pacientes) · con idEira $(awk -F'\t' '$2 != "-"' "$T/$2.fichas" | wc -l | tr -d ' ') · con idExterno $(awk -F'\t' '$3 != "-"' "$T/$2.fichas" | wc -l | tr -d ' ') · unidas $(awk -F'\t' '$7 != "-"' "$T/$2.fichas" | wc -l | tr -d ' ') · huella $(shasum -a 256 "$T/$2.llaves" | cut -c1-16)"
}
# Qué familias de llaves cambiaron entre dos inventarios.
familias() { awk -F'\t' '{k = $4; gsub(/[0-9a-f]{8}-[0-9a-f-]{27}/, "<id>", k); sub(/:[^:<]*$/, ":…", k); print $1 " " k}' | sort | uniq -c | sort -rn | head -12 | awk '{printf "      %s\n", $0}'; }
cambios() { # antes después
  di "    llaves que ya no están: $(comm -23 <(cut -f4 "$T/$1.llaves" | sort) <(cut -f4 "$T/$2.llaves" | sort) | wc -l | tr -d ' ')"
  comm -23 <(cut -f4 "$T/$1.llaves" | sort) <(cut -f4 "$T/$2.llaves" | sort) | awk '{print "x\t-\t-\t" $0}' | familias | tee -a "$R"
  di "    llaves nuevas: $(comm -13 <(cut -f4 "$T/$1.llaves" | sort) <(cut -f4 "$T/$2.llaves" | sort) | wc -l | tr -d ' ')"
  comm -13 <(cut -f4 "$T/$1.llaves" | sort) <(cut -f4 "$T/$2.llaves" | sort) | awk '{print "+\t-\t-\t" $0}' | familias | tee -a "$R"
  di "    llaves con otro contenido: $(join -t$'\t' -1 4 -2 4 <(sort -t$'\t' -k4 "$T/$1.llaves") <(sort -t$'\t' -k4 "$T/$2.llaves") | awk -F'\t' '$4 != $7' | wc -l | tr -d ' ')"
  join -t$'\t' -1 4 -2 4 <(sort -t$'\t' -k4 "$T/$1.llaves") <(sort -t$'\t' -k4 "$T/$2.llaves") | awk -F'\t' '$4 != $7 {print $2 "\t-\t-\t" $1}' | familias | tee -a "$R"
}

# --- 1. Versión anterior con datos ---------------------------------------------
di; di "1. API anterior sobre un Valkey vacío"
valkey_en "$VA" "$T/a"
api "$ANTERIOR_DIR" "$PA" "$T/api-anterior.log" VALKEY_URL="redis://127.0.0.1:$VA"; ANT=$API_PID
espera_http "http://127.0.0.1:$PA/api/salud" || { echo "la API anterior no respondió; ver $T/api-anterior.log"; CONSERVAR=1; exit 1; }
(cd "$ANTERIOR_DIR/api" && API_URL="http://127.0.0.1:$PA/api" node --import tsx scripts/seed.ts) > "$T/seed.log" 2>&1 || falla "el seed falló: $(tail -2 "$T/seed.log")"
di "  seed: $(grep '^Total' "$T/seed.log")"
cat > "$T/extra.mjs" <<'JS'
// Lo que el seed no trae: fichas con idEira (en el alta y corregido después), edades sin fecha, un conflicto y una unión.
import { readFileSync } from 'node:fs';
const [api, seed, n] = [process.argv[2], process.argv[3], Number(process.argv[4])];
const sync = async (eventos, dispositivo = 'verificar-migracion') => {
  const r = await fetch(`${api}/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispositivo, eventos }) });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json();
};
const { pacientes } = JSON.parse(readFileSync(seed, 'utf8'));
const act = (p, campos, versionBase, k) => ({ llave: `vm:act:${k}:${p.id}`, tipo: 'actualizacion', actualizacion: { pacienteId: p.id, campos, versionBase, autor: 'enf-verifica' } });
const r1 = await sync(pacientes.slice(0, 12).map((p, i) => act(p, { idEira: `EIRA-SEED-${String(i + 1).padStart(3, '0')}` }, 1, 'a')));
// Una edad corregida después del alta: la migración la fecha con el día de la bitácora.
const conEdad = pacientes.find((p, i) => i >= 12 && p.edad !== undefined);
const r2 = await sync([act(conEdad, { edad: conEdad.edad + 1 }, 1, 'e')]);
// Con la versión de antes: queda en la cola de conflictos, con el idEira propuesto.
const r3 = await sync([act(pacientes[0], { idEira: 'EIRA-CONFLICTO', municipio: 'Otro municipio' }, 1, 'c')]);
// Una unión: la ficha unida conserva su hash, con idEira.
const cola = await (await fetch(`${api}/duplicados`)).json();
const par = cola.find((d) => d.a && d.b && pacientes.slice(0, 12).some((p) => p.id === d.b.id)) ?? cola[0];
const r4 = par ? await (await fetch(`${api}/duplicados/resolver`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ a: par.a.id, b: par.b.id, decision: 'unir' }) })).json() : null;
// Fichas generadas: apellidos distintos entre sí, la mitad con edad y la mitad con fecha de nacimiento.
const S = ['ba', 'ce', 'di', 'fo', 'gu', 'ja', 'le', 'mi', 'no', 'pu', 'ra', 'se', 'ti', 'vo', 'zu', 'cha', 'lle', 'ñi', 'xo', 'ru'];
const apellido = (i) => { let s = ''; for (let x = i + 8000; x > 0; x = Math.floor(x / S.length)) s += S[x % S.length]; return s[0].toUpperCase() + s.slice(1); };
const id = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
let aplicados = 0;
for (let desde = 0; desde < n; desde += 500) {
  const eventos = [];
  for (let i = desde; i < Math.min(n, desde + 500); i++) {
    eventos.push({ llave: `vm:alta:${i}`, tipo: 'alta', paciente: {
      id: id(i), folio: `VM-${i}`, nombre: ['Ana', 'Rosa', 'Luz', 'Irma', 'Elsa'][i % 5], apellidoPaterno: apellido(i), apellidoMaterno: apellido(i * 7 + 3),
      ...(i % 2 ? { edad: 30 + (i % 40) } : { nacimiento: `19${60 + (i % 35)}-0${1 + (i % 9)}-1${i % 9}` }),
      comunidad: ['Comunidad Ficticia Uno', 'Comunidad Ficticia Dos', 'Peña Ficticia'][i % 3], consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-verifica', creada: '2026-11-21T10:00:00Z',
      ...(i % 10 ? { idEira: `EIRA-VM-${String(i).padStart(6, '0')}` } : {}),
    } });
  }
  aplicados += (await sync(eventos)).aplicados;
}
console.log(JSON.stringify({ idEiraEnSeed: r1.aplicados, edadCorregida: r2.aplicados, conflictos: r3.conflictos?.length ?? 0, union: r4?.ok ?? false, unida: par?.b.id, generadas: aplicados }));
JS
EXTRA=$(node "$T/extra.mjs" "http://127.0.0.1:$PA/api" "$ANTERIOR_DIR/seed/pacientes.json" "$FICHAS" 2>&1) || falla "no se cargaron las fichas extra: $EXTRA"
di "  extra: $EXTRA"
MUESTRA=$(awk -F'"' '/"id"/ {print $4; exit}' "$ANTERIOR_DIR/seed/pacientes.json")
di "  ficha de muestra por la API anterior: $(curl -s "http://127.0.0.1:$PA/api/pacientes/$MUESTRA" | tr ',' '\n' | grep -E '"(idEira|idExterno|version)"' | tr '\n' ' ')"
resumen "http://127.0.0.1:$PA/api/resumen" > "$T/resumen-antes.json"; curl -s "http://127.0.0.1:$PA/api/resumen" > "$T/resumen-antes-crudo.json"
RESUMEN_ANTES=$(shasum -a 256 "$T/resumen-antes.json" | cut -c1-16); CIFRAS_ANTES=$(cifras < "$T/resumen-antes.json")
di "  resumen de la API anterior: $CIFRAS_ANTES"
apaga "$ANT"
inventario "$VA" antes
CONFLICTO=$(cli "$VA" zrange conflictos 0 0)
di "  conflicto en espera, propuesto: $(cli "$VA" hget "conflicto:$CONFLICTO" propuesto)"

# --- 2. Respaldo -------------------------------------------------------------------
di; di "2. Respaldo (valkey-cli --rdb, como scripts/respaldar.sh pero sin Docker ni age)"
cli "$VA" --rdb "$T/respaldo.rdb" >/dev/null 2>&1 && [[ -s "$T/respaldo.rdb" ]] && ok "respaldo de $(wc -c < "$T/respaldo.rdb" | tr -d ' ') bytes, sha256 $(shasum -a 256 "$T/respaldo.rdb" | cut -c1-16)" || falla "no se pudo respaldar"

# --- 3. Versión nueva sobre los mismos datos ---------------------------------------
di; di "3. API nueva, en producción, sobre esos mismos datos"
CONTRASENA=$(openssl rand -hex 24); CLAVE=$(openssl rand -base64 32)
cli "$VA" acl setuser api on ">$CONTRASENA" '~*' '&*' '+@all' >/dev/null
PROD=(NODE_ENV=production VALKEY_URL="redis://api:$CONTRASENA@127.0.0.1:$VA" CLAVE_DATOS="$CLAVE" ORGANIZACION=ejemplo)
TOTAL_ID=$(awk -F'\t' '$2 != "-"' "$T/antes.fichas" | wc -l | tr -d ' ')
CUENTA='local n = 0 for _, k in ipairs(redis.call("KEYS", "paciente:*")) do if redis.call("TYPE", k).ok == "hash" and redis.call("HEXISTS", k, ARGV[1]) == 1 then n = n + 1 end end return n'
api "$NUEVA_DIR" "$PB" "$T/api-nueva-1.log" "${PROD[@]}"; N1=$API_PID
# Se corta sin aviso (kill -9) en cuanto la primera ficha cambia de nombre.
while kill -0 "$N1" 2>/dev/null; do
  [[ "$(cli "$VA" eval "$CUENTA" 0 idExterno)" -gt 0 ]] && { kill -9 "$N1"; break; }
done
wait "$N1" 2>/dev/null
YA=$(cli "$VA" eval "$CUENTA" 0 idExterno); FALTAN=$(cli "$VA" eval "$CUENTA" 0 idEira); BANDERA=$(cli "$VA" exists migracion:edad-v1)
di "  al cortar: $YA fichas con idExterno, $FALTAN todavía con idEira, bandera migracion:edad-v1 = $BANDERA"
if [[ "$YA" -gt 0 && "$FALTAN" -gt 0 && "$BANDERA" == 0 ]]; then ok "la migración quedó cortada a la mitad"; else di "  aviso  no se alcanzó a cortar a la mitad (sube FICHAS); lo demás se comprueba igual"; fi
igual "cortada, no hay ficha con los dos nombres ni sin ninguno" "$((YA + FALTAN))" "$TOTAL_ID"
inventario "$VA" cortada

api "$NUEVA_DIR" "$PB" "$T/api-nueva-2.log" "${PROD[@]}"; N2=$API_PID
espera_llave "$VA" migracion:edad-v1 && espera_http "http://127.0.0.1:$PB/api/salud" && ok "arranca y termina de migrar: $(curl -s "http://127.0.0.1:$PB/api/salud")" || { falla "la API nueva no terminó de migrar: $(tail -5 "$T/api-nueva-2.log")"; }
for _ in $(seq 1 50); do grep -q '\[busqueda\] motor' "$T/api-nueva-2.log" && break; sleep 0.2; done
apaga "$N2"
inventario "$VA" migrada
di "  banderas: $(cli "$VA" keys 'migracion:*' | sort | tr '\n' ' ')"
di "  bitácora de la API: $(grep -E '^\[' "$T/api-nueva-2.log" | head -6 | tr '\n' '|')"

igual "ninguna ficha se pierde" "$(cut -f1 "$T/migrada.fichas" | shasum | cut -c1-12)" "$(cut -f1 "$T/antes.fichas" | shasum | cut -c1-12)"
igual "el set pacientes es el mismo" "$(awk -F'\t' '$4 == "pacientes" {print $3}' "$T/migrada.llaves")" "$(awk -F'\t' '$4 == "pacientes" {print $3}' "$T/antes.llaves")"
igual "estudios y visitas de cada ficha, sin cambios" "$(grep -E ':(estudios|visitas)$' "$T/migrada.llaves" | shasum | cut -c1-12)" "$(grep -E ':(estudios|visitas)$' "$T/antes.llaves" | shasum | cut -c1-12)"
igual "ya no queda idEira" "$(awk -F'\t' '$2 != "-"' "$T/migrada.fichas" | wc -l | tr -d ' ')" 0
igual "cada idEira quedó como idExterno, con el mismo valor" "$(cut -f1,3 "$T/migrada.fichas" | shasum | cut -c1-12)" "$(cut -f1,2 "$T/antes.fichas" | shasum | cut -c1-12)"
igual "los demás campos de cada ficha no cambian" "$(cut -f1,5,7,8 "$T/migrada.fichas" | shasum | cut -c1-12)" "$(cut -f1,5,7,8 "$T/antes.fichas" | shasum | cut -c1-12)"
di "  versión: $(join -t$'\t' <(cut -f1,4 "$T/antes.fichas") <(cut -f1,4 "$T/migrada.fichas") | awk -F'\t' '$2 != $3 {n++} END {print n + 0}') fichas con otra versión · edadEn: $(awk -F'\t' '$5 != "-" && $6 == "-"' "$T/antes.fichas" | wc -l | tr -d ' ') edades sin fecha antes, $(awk -F'\t' '$5 != "-" && $6 == "-"' "$T/migrada.fichas" | wc -l | tr -d ' ') después"
di "  conflicto en espera, propuesto: $(cli "$VA" hget "conflicto:$CONFLICTO" propuesto)"
di "  de antes a migrada:"; cambios antes migrada

di "  segunda arrancada"
api "$NUEVA_DIR" "$PB" "$T/api-nueva-3.log" "${PROD[@]}"; N3=$API_PID
espera_http "http://127.0.0.1:$PB/api/salud"; for _ in $(seq 1 50); do grep -q '\[busqueda\] motor' "$T/api-nueva-3.log" && break; sleep 0.2; done
apaga "$N3"
inventario "$VA" migrada2
cmp -s "$T/migrada.llaves" "$T/migrada2.llaves" && ok "la segunda arrancada no cambia ni una llave" || { falla "la segunda arrancada cambió la base"; cambios migrada migrada2; }

# Por la API, con una cuenta: lo que ve quien entra.
api "$NUEVA_DIR" "$PB" "$T/api-nueva-4.log" "${PROD[@]}"; N4=$API_PID
espera_http "http://127.0.0.1:$PB/api/salud"
PASE=$(cd "$NUEVA_DIR/api" && VALKEY_URL="redis://api:$CONTRASENA@127.0.0.1:$VA" node --import tsx scripts/usuario.ts alta verifica coordinacion "Cuenta de verificación" | sed 's/.*vez: //')
TOKEN=$(curl -s -X POST -H 'content-type: application/json' -d "{\"usuario\":\"verifica\",\"contrasena\":\"$PASE\"}" "http://127.0.0.1:$PB/api/sesion" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
VISTA=$(curl -s -H "authorization: Bearer $TOKEN" "http://127.0.0.1:$PB/api/pacientes/$MUESTRA" | tr ',' '\n' | grep -E '"(idEira|idExterno|version)"' | tr '\n' ' ')
di "  ficha de muestra por la API nueva: $VISTA"
[[ "$VISTA" == *'"idExterno":"EIRA-SEED-001"'* ]] && ok "la API nueva entrega el identificador como idExterno" || falla "la API nueva no entrega el idExterno de la ficha de muestra"
igual "el resumen de la API nueva da las mismas cifras" "$(resumen -H "authorization: Bearer $TOKEN" "http://127.0.0.1:$PB/api/resumen" | cifras)" "$CIFRAS_ANTES"
apaga "$N4"

# --- 4. Regreso: el respaldo en un Valkey limpio -----------------------------------
di; di "4. Regreso: respaldo en un Valkey limpio y API anterior"
mkdir -p "$T/b"; cp "$T/respaldo.rdb" "$T/b/dump.rdb"
valkey_en "$VB" "$T/b"
inventario "$VB" restaurada
cmp -s "$T/antes.llaves" "$T/restaurada.llaves" && cmp -s "$T/antes.fichas" "$T/restaurada.fichas" && ok "el inventario restaurado es idéntico al del paso 1, llave por llave" || { falla "el respaldo restaurado no coincide"; cambios antes restaurada; }
api "$ANTERIOR_DIR" "$PA" "$T/api-anterior-2.log" VALKEY_URL="redis://127.0.0.1:$VB"; ANT=$API_PID
espera_http "http://127.0.0.1:$PA/api/salud" && ok "la API anterior responde: $(curl -s "http://127.0.0.1:$PA/api/salud")" || falla "la API anterior no arrancó sobre el respaldo"
resumen "http://127.0.0.1:$PA/api/resumen" > "$T/resumen-restaurada.json"; curl -s "http://127.0.0.1:$PA/api/resumen" > "$T/resumen-restaurada-crudo.json"
igual "el resumen completo de la API anterior es el mismo" "$(shasum -a 256 "$T/resumen-restaurada.json" | cut -c1-16)" "$RESUMEN_ANTES"
VISTA=$(curl -s "http://127.0.0.1:$PA/api/pacientes/$MUESTRA" | tr ',' '\n' | grep -E '"(idEira|idExterno|version)"' | tr '\n' ' ')
[[ "$VISTA" == *'"idEira":"EIRA-SEED-001"'* ]] && ok "la ficha de muestra trae su idEira: $VISTA" || falla "la ficha de muestra no trae idEira: $VISTA"
(cd "$ANTERIOR_DIR/api" && API_URL="http://127.0.0.1:$PA/api" node --import tsx scripts/seed.ts) > "$T/seed-2.log" 2>&1
di "  seed otra vez: $(grep '^Total' "$T/seed-2.log")"
apaga "$ANT"

# --- 5. Sin ORGANIZACION -----------------------------------------------------------
di; di "5. Sin ORGANIZACION"
(cd "$NUEVA_DIR/api" && env PORT="$PB" NODE_ENV=production VALKEY_URL="redis://api:$CONTRASENA@127.0.0.1:$VA" CLAVE_DATOS="$CLAVE" node --import tsx src/index.ts) > "$T/sin-org-prod.log" 2>&1 & SIN=$!
for _ in $(seq 1 100); do kill -0 "$SIN" 2>/dev/null || break; sleep 0.1; done
if kill -0 "$SIN" 2>/dev/null; then kill -9 "$SIN"; falla "en producción arrancó sin ORGANIZACION"; else wait "$SIN"; igual "en producción no arranca; código de salida" "$?" 1; fi
di "    $(tr '\n' '|' < "$T/sin-org-prod.log")"
# Fuera de producción arranca avisando. Sobre otra copia del respaldo, sin CLAVE_DATOS: una migración completa, sin cortes.
mkdir -p "$T/c"; cp "$T/respaldo.rdb" "$T/c/dump.rdb"
valkey_en "$VC" "$T/c"
api "$NUEVA_DIR" "$PB" "$T/sin-org-local.log" VALKEY_URL="redis://127.0.0.1:$VC"; N5=$API_PID
espera_llave "$VC" migracion:edad-v1 && ok "fuera de producción arranca y migra" || falla "fuera de producción no migró: $(tail -3 "$T/sin-org-local.log")"
for _ in $(seq 1 50); do grep -q '\[busqueda\] motor' "$T/sin-org-local.log" && break; sleep 0.2; done
di "    $(grep -E '^\[(organizacion|cifrado|config)' "$T/sin-org-local.log" | tr '\n' '|')"
apaga "$N5"
inventario "$VC" directa
igual "sin cortes, las fichas quedan igual que con corte" "$(shasum "$T/directa.fichas" | cut -c1-12)" "$(shasum "$T/migrada.fichas" | cut -c1-12)"

# --- 6. La API anterior sobre la base migrada, sin restaurar -----------------------
di; di "6. API anterior sobre la base ya migrada (regresar el código sin restaurar)"
api "$ANTERIOR_DIR" "$PA" "$T/api-anterior-3.log" VALKEY_URL="redis://127.0.0.1:$VC"; ANT=$API_PID
if espera_http "http://127.0.0.1:$PA/api/salud"; then
  VISTA=$(curl -s "http://127.0.0.1:$PA/api/pacientes/$MUESTRA" | tr ',' '\n' | grep -E '"(idEira|idExterno|version)"' | tr '\n' ' ')
  di "  ficha de muestra: $VISTA"
  [[ "$VISTA" == *'"idEira"'* ]] && di "  la API anterior sigue entregando idEira" || di "  aviso  la API anterior arranca, pero ya no entrega idEira: el dato quedó como idExterno, un campo que ni esa versión ni la app instalada conocen. Regresar el código no basta: hay que restaurar el respaldo, y lo capturado después de migrar no viene en él."
else di "  la API anterior no arrancó sobre la base migrada: $(tail -3 "$T/api-anterior-3.log")"; fi
apaga "$ANT"

di; [[ "$FALLAS" == 0 ]] && di "Todo bien." || di "$FALLAS comprobaciones fallaron."
cp "$R" "${SALIDA:-/dev/null}" 2>/dev/null
exit "$((FALLAS > 0))"
