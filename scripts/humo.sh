#!/usr/bin/env bash
# Prueba de humo contra una instalación que ya corre: salud, cabeceras, login, alta de una paciente
# ficticia por /sync (protocolo 1, como la app), que se puede volver a bajar, y el panel.
#
#   HUMO_USUARIO=enfermera HUMO_CONTRASENA=… scripts/humo.sh https://expediente.ejemplo.org
#
# La cuenta tiene que ser de enfermería, médico o coordinación. Deja una sola paciente, «Humo Ficticia»,
# en la comunidad «Comunidad de Humo»: su id es fijo, así que repetir la prueba no agrega otra.
# Solo para instalaciones con datos ficticios.
set -uo pipefail
BASE=${1:?Uso: HUMO_USUARIO=… HUMO_CONTRASENA=… scripts/humo.sh <url>}; BASE=${BASE%/}
: "${HUMO_USUARIO:?falta HUMO_USUARIO}" "${HUMO_CONTRASENA:?falta HUMO_CONTRASENA}"
API=$BASE/api
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
BIEN=0 MAL=0
ok() { echo "  ok   $1"; BIEN=$((BIEN + 1)); }
mal() { echo "  MAL  $1"; MAL=$((MAL + 1)); }
igual() { [[ "$2" == "$3" ]] && ok "$1" || mal "$1: esperaba «$3», llegó «$2»"; }
trae() { [[ "$2" == *"$3"* ]] && ok "$1" || mal "$1: no trae «$3»"; }
# pide <nombre> <curl…>: deja el cuerpo en $T/<nombre>, las cabeceras en $T/<nombre>.h y escribe el código.
pide() { local n=$1; shift; curl -s --max-time 20 -o "$T/$n" -D "$T/$n.h" -w '%{http_code}' "$@" || echo 000; }
cabecera() { tr -d '\r' < "$T/$1.h" | awk -F': ' -v c="$2" 'tolower($1)==c{print $2}' | tail -1; }
json() { node -e 'let d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));for(const k of process.argv[2].split("."))d=d?.[k];console.log(d??"")' "$T/$1" "$2" 2>/dev/null; }
JSON=(-H 'content-type: application/json')

echo "Humo contra $BASE"
echo "Salud y cabeceras"
igual "GET /api/salud" "$(pide salud "$API/salud")" 200
igual "Valkey contesta" "$(json salud valkey)" PONG
igual "cifrado en reposo activo" "$(json salud cifrado)" true
igual "la API no deja guardar copia" "$(cabecera salud cache-control)" no-store
igual "GET /api/organizacion" "$(pide org "$API/organizacion")" 200
echo "       organización: $(json org nombre) · versión $(json salud version)"
igual "GET /panel/" "$(pide panel "$BASE/panel/")" 200
trae "el panel es HTML" "$(cabecera panel content-type)" text/html
igual "X-Content-Type-Options" "$(cabecera panel x-content-type-options)" nosniff
igual "X-Frame-Options" "$(cabecera panel x-frame-options)" DENY
trae "Content-Security-Policy" "$(cabecera panel content-security-policy)" "default-src 'self'"
if [[ "$BASE" == https://* ]]; then trae "Strict-Transport-Security" "$(cabecera panel strict-transport-security)" max-age=; fi
igual "GET /panel/app.js" "$(pide appjs "$BASE/panel/app.js")" 200

echo "Sesión"
igual "sin sesión, GET /api/pacientes" "$(pide a "$API/pacientes?comunidad=x")" 401
igual "sin sesión, POST /api/sync" "$(pide a -X POST "${JSON[@]}" -d '{}' "$API/sync")" 401
igual "contraseña equivocada" "$(pide a -X POST "${JSON[@]}" -d "{\"usuario\":\"$HUMO_USUARIO\",\"contrasena\":\"no-es-esta\"}" "$API/sesion")" 401
# La contraseña y el token viajan por el entorno y por archivos de $T (solo de este usuario), nunca como
# argumento de node o de curl: los argumentos se ven con ps.
export HUMO_USUARIO HUMO_CONTRASENA
node -e 'console.log(JSON.stringify({usuario:process.env.HUMO_USUARIO,contrasena:process.env.HUMO_CONTRASENA}))' > "$T/entrada"
igual "login" "$(pide sesion -X POST "${JSON[@]}" -d @"$T/entrada" "$API/sesion")" 200
TOKEN=$(json sesion token)
[[ -n "$TOKEN" ]] && ok "entrega token (rol $(json sesion cuenta.rol))" || mal "no entregó token"
printf 'authorization: Bearer %s\n' "$TOKEN" > "$T/autorizacion"
CON=(-H @"$T/autorizacion")
igual "GET /api/sesion con el token" "$(pide a "${CON[@]}" "$API/sesion")" 200

echo "Alta y sync"
PID=4855b0f0-0000-4000-8000-00000000f1c7 COM='Comunidad de Humo'
LOTE=$(cat <<FIN
{"protocolo":1,"dispositivo":"humo","eventos":[{"llave":"humo:alta:$PID","tipo":"alta","paciente":{"id":"$PID","folio":"HUMO-1","nombre":"Humo","apellidoPaterno":"Ficticia","edad":50,"comunidad":"$COM","consentimiento":"2026-12-29T10:00:00Z","creadaPor":"humo","creada":"2026-12-29T10:00:00Z"}}]}
FIN
)
igual "POST /api/sync con un alta" "$(pide sync1 "${CON[@]}" "${JSON[@]}" -d "$LOTE" "$API/sync")" 200
E1=$(json sync1 resultados.0.estado)
[[ "$E1" == aplicado || "$E1" == repetido ]] && ok "el alta quedó: $E1" || mal "el alta quedó «$E1»: $(head -c 300 "$T/sync1")"
igual "el mismo lote otra vez" "$(pide sync2 "${CON[@]}" "${JSON[@]}" -d "$LOTE" "$API/sync")" 200
igual "repetirlo no duplica" "$(json sync2 resultados.0.estado)" repetido
igual "GET /api/pacientes/<id>" "$(pide ficha "${CON[@]}" "$API/pacientes/$PID")" 200
igual "la ficha trae el nombre" "$(json ficha nombre)" Humo
igual "bajar la comunidad" "$(pide lista "${CON[@]}" --get --data-urlencode "comunidad=$COM" "$API/pacientes")" 200
trae "la lista trae a la paciente" "$(cat "$T/lista")" "$PID"
[[ -n "$(cabecera lista x-epoca)" ]] && ok "la lista dice de qué base es (X-Epoca)" || mal "falta X-Epoca"
igual "la búsqueda la encuentra" "$(pide buscar "${CON[@]}" "$API/buscar?nombre=Humo&apellidoPaterno=Ficticia&edad=50")" 200

echo "Salir"
pide a -X DELETE "${CON[@]}" "$API/sesion" >/dev/null
igual "al salir, el token deja de valer" "$(pide a "${CON[@]}" "$API/pacientes/$PID")" 401

echo "$BIEN bien, $MAL mal"
[[ $MAL == 0 ]]
