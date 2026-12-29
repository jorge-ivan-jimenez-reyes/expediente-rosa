#!/usr/bin/env bash
# Arranca el Valkey de compose.prod.yml con cada tamaño de la plantilla de AWS y comprueba que
# tomó ese maxmemory y ese tope, y que no arranca con un maxmemory que no cabe en el contenedor.
# No toca un despliegue existente: usa su propio nombre de proyecto y sus volúmenes.
set -euo pipefail
cd "$(dirname "$0")/.."
export VALKEY_CONTRASENA=$(openssl rand -hex 24) CLAVE_DATOS=no-se-usa ORGANIZACION=ejemplo VERSION=tamanos-$$
P=${PROYECTO:-expediente-rosa-tamanos-$$}
# --env-file /dev/null: no leer un .env real que esté en la carpeta.
dc() { docker compose --env-file /dev/null -p "$P" -f compose.prod.yml "$@"; }
trap 'dc down -v --remove-orphans >/dev/null 2>&1 || true' EXIT
ok() { echo "  ok   $1"; }
falla() { echo "  MAL  $1"; dc logs --tail 20 valkey 2>&1 || true; exit 1; }
igual() { [[ "$2" == "$3" ]] && ok "$1" || falla "$1: esperaba «$3», llegó «$2»"; }
# 512mb, 1gb, 512m o 1g, en bytes.
bytes() { local n=${1%%[a-z]*}; [[ $1 == *g* ]] && n=$((n * 1024)); echo $((n * 1024 * 1024)); }
# La cuenta api no puede leer la configuración (CONFIG GET): INFO da el mismo maxmemory, en bytes.
maxmemory() { dc exec -T valkey sh -c 'REDISCLI_AUTH=$VALKEY_CONTRASENA valkey-cli --user api INFO memory' | tr -d '\r' | sed -n 's/^maxmemory://p'; }
tope_api() { dc config | awk '/^  [a-z]+:$/ { api = ($1 == "api:") } api && /mem_limit:/ { gsub(/"/, "", $2); print $2 }'; }

probar() { # nombre maxmemory tope_valkey tope_api; vacíos = lo que trae compose.prod.yml sin ajustes
  echo "$1"
  if [[ -n "$2" ]]; then export VALKEY_MAXMEMORY=$2 VALKEY_MEM_LIMIT=$3 API_MEM_LIMIT=$4; else unset VALKEY_MAXMEMORY VALKEY_MEM_LIMIT API_MEM_LIMIT; fi
  dc up -d --wait --wait-timeout 60 valkey >/dev/null 2>&1 || falla "Valkey no arrancó"
  igual "maxmemory ${2:-512mb}" "$(maxmemory)" "$(bytes "${2:-512mb}")"
  igual "tope de Valkey ${3:-1g}" "$(docker inspect "$(dc ps -q valkey)" --format '{{.HostConfig.Memory}}')" "$(bytes "${3:-1g}")"
  igual "tope de la API ${4:-512m}" "$(tope_api)" "$(bytes "${4:-512m}")"
}

probar "Sin ajustes en .env" "" "" ""
TAMANOS=$(sed -n 's/^    \([a-z]*\): { Maquina: [^,]*, ValkeyMaxmemory: \([^,]*\), ValkeyMemLimit: \([^,]*\), ApiMemLimit: \([^ ]*\) }$/\1 \2 \3 \4/p' despliegue/aws/expediente-rosa.yml)
igual "la plantilla trae tres tamaños" "$(echo "$TAMANOS" | cut -d' ' -f1 | xargs)" "chica mediana grande"
while read -r nombre maxmemory tope api; do probar "Tamaño $nombre" "$maxmemory" "$tope" "$api"; done <<<"$TAMANOS"
igual "chica es lo mismo que no poner nada" "$(echo "$TAMANOS" | sed -n 's/^chica //p')" "512mb 1g 512m"

echo "Ajustes que no arrancan"
dc down >/dev/null 2>&1
rechaza() { # qué, maxmemory, tope, lo que tiene que decir
  local salida
  if salida=$(VALKEY_MAXMEMORY=$2 VALKEY_MEM_LIMIT=$3 dc run --rm --no-deps -T valkey 2>&1 </dev/null); then falla "arrancó con $1"; fi
  [[ "$salida" == *"$4"* ]] && ok "no arranca con $1" || falla "con $1 no dijo por qué: $salida"
}
rechaza "maxmemory igual al tope" 1gb 1g "tiene que ser menor que VALKEY_MEM_LIMIT"
rechaza "maxmemory igual al tope, en megas" 1024mb 1024m "tiene que ser menor que VALKEY_MEM_LIMIT"
rechaza "maxmemory mayor que el tope" 2gb 1g "tiene que ser menor que VALKEY_MEM_LIMIT"
rechaza "maxmemory en unidades de Docker" 512m 1g "VALKEY_MAXMEMORY (512m) se escribe como"
rechaza "el tope en unidades de Valkey" 512mb 1gb "VALKEY_MEM_LIMIT (1gb) se escribe como"
echo "Todo bien."
