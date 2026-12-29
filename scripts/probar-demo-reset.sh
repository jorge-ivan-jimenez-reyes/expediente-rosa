#!/usr/bin/env bash
# Prueba scripts/demo-prod-reset.sh contra compose.prod.yml: sin DEMO=1 no borra nada; con DEMO=1 deja
# exactamente las pacientes del seed (más la del humo) y las cuentas entran con sus contraseñas de siempre.
# No toca un despliegue existente: usa su propio proyecto, volúmenes, puerto y secretos.
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d)
export COMPOSE_PROJECT_NAME="${PROYECTO:-expediente-rosa-demo-$$}" COMPOSE_ENV_FILES=/dev/null
export ORGANIZACION=ejemplo VALKEY_CONTRASENA=$(openssl rand -hex 24) CLAVE_DATOS=$(openssl rand -base64 32) VERSION=prueba-demo-$$ PUERTO_API=${PUERTO_API:-$((20000 + $$ % 20000))}
export RESPALDO_DIR="$T/respaldos" RESPALDO_CONSERVAR=2 RESPALDO_S3= RESPALDO_LLAVE_PUBLICA=
unset DEMO DEMO_CUENTAS DEMO_SEED DEMO_URL
URL=http://127.0.0.1:$PUERTO_API/api
dc() { docker compose -f compose.prod.yml "$@"; }
limpiar() { dc --profile respaldo down -v --remove-orphans >/dev/null 2>&1 || true; docker rmi "expediente-rosa-api:$VERSION" >/dev/null 2>&1 || true; rm -rf "$T" "cuentas-de-prueba-$$.local"; }
trap limpiar EXIT
ok() { echo "  ok   $1"; }
falla() { echo "  MAL  $1"; tail -30 "$T/salida" 2>/dev/null; dc logs --tail 20; exit 1; }
igual() { [[ "$2" == "$3" ]] && ok "$1" || falla "$1: esperaba «$3», llegó «$2»"; }
codigo() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@" || true; }
valkey() { dc exec -T valkey sh -c 'REDISCLI_AUTH=$VALKEY_CONTRASENA valkey-cli --user api "$@"' _ "$@" 2>&1 | tr -d '\r'; }
usuario() { dc exec -T api node dist/usuario.js "$@" 2>&1 | tr -d '\r'; }
entra() { codigo -X POST -H 'content-type: application/json' -d "{\"usuario\":\"$1\",\"contrasena\":\"$2\"}" "$URL/sesion"; }
token() { curl -s -X POST -H 'content-type: application/json' -d "{\"usuario\":\"$1\",\"contrasena\":\"$2\"}" "$URL/sesion" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p'; }
alta() { codigo -X POST -H "authorization: Bearer $1" -H 'content-type: application/json' "$URL/sync" -d "$(printf '{"dispositivo":"prueba","eventos":[{"llave":"alta-de-prueba-%s","tipo":"alta","paciente":{"id":"7f1a1c52-3c0e-4a55-9d0b-%012d","folio":"T-%s","nombre":"Zoraida","apellidoPaterno":"Prueba%s","edad":50,"comunidad":"Tuxpan","consentimiento":"2026-12-23","creadaPor":"x","creada":"2026-12-23"}}]}' "$2" "$2" "$2" "$2")"; }
reiniciar() { scripts/demo-prod-reset.sh >"$T/salida" 2>&1; }
# Todas las llaves, y desde cuándo corren los contenedores: si el script borró, escribió o reinició algo, cambia.
estado() { valkey EVAL "local c,t='0',{} repeat local r=redis.call('SCAN',c,'COUNT',1000) c=r[1] for _,k in ipairs(r[2]) do t[#t+1]=k end until c=='0' table.sort(t) return t" 0
  docker inspect --format '{{.State.StartedAt}}' "$(dc ps -q valkey)" "$(dc ps -q api)"; }
rechaza() { local que=$1 porque=$2 antes; antes=$(estado)
  if reiniciar; then falla "corrió: $que"; fi
  grep -q "$porque" "$T/salida" || falla "$que: falló por otra razón"
  [[ "$(estado)" == "$antes" ]] && ok "$que: se niega y no toca nada" || falla "$que: cambió la base o reinició algo"; }
HUMO_ID=4855b0f0-0000-4000-8000-00000000f1c7
esperadas() { { node -e 'for (const p of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).pacientes) console.log(p.id)' "$1"; echo "$HUMO_ID"; } | sort; }

docker build -q -t expediente-rosa-age:1.4.0 despliegue/age >/dev/null
dc build -q api
dc up -d --wait --wait-timeout 120 >/dev/null 2>&1 || falla "los servicios no quedaron sanos"

# Las contraseñas viven fuera del repo y no cambian entre una corrida y otra.
(umask 077; cat > "$T/cuentas.txt" <<FIN
# login rol contraseña [Nombre completo]
enfermera enfermeria $(openssl rand -hex 8) Rocío Hernández (ficticia)
medico medico $(openssl rand -hex 8)
coordinacion coordinacion $(openssl rand -hex 8) Ana López (ficticia)
patologia patologia $(openssl rand -hex 8)
FIN
)
clave() { awk -v l="$1" '$1==l{print $3}' "$T/cuentas.txt"; }

echo "Una base que no es de demostración"
CLAVE=$(usuario alta persona coordinacion "Persona de verdad" | sed 's/.*vez: //')
TOKEN=$(token persona "$CLAVE")
igual "guarda un alta" "$(alta "$TOKEN" 1)" 200
rechaza "sin DEMO" "no trae DEMO=1"
export DEMO=0 DEMO_CUENTAS="$T/cuentas.txt"
rechaza "con DEMO=0" "no trae DEMO=1"
export DEMO=1 DEMO_CUENTAS=
rechaza "sin archivo de cuentas" "DEMO_CUENTAS no apunta"
cp "$T/cuentas.txt" ./cuentas-de-prueba-$$.local; export DEMO_CUENTAS="$PWD/cuentas-de-prueba-$$.local"
rechaza "con las contraseñas dentro del repo" "fuera del repo"
grep -v coordinacion "$T/cuentas.txt" > "$T/sin-coordinacion.txt"; export DEMO_CUENTAS="$T/sin-coordinacion.txt"
rechaza "sin cuenta de coordinación" "necesita una cuenta de coordinacion"
export DEMO_CUENTAS="$T/cuentas.txt"
rechaza "con DEMO=1 y una cuenta que no es de la demostración" "cuentas que no están en el archivo"
igual "la paciente y la sesión de antes siguen ahí" "$(codigo -H "authorization: Bearer $TOKEN" "$URL/pacientes/7f1a1c52-3c0e-4a55-9d0b-000000000001")" 200

echo "Servidor de demostración"
usuario baja persona >/dev/null
reiniciar || falla "no reinició la demostración"
igual "quedan las pacientes del seed y la del humo, ni una más" "$(valkey SMEMBERS pacientes | sort)" "$(esperadas seed/pacientes.json)"
igual "la sesión de antes ya no vale" "$(codigo -H "authorization: Bearer $TOKEN" "$URL/sesion")" 401
for c in enfermera medico coordinacion patologia; do igual "$c entra con su contraseña" "$(entra "$c" "$(clave "$c")")" 200; done
igual "sin respaldo configurado, no respalda" "$(ls "$RESPALDO_DIR" 2>/dev/null | wc -l | tr -d ' ')" 0
[[ "$(cat "$T/salida")" != *"$(clave coordinacion)"* ]] && ok "la salida no trae contraseñas" || falla "la salida trae una contraseña"

echo "Otra vez, como en cron, con respaldo"
export RESPALDO_LLAVE_PUBLICA=$(docker run --rm --entrypoint /age-keygen expediente-rosa-age:1.4.0 2>/dev/null | sed -n 's/^# public key: //p')
igual "alguien deja una paciente de más" "$(alta "$(token enfermera "$(clave enfermera)")" 2)" 200
EPOCA=$(valkey GET epoca)
reiniciar || falla "no reinició por segunda vez"
igual "vuelve a quedar igual" "$(valkey SMEMBERS pacientes | sort)" "$(esperadas seed/pacientes.json)"
for c in enfermera medico coordinacion patologia; do igual "$c entra con la misma contraseña" "$(entra "$c" "$(clave "$c")")" 200; done
igual "antes de borrar hizo un respaldo cifrado" "$(ls "$RESPALDO_DIR" | grep -c '\.rdb\.age$')" 1
[[ "$(valkey GET epoca)" != "$EPOCA" ]] && ok "la época es otra: los teléfonos ven que la base cambió" || falla "la época no cambió"

echo "Con otro seed"
export DEMO_SEED=seed/demo-minimo.json RESPALDO_LLAVE_PUBLICA=
reiniciar || falla "no reinició con DEMO_SEED"
igual "carga el archivo de DEMO_SEED" "$(valkey SMEMBERS pacientes | sort)" "$(esperadas seed/demo-minimo.json)"
echo "Todo bien."
