#!/usr/bin/env bash
# Restaura un respaldo de scripts/respaldar.sh.
#   scripts/restaurar.sh --llave ARCHIVO [--reemplazar] RESPALDO.rdb.age
# Carga y revisa el respaldo en un Valkey aparte antes de detener nada. Si algo no cuadra, la
# base queda como estaba. Con --reemplazar, la base anterior se aparta; no se borra.
set -euo pipefail
source "$(dirname "$0")/respaldo-comun.sh"
en_datos() { dc run --rm --no-deps -T --entrypoint sh valkey "$@"; }
# "db0 123" por base, sin contar lo que vence solo (sesiones, intentos).
cuentas() { tr -d '\r' | sed -n 's/^\(db[0-9]*\):keys=\([0-9]*\),expires=\([0-9]*\).*/\1 \2 \3/p' | awk '{print $1, $2 - $3}'; }

LLAVE= REEMPLAZAR= RESPALDO=
while (( $# )); do
  case "$1" in
    --llave) LLAVE=${2:-}; shift ;;
    --reemplazar) REEMPLAZAR=1 ;;
    *) RESPALDO=$1 ;;
  esac
  shift || true
done
[[ -f "$LLAVE" && -f "$RESPALDO" ]] || falla "uso: scripts/restaurar.sh --llave ARCHIVO [--reemplazar] RESPALDO.rdb.age"
LLAVE=$(realpath "$LLAVE"); RESPALDO=$(realpath "$RESPALDO")
cd "$(dirname "$0")/.."

[[ -f "$RESPALDO.sha256" ]] || falla "falta $RESPALDO.sha256"
[[ "$(cut -d' ' -f1 "$RESPALDO.sha256")" == "$(openssl dgst -sha256 -r < "$RESPALDO" | cut -d' ' -f1)" ]] || falla "$RESPALDO no coincide con su .sha256: está dañado o incompleto"

if [[ -z "$REEMPLAZAR" ]]; then
  dc up -d --wait valkey || falla "Valkey no arranca, así que no se sabe si hay datos. Para apartar lo que haya: --reemplazar"
  [[ "$(con_datos)" == no ]] || falla "la base ya tiene datos. Para apartarla y poner el respaldo: --reemplazar"
fi

trap 'en_datos -c "rm -rf /data/restaurando" </dev/null || true' EXIT
dc run --rm -T --user "$(id -u):$(id -g)" -v "$LLAVE:/llave:ro" age -d -i /llave < "$RESPALDO" \
  | en_datos -c 'rm -rf /data/restaurando && mkdir /data/restaurando && cat > /data/restaurando/dump.rdb' \
  || falla "no se pudo descifrar: otra llave, o el archivo está incompleto"

# Valkey con appendonly ignora un dump.rdb suelto y arrancaría vacío. Por eso se carga sin AOF,
# se activa y se guarda el AOF ya escrito. Imprime las cuentas y un valor cifrado de muestra.
REVISION=$(en_datos -s <<'SH'
set -eu
cd /data/restaurando
cli() { valkey-cli -s /run/valkey/restaurar.sock "$@" | tr -d '\r'; }
valkey-server --port 0 --unixsocket /run/valkey/restaurar.sock --dir "$PWD" --save '' --appendonly no --logfile "$PWD/log" &
until [ "$(cli ping 2>/dev/null)" = PONG ]; do kill -0 $! 2>/dev/null || { tail -5 log >&2; exit 1; }; sleep 0.2; done
cli config set appendonly yes >/dev/null
while cli info persistence | grep -qE '^aof_rewrite_(in_progress|scheduled):1'; do sleep 0.2; done
cli info persistence | grep -q '^aof_last_bgrewrite_status:ok' || { tail -5 log >&2; exit 1; }
cli info keyspace
cli eval "local c='0' repeat local r=redis.call('SCAN',c,'COUNT',1000,'TYPE','hash') c=r[1]
  for _,k in ipairs(r[2]) do for _,x in ipairs(redis.call('HVALS',k)) do if x:sub(1,7)=='enc:v1:' then return 'muestra '..x end end end
  until c=='0' return ''" 0
cli shutdown nosave
wait
rm dump.rdb log
SH
) || falla "Valkey no pudo cargar el respaldo"
ESPERADAS=$(cuentas <<<"$REVISION")
MUESTRA=$(sed -n 's/^muestra //p' <<<"$REVISION")

# Una máquina nueva nace con otra CLAVE_DATOS. Con ella, la API mostraría las notas como
# ilegibles y guardaría las nuevas con la llave equivocada.
if [[ -n "$MUESTRA" ]]; then
  dc run --rm --no-deps -T -e MUESTRA="$MUESTRA" --entrypoint node api --input-type=module -e '
    import { createDecipheriv } from "node:crypto";
    const [iv, tag, datos] = process.env.MUESTRA.slice(7).split(":").map((x) => Buffer.from(x, "base64"));
    const d = createDecipheriv("aes-256-gcm", Buffer.from(process.env.CLAVE_DATOS, "base64"), iv).setAuthTag(tag);
    d.update(datos); d.final();' </dev/null || falla "la CLAVE_DATOS no es la de este respaldo. Pon en .env la que se guardó fuera del servidor"
else
  echo "Aviso: el respaldo no trae campos cifrados; no se pudo comprobar CLAVE_DATOS" >&2
fi

trap - EXIT
APARTE=/data/anterior-$(date -u +%Y%m%dT%H%M%SZ)
dc stop api valkey
en_datos -s "$APARTE" <<'SH' || falla "no se pudo cambiar la base; la anterior está en el volumen, en $APARTE"
set -eu
mkdir "$1"
for x in appendonlydir dump.rdb; do [ ! -e "/data/$x" ] || mv "/data/$x" "$1/"; done
mv /data/restaurando/appendonlydir /data/
rm -r /data/restaurando
sync
SH
dc up -d --wait valkey
QUEDARON=$(api_valkey INFO keyspace | cuentas)
[[ "$QUEDARON" == "$ESPERADAS" ]] || falla "las cuentas no cuadran: esperaba «$ESPERADAS», hay «$QUEDARON». La API queda detenida; la base anterior está en $APARTE"
dc up -d --wait api
echo "Restaurado: $ESPERADAS llaves. La base anterior quedó en $APARTE; bórrala cuando ya no haga falta."
