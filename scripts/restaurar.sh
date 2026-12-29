#!/usr/bin/env bash
# Restaura un respaldo de scripts/respaldar.sh.
#   scripts/restaurar.sh --llave ARCHIVO [--reemplazar] RESPALDO.rdb.age
# Carga y revisa el respaldo en un Valkey aparte antes de detener nada. Si algo no cuadra, la
# base queda como estaba. Con --reemplazar, la base anterior se aparta; no se borra.
# Un respaldo trae las sesiones, bajas y contraseñas de ese día: aquí se cierran todas las sesiones
# y se suspenden todas las cuentas, antes de que la API pueda leer la base. Se reactivan con usuario.js.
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
toma_candado; trap suelta_candado EXIT

[[ -f "$RESPALDO.sha256" ]] || falla "falta $RESPALDO.sha256"
[[ "$(cut -d' ' -f1 "$RESPALDO.sha256")" == "$(openssl dgst -sha256 -r < "$RESPALDO" | cut -d' ' -f1)" ]] || falla "$RESPALDO no coincide con su .sha256: está dañado o incompleto"

if [[ -z "$REEMPLAZAR" ]]; then
  dc up -d --wait valkey || falla "Valkey no arranca, así que no se sabe si hay datos. Para apartar lo que haya: --reemplazar"
  [[ "$(con_datos)" == no ]] || falla "la base ya tiene datos. Para apartarla y poner el respaldo: --reemplazar"
fi

trap 'en_datos -c "rm -rf /data/restaurando" </dev/null || true; suelta_candado' EXIT
dc run --rm -T --user "$(id -u):$(id -g)" -v "$LLAVE:/llave:ro" age -d -i /llave < "$RESPALDO" \
  | en_datos -c 'rm -rf /data/restaurando && mkdir /data/restaurando && cat > /data/restaurando/dump.rdb' \
  || falla "no se pudo descifrar: otra llave, o el archivo está incompleto"

# Valkey con appendonly ignora un dump.rdb suelto y arrancaría vacío. Por eso se carga sin AOF,
# se activa y se guarda el AOF ya escrito. Imprime las cuentas y un valor cifrado de muestra.
# Antes de escribir ese AOF se cierra lo que el respaldo revive: así no hay un momento en que la base
# restaurada sirva para entrar, aunque este script se corte o alguien prenda la API a mano.
REVISION=$(en_datos -s "$(openssl rand -hex 16)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" <<'SH'
set -eu
cd /data/restaurando
cli() { valkey-cli -s /run/valkey/restaurar.sock "$@" | tr -d '\r'; }
valkey-server --port 0 --unixsocket /run/valkey/restaurar.sock --dir "$PWD" --save '' --appendonly no --logfile "$PWD/log" &
until [ "$(cli ping 2>/dev/null)" = PONG ]; do kill -0 $! 2>/dev/null || { tail -5 log >&2; exit 1; }; sleep 0.2; done
# Sin `generacion` tampoco entra una versión de la API que no conozca `suspendida`. La época nueva les
# dice a los teléfonos que esta base no tiene lo que mandaron después del respaldo.
cli eval "local c,n='0',0 repeat local r=redis.call('SCAN',c,'COUNT',1000) c=r[1]
  for _,k in ipairs(r[2]) do
    if k:sub(1,7)=='sesion:' or k:sub(1,12)=='dispositivo:' then redis.call('DEL',k)
    elseif k:sub(1,8)=='usuario:' then redis.call('HSET',k,'suspendida',ARGV[2]) redis.call('HDEL',k,'generacion') end
  end until c=='0'
  redis.call('SET','epoca',ARGV[1])
  repeat local r=redis.call('SCAN',c,'COUNT',1000) c=r[1]
  for _,k in ipairs(r[2]) do
    if k:sub(1,7)=='sesion:' or k:sub(1,12)=='dispositivo:' then return 'quedó una sesión' end
    if k:sub(1,8)=='usuario:' and redis.call('HEXISTS',k,'suspendida')==1 and redis.call('HEXISTS',k,'generacion')==0 then n=n+1
    elseif k:sub(1,8)=='usuario:' then return 'quedó una cuenta activa' end
  end until c=='0'
  return 'cerrado '..n" 0 "$1" "$2"
cli config set appendonly yes >/dev/null
while cli info persistence | grep -qE '^aof_rewrite_(in_progress|scheduled):1'; do sleep 0.2; done
cli info persistence | grep -q '^aof_last_bgrewrite_status:ok' || { tail -5 log >&2; exit 1; }
cli info keyspace
cli eval "local t=redis.call('GET','migracion:llave') if t then return 'muestra '..t end
  local n=0 local vistas={} local b='[%w+/]' local forma='enc:v1:'..b:rep(16)..':'..b:rep(22)..'==:'..b..'*=*'
  for _,tipo in ipairs({'hash','list'}) do local c='0' repeat local r=redis.call('SCAN',c,'COUNT',1000,'TYPE',tipo) c=r[1]
  for _,k in ipairs(r[2]) do for _,x in ipairs(tipo=='hash' and redis.call('HVALS',k) or redis.call('LRANGE',k,0,-1)) do
  for m in x:gmatch(forma) do if #m<20000 then n=n+1 vistas[n]='muestra '..m if n==200 then return vistas end end end end end until c=='0' end return vistas" 0
cli shutdown nosave
wait
rm dump.rdb log
SH
) || falla "Valkey no pudo cargar el respaldo"
ESPERADAS=$(cuentas <<<"$REVISION")
MUESTRA=$(sed -n 's/^muestra //p' <<<"$REVISION")
SUSPENDIDAS=$(sed -n 's/^cerrado \([0-9]*\)$/\1/p' <<<"$REVISION")
[[ -n "$SUSPENDIDAS" ]] || falla "no se pudieron cerrar las sesiones y cuentas del respaldo"

# Una máquina nueva nace con otra CLAVE_DATOS. Con ella, la API mostraría las notas como
# ilegibles y guardaría las nuevas con la llave equivocada.
if [[ -n "$MUESTRA" ]]; then
  # Una base vieja puede mezclar llaves: hasta 200 muestras, y tiene que abrir al menos la mitad, como al arrancar la API.
  dc run --rm --no-deps -T --entrypoint node api --input-type=module -e '
    import { createDecipheriv } from "node:crypto";
    import { readFileSync } from "node:fs";
    let cerrados = 0;
    const muestras = readFileSync(0, "utf8").trim().split("\n");
    for (const m of muestras) try {
    const [iv, tag, datos] = m.slice(7).split(":").map((x) => Buffer.from(x, "base64"));
    const d = createDecipheriv("aes-256-gcm", Buffer.from(process.env.CLAVE_DATOS, "base64"), iv).setAuthTag(tag);
    d.update(datos); d.final();
    } catch { cerrados++; }
    process.exit(cerrados > muestras.length - cerrados ? 1 : 0);' <<<"$MUESTRA" || falla "la CLAVE_DATOS no es la de este respaldo. Pon en .env la que se guardó fuera del servidor"
else
  echo "Aviso: el respaldo no trae campos cifrados; no se pudo comprobar CLAVE_DATOS" >&2
fi

trap suelta_candado EXIT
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
echo "Nadie puede entrar todavía: se cerraron las sesiones y quedaron suspendidas las $SUSPENDIDAS cuentas. Mira la lista, repite las bajas posteriores al respaldo y reactiva:"
echo "  docker compose -f compose.prod.yml exec api node dist/usuario.js lista"
