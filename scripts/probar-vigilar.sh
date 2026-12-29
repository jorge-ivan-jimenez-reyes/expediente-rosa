#!/usr/bin/env bash
# Prueba scripts/vigilar.sh contra una copia aparte: callado cuando todo está bien, y una línea
# por cada cosa que se rompe. No toca un despliegue existente: usa su propio proyecto, puerto y secretos.
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d)
export COMPOSE_PROJECT_NAME="expediente-rosa-vigilar-$$" COMPOSE_ENV_FILES=/dev/null
export ORGANIZACION=ejemplo VALKEY_CONTRASENA=$(openssl rand -hex 24) CLAVE_DATOS=$(openssl rand -base64 32) VERSION=prueba-vigilar-$$ PUERTO_API=${PUERTO_API:-$((20000 + $$ % 20000))}
export VIGILAR_ESTADO="$T/estado" DIR_DATOS="$T" RESPALDO_DIR= VIGILAR_AVISO_CMD= VIGILAR_MEMORIA_PCT=
dc() { docker compose -f compose.prod.yml "$@"; }
limpiar() { dc down -v --remove-orphans >/dev/null 2>&1 || true; docker rmi "expediente-rosa-api:$VERSION" >/dev/null 2>&1 || true; rm -rf "$T"; }
trap limpiar EXIT
ok() { echo "  ok   $1"; }
falla() { echo "  MAL  $1"; echo "--- vigilar.sh terminó en ${CODIGO:-?} y dijo:"; echo "${SALIDA:-}"; dc logs --tail 20; exit 1; }
valkey() { dc exec -T valkey sh -c 'REDISCLI_AUTH=$VALKEY_CONTRASENA valkey-cli --user api "$@"' _ "$@" 2>&1 | tr -d '\r'; }
# Un df de mentira: el disco real de quien corre la prueba no debe decidir el resultado.
mkdir "$T/bin" "$T/respaldos"
printf '#!/bin/sh\necho "Filesystem 1024-blocks Used Available Capacity Mounted on"\necho "/dev/prueba 100 0 0 ${DF_OCUPADO:-40}%% /"\n' > "$T/bin/df"; chmod +x "$T/bin/df"

# vigilar [VARIABLE=valor...]: deja lo que dijo en SALIDA y cómo terminó en CODIGO.
vigilar() { CODIGO=0; SALIDA=$(env PATH="$T/bin:$PATH" "$@" scripts/vigilar.sh 2>&1) || CODIGO=$?; }
callado() { local que=$1; shift; vigilar "$@"; [[ $CODIGO == 0 && -z "$SALIDA" ]] && ok "$que" || falla "$que: debía callar y terminar en 0"; }
# avisa QUÉ LÍNEAS PATRÓN [VARIABLE=valor...]
avisa() { local que=$1 lineas=$2 patron=$3; shift 3; vigilar "$@"
  [[ $CODIGO != 0 ]] || falla "$que: terminó en 0"
  [[ "$(wc -l <<<"$SALIDA" | tr -d ' ')" == "$lineas" ]] || falla "$que: esperaba $lineas líneas"
  grep -Eq "$patron" <<<"$SALIDA" && ok "$que" || falla "$que: no dice «$patron»"; }
# Un comando que tarda: cuenta en Lua. El nombre ficticio va de argumento para ver que no se filtra.
lento() { valkey EVAL "local i=0 while i<tonumber(ARGV[1]) do i=i+1 end return i" 0 "$1" Zoraida >/dev/null; }

dc build -q api
dc up -d --wait --wait-timeout 120 >/dev/null 2>&1 || falla "los servicios no quedaron sanos"

echo "Todo bien"
vigilar # la primera corrida solo toma la marca: el arranque pudo dejar algún comando lento
callado "no dice nada y termina en 0"

echo "Comandos lentos"
lento 1000
callado "uno rápido no cuenta"
lento 30000000; lento 30000000
avisa "dos de más de 50 ms son una sola línea" 1 "más de 50 ms desde la última revisión: 2; el más lento, EVAL, [0-9]+ ms"
[[ "$SALIDA" != *Zoraida* && "$SALIDA" != *30000000* ]] && ok "el aviso no lleva los argumentos del comando" || falla "el aviso filtra argumentos"
callado "lo ya avisado no se repite"

echo "Memoria, disco y respaldo"
avisa "memoria por encima del tope" 1 "Valkey usa [0-9]+ % de su memoria" VIGILAR_MEMORIA_PCT=0
avisa "menos de 15 % de disco libre" 1 "queda 14 % libre" DF_OCUPADO=86
callado "con 15 % libre todavía no" DF_OCUPADO=85
avisa "una carpeta de respaldos vacía" 1 "no hay ningún respaldo" RESPALDO_DIR="$T/respaldos"
touch "$T/respaldos/expediente-rosa-20261201T030000Z.rdb.age"
callado "un respaldo recién hecho" RESPALDO_DIR="$T/respaldos"
touch -t "$(perl -MPOSIX -e 'print strftime("%Y%m%d%H%M", localtime(time - 25 * 3600))')" "$T/respaldos/expediente-rosa-20261201T030000Z.rdb.age"
callado "uno de hace 25 horas" RESPALDO_DIR="$T/respaldos"
touch -t "$(perl -MPOSIX -e 'print strftime("%Y%m%d%H%M", localtime(time - 27 * 3600))')" "$T/respaldos/expediente-rosa-20261201T030000Z.rdb.age"
avisa "uno de hace 27 horas" 1 "más de 26 horas: expediente-rosa-20261201T030000Z.rdb.age" RESPALDO_DIR="$T/respaldos"

echo "Varios problemas y el aviso"
printf '#!/bin/sh\nprintf "%%s\\n" "$2" > "$1"\n' > "$T/bin/avisar"; chmod +x "$T/bin/avisar"
avisa "una línea por problema" 2 "queda 5 % libre" DF_OCUPADO=95 RESPALDO_DIR="$T/respaldos" VIGILAR_AVISO_CMD="$T/bin/avisar $T/aviso"
[[ "$(cat "$T/aviso")" == "$SALIDA" ]] && ok "VIGILAR_AVISO_CMD recibe el mismo texto" || falla "el aviso no llegó igual: $(cat "$T/aviso" 2>&1)"
rm "$T/aviso"
callado "sin problemas no se llama al aviso" VIGILAR_AVISO_CMD="$T/bin/avisar $T/aviso"
[[ ! -e "$T/aviso" ]] || falla "llamó al aviso sin problemas"
avisa "si el aviso falla, lo dice" 2 "el aviso no salió" DF_OCUPADO=95 VIGILAR_AVISO_CMD=false

echo "Servicios caídos"
dc stop api >/dev/null 2>&1
avisa "sin la API" 1 "la API no responde ok"
dc stop valkey >/dev/null 2>&1
avisa "sin la API ni Valkey" 2 "Valkey no responde"
dc up -d --wait --wait-timeout 120 >/dev/null 2>&1 || falla "los servicios no volvieron"
vigilar
callado "de vuelta, calla"
lento 30000000
avisa "tras reiniciar Valkey la cuenta de lentos empieza de nuevo" 1 "más de 50 ms desde la última revisión: 1;"

echo "Todo bien."
