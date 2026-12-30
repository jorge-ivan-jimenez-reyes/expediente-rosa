#!/usr/bin/env bash
# Levanta compose.prod.yml con secretos desechables y comprueba lo que prometen los documentos.
# No toca un despliegue existente: usa su propio nombre de proyecto, sus volúmenes y su puerto.
set -euo pipefail
cd "$(dirname "$0")/.."
export ORGANIZACION=ejemplo VALKEY_CONTRASENA=$(openssl rand -hex 24) CLAVE_DATOS=$(openssl rand -base64 32) VERSION=prueba-$$ PUERTO_API=${PUERTO_API:-$((20000 + $$ % 20000))}
P="expediente-rosa-prueba-$$"
# --env-file /dev/null: no leer un .env real que esté en la carpeta.
dc() { docker compose --env-file /dev/null -p "$P" -f compose.prod.yml "$@"; }
URL=http://127.0.0.1:$PUERTO_API/api
OTRA=$(mktemp -d)
trap 'rm -f "$OTRA"/otra.json "$OTRA"/mala.json; rmdir "$OTRA"; dc down -v --remove-orphans >/dev/null 2>&1 || true; docker rmi "expediente-rosa-api:$VERSION" >/dev/null 2>&1 || true' EXIT
ok() { echo "  ok   $1"; }
falla() { echo "  MAL  $1"; dc logs --tail 30; exit 1; }
igual() { [[ "$2" == "$3" ]] && ok "$1" || falla "$1: esperaba «$3», llegó «$2»"; }
codigo() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
esperar() { for _ in $(seq 1 60); do [[ "$(codigo --max-time 2 "$URL/salud")" == 200 ]] && return; sleep 0.5; done; falla "la API no respondió"; }
valkey() { dc exec -T valkey sh -c 'REDISCLI_AUTH=$VALKEY_CONTRASENA valkey-cli --user api "$@"' _ "$@" 2>&1; }

dc build -q api
dc up -d --wait --wait-timeout 60 2>&1 | grep -iE "error|unhealthy" || true
dc up -d --wait --wait-timeout 30 >/dev/null 2>&1 || falla "los servicios no quedaron sanos"

echo "Red y cuentas"
igual "Valkey no publica puertos" "$(docker inspect "$(dc ps -q valkey)" --format '{{len .HostConfig.PortBindings}}')" 0
igual "la API solo escucha en 127.0.0.1" "$(dc port api 8787)" "127.0.0.1:$PUERTO_API"
[[ "$(dc exec -T valkey valkey-cli ping 2>&1)" == *NOAUTH* ]] && ok "Valkey rechaza sin contraseña" || falla "Valkey responde sin contraseña"
for c in "FLUSHALL" "CONFIG GET dir" "SHUTDOWN" "KEYS paciente"; do
  [[ "$(valkey $c)" == *NOPERM* ]] && ok "la cuenta api no puede: $c" || falla "la cuenta api puede: $c"
done
igual "nada se expulsa por memoria" "$(valkey INFO memory | tr -d '\r' | sed -n 's/^maxmemory_policy://p')" noeviction
# La cuenta api no puede leer la configuración: se mira el archivo con el que arrancó y que el AOF esté encendido.
igual "lo confirmado se escribe antes de contestar" "$(dc exec -T valkey sed -n 's/^appendfsync //p' /etc/valkey/valkey.conf | tr -d '\r')" always
igual "el AOF está encendido" "$(valkey INFO persistence | tr -d '\r' | sed -n 's/^aof_enabled://p')" 1
igual "la API no corre como root" "$(dc exec -T api id -un | tr -d '\r')" node

echo "Sesión y datos"
for r in pacientes duplicados bitacora resumen; do igual "sin sesión, /$r" "$(codigo "$URL/$r")" 401; done
igual "sin sesión, POST /sync" "$(codigo -X POST -H 'content-type: application/json' -d '{}' "$URL/sync")" 401
CLAVE=$(dc exec -T api node dist/usuario.js alta prueba enfermeria "Cuenta de prueba" | sed 's/.*vez: //' | tr -d '\r')
dc exec -T api node dist/usuario.js comunidades prueba --todas >/dev/null # una cuenta nueva no ve pacientes hasta que se le asignan
TOKEN=$(curl -s -X POST -H 'content-type: application/json' -d "{\"usuario\":\"prueba\",\"contrasena\":\"$CLAVE\"}" "$URL/sesion" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
[[ -n "$TOKEN" ]] && ok "una cuenta nueva entra" || falla "la cuenta no pudo entrar"
PID=7f1a1c52-3c0e-4a55-9d0b-0a6f5b1f0001
CON=(-H "authorization: Bearer $TOKEN" -H 'content-type: application/json')
alta() { printf '{"dispositivo":"prueba","eventos":[{"llave":"%s","tipo":"alta","paciente":{"id":"%s","folio":"T-1","nombre":"Zoraida","apellidoPaterno":"Prueba","edad":50,"comunidad":"Tuxpan","consentimiento":"2026-12-23","creadaPor":"x","creada":"2026-12-23"}}]}' "$1" "$2"; }
igual "guarda un alta" "$(codigo -X POST "${CON[@]}" -d "$(alta llave-de-prueba-1 "$PID")" "$URL/sync")" 200
[[ "$(valkey HGET "paciente:$PID" consentimiento)" == enc:v1:* ]] && ok "el consentimiento queda cifrado" || falla "el consentimiento quedó en claro"

# Unir corre con la cuenta de permisos recortados: aquí se ve si le falta alguno.
PID2=7f1a1c52-3c0e-4a55-9d0b-0a6f5b1f0002
igual "guarda otra alta" "$(codigo -X POST "${CON[@]}" -d "$(alta llave-de-prueba-2 "$PID2")" "$URL/sync")" 200
JEFA=$(dc exec -T api node dist/usuario.js alta jefa coordinacion "Coordinación de prueba" | sed 's/.*vez: //' | tr -d '\r')
TJ=$(curl -s -X POST -H 'content-type: application/json' -d "{\"usuario\":\"jefa\",\"contrasena\":\"$JEFA\"}" "$URL/sesion" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
unir() { codigo -X POST -H "authorization: Bearer $TJ" -H 'content-type: application/json' -d "{\"a\":\"$1\",\"b\":\"$2\",\"decision\":\"unir\"}" "$URL/duplicados/resolver"; }
igual "enfermería no puede unir" "$(codigo -X POST "${CON[@]}" -d "{\"a\":\"$PID\",\"b\":\"$PID2\",\"decision\":\"unir\"}" "$URL/duplicados/resolver")" 403
igual "coordinación une dos fichas" "$(unir "$PID" "$PID2")" 200
igual "la unida apunta a la que quedó" "$(valkey HGET "paciente:$PID2" fusionadaEn | tr -d '\r')" "$PID"

entra() { codigo -X POST -H 'content-type: application/json' -H "x-forwarded-for: $1" -d "{\"usuario\":\"prueba\",\"contrasena\":\"$2\"}" "$URL/sesion"; }
for _ in $(seq 1 10); do entra 203.0.113.9 equivocada >/dev/null; done
igual "tras 10 fallos, ese origen se frena" "$(entra 203.0.113.9 equivocada)" 429
igual "la titular entra desde otro origen" "$(entra 198.51.100.7 "$CLAVE")" 200
dc exec -T api node dist/usuario.js cerrar-sesiones prueba >/dev/null
igual "cerrar sesiones revoca el token" "$(codigo "${CON[@]}" "$URL/pacientes")" 401
TOKEN=$(curl -s -X POST -H 'content-type: application/json' -H 'x-forwarded-for: 198.51.100.7' -d "{\"usuario\":\"prueba\",\"contrasena\":\"$CLAVE\"}" "$URL/sesion" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
CON=(-H "authorization: Bearer $TOKEN" -H 'content-type: application/json')

echo "Organización"
[[ "$(curl -s "$URL/organizacion")" == *'"ficticio":true'* ]] && ok "atiende la organización que se le dice" || falla "no contestó la de ejemplo"
[[ "$(dc logs api 2>&1)" == *"NO USAR CON PACIENTES REALES: las reglas"* ]] && ok "avisa que las reglas no están validadas" || falla "no avisó de las reglas"
chmod 755 "$OTRA"
sed 's/"nombre": "[^"]*"/"nombre": "Otra Prueba"/' panel/organizaciones/ejemplo.json > "$OTRA/otra.json"; echo '{}' > "$OTRA/mala.json"; chmod 644 "$OTRA"/*.json
ORGANIZACION=/organizaciones/otra.json ORGANIZACION_DIR="$OTRA" dc up -d --wait --wait-timeout 60 api >/dev/null 2>&1 || falla "no arrancó con otra organización"
esperar
[[ "$(curl -s "$URL/organizacion")" == *'"nombre":"Otra Prueba"'* ]] && ok "otra organización, con la misma imagen" || falla "no tomó la otra organización"

echo "Caídas"
docker kill "$(dc ps -q valkey)" >/dev/null; dc up -d --wait --wait-timeout 60 >/dev/null 2>&1; esperar
igual "lo confirmado sigue tras matar Valkey" "$(codigo "${CON[@]}" "$URL/pacientes/$PID")" 200
curl -s "${CON[@]}" "$URL/buscar?nombre=Zoraida&apellidoPaterno=Prueba&edad=50" >/dev/null
[[ "$(dc logs api 2>&1)" == *Zoraida* ]] && falla "el log trae nombres" || ok "el log no trae nombres"
A=$(dc ps -q api); INICIO=$SECONDS; docker stop "$A" >/dev/null
igual "SIGTERM termina limpio" "$(docker inspect "$A" --format '{{.State.ExitCode}}')" 0
(( SECONDS - INICIO < 6 )) && ok "en menos de 6 s" || falla "tardó $((SECONDS - INICIO)) s"

echo "Arranque inseguro"
sale() { set +e; docker run --rm --network none "$@" "expediente-rosa-api:$VERSION" >/dev/null 2>&1; local c=$?; set -e; [[ $c != 0 ]]; }
sale -e ORGANIZACION=ejemplo -e VALKEY_URL="redis://api:$VALKEY_CONTRASENA@valkey:6379" && ok "sin CLAVE_DATOS no arranca" || falla "arrancó sin CLAVE_DATOS"
sale -e ORGANIZACION=ejemplo -e CLAVE_DATOS="$CLAVE_DATOS" -e VALKEY_URL=redis://valkey:6379 && ok "con Valkey sin contraseña no arranca" || falla "arrancó sin contraseña"
sale -e CLAVE_DATOS="$CLAVE_DATOS" -e VALKEY_URL="redis://api:$VALKEY_CONTRASENA@valkey:6379" && ok "sin ORGANIZACION no arranca" || falla "arrancó sin decirle la organización"
MALA=$(docker run --rm --network none -e CLAVE_DATOS="$CLAVE_DATOS" -e VALKEY_URL="redis://api:$VALKEY_CONTRASENA@valkey:6379" -e ORGANIZACION=/o/mala.json -v "$OTRA:/o:ro" "expediente-rosa-api:$VERSION" 2>&1 || true)
[[ "$MALA" == *"ORGANIZACION (/o/mala.json) no sirve"* ]] && ok "con una organización mal escrita no arranca, y dice por qué" || falla "arrancó con una organización mal escrita"
echo "Todo bien."
