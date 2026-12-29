#!/usr/bin/env bash
# Actualiza una instalación de compose.prod.yml y, si la versión nueva no sirve, regresa sola a la anterior.
#
#   scripts/actualizar.sh                 # a origin/main
#   scripts/actualizar.sh <referencia>    # a una etiqueta, una rama o un commit
#   scripts/actualizar.sh --sin-respaldo  # solo si la base está vacía o el respaldo no puede correr
#
# Respalda (si .env trae RESPALDO_LLAVE_PUBLICA), baja la referencia, pone VERSION en .env, construye,
# levanta, revisa que /api/salud conteste con la versión nueva y corre scripts/humo.sh si .env o el
# entorno traen HUMO_USUARIO y HUMO_CONTRASENA. El humo deja una paciente ficticia: ver su encabezado.
#
# Termina con 0 si quedó la versión nueva, con 1 si no cambió nada o regresó a la anterior, y con 2 si
# tampoco la anterior levantó. Los datos no se tocan al regresar. Ver docs/despliegue.md, «Actualizar».
#
# Todo va entre llaves: bash lo lee completo antes de empezar, y así no importa que el checkout cambie este archivo.
{
set -uo pipefail
cd "$(dirname "$0")/.."

di() { echo "actualizar: $*"; }
falla() { echo "actualizar: $*" >&2; exit 1; }
dc() { docker compose -f compose.prod.yml "$@"; }
# El valor de una variable: primero el entorno, luego .env.
ajuste() {
  local v=${!1-}
  [[ -n "$v" ]] || v=$(sed -n "s/^$1=//p" .env | tail -1)
  v=${v%\"}; v=${v#\"}; v=${v%\'}; v=${v#\'}
  printf '%s' "$v"
}
# Reescribe .env sin cambiarle dueño ni permisos.
pon_version() {
  local nuevo
  nuevo=$(awk -v v="$1" '/^VERSION=/ { if (!hay) print "VERSION=" v; hay = 1; next } { print } END { if (!hay) print "VERSION=" v }' .env) || return 1
  printf '%s\n' "$nuevo" > .env
}
levanta() { dc ${PERFIL[@]+"${PERFIL[@]}"} up -d "$@" ${RECREAR[@]+"${RECREAR[@]}"}; }
salud() {
  local i cuerpo=
  for i in 1 2 3 4 5; do
    cuerpo=$(curl -s --max-time 10 "$URL/api/salud") && break
    sleep 2
  done
  CONTESTA=$(sed -n 's/.*"version":"\([^"]*\)".*/\1/p' <<<"$cuerpo")
  [[ "$CONTESTA" == "$NUEVA" ]]
}
# regresa <qué falló> <si|no: había que volver a levantar>
regresa() {
  echo >&2
  di "FALLÓ $1 con $NUEVA. Regresando a $ANTES." >&2
  git checkout --quiet --detach "$ANTES_COMMIT" || { di "no se pudo regresar el código a $ANTES; revisa git status. Estado del servicio: desconocido." >&2; exit 2; }
  pon_version "${VERSION_ANTES:-$ANTES}" || { di "no se pudo regresar VERSION en .env a ${VERSION_ANTES:-$ANTES}." >&2; exit 2; }
  if [[ "$2" == si ]]; then
    # Sin --build: la imagen anterior sigue en la máquina; si la borraron, compose la construye.
    if ! levanta --wait; then
      dc logs --tail 30 api valkey >&2 || true
      di "SIN SERVICIO: falló $1 con $NUEVA y tampoco levantó $ANTES. El código y .env quedaron en $ANTES; los datos no se tocaron." >&2
      exit 2
    fi
  fi
  di "falló $1 con $NUEVA. Quedó corriendo $ANTES, la versión anterior; los datos no se tocaron." >&2
  exit 1
}

REF=origin/main RESPALDAR=si
for a in "$@"; do
  case "$a" in
    --sin-respaldo) RESPALDAR=no ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) falla "no conozco la opción $a" ;;
    *) REF=$a ;;
  esac
done

# --- Antes de tocar nada ------------------------------------------------------------------------
[[ -f .env ]] || falla "falta .env; ver docs/despliegue.md, «Primera vez»"
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || falla "hay cambios sin guardar en archivos del repo; guárdalos o deshazlos antes (git status)"
ANTES_COMMIT=$(git rev-parse HEAD) || falla "esto no es una copia del repo"
ANTES=$(git rev-parse --short HEAD)
VERSION_ANTES=$(sed -n 's/^VERSION=//p' .env | tail -1)
git fetch --quiet --tags origin || falla "no se pudo bajar de origin; no cambió nada"
NUEVA_COMMIT=$(git rev-parse --verify --quiet "$REF^{commit}" || git rev-parse --verify --quiet "origin/$REF^{commit}") \
  || falla "no existe la referencia «${REF}»; no cambió nada"
NUEVA=$(git rev-parse --short "$NUEVA_COMMIT")
URL=http://127.0.0.1:$(ajuste PUERTO_API); [[ "$URL" == *: ]] && URL=${URL}8787
# Si el proxy con certificado ya corre, se actualiza con él.
PERFIL=(); [[ -z "$(dc --profile tls ps -q proxy 2>/dev/null)" ]] || PERFIL=(--profile tls)
# Valkey y el proxy montan archivos de despliegue/: solo los toman si se recrean, y son unos segundos sin servicio.
RECREAR=(); git diff --quiet "$ANTES_COMMIT" "$NUEVA_COMMIT" -- despliegue || RECREAR=(--force-recreate)

if [[ "$ANTES_COMMIT" == "$NUEVA_COMMIT" ]]; then di "ya está en $ANTES; se vuelve a construir y levantar"; else di "de $ANTES a $NUEVA"; fi

if [[ $RESPALDAR == no ]]; then
  di "sin respaldo, porque así se pidió"
elif [[ -z "$(ajuste RESPALDO_LLAVE_PUBLICA)" ]]; then
  di "AVISO: no hay RESPALDO_LLAVE_PUBLICA en .env, así que se actualiza sin respaldo"
else
  RESPALDO=$(scripts/respaldar.sh) || falla "el respaldo falló y no cambió nada. Arréglalo o, si la base está vacía, repite con --sin-respaldo"
  di "respaldo en $RESPALDO"
fi

# --- La versión nueva ---------------------------------------------------------------------------
git checkout --quiet --detach "$NUEVA_COMMIT" || falla "git no pudo cambiar a $NUEVA; no cambió nada"
pon_version "$NUEVA" || regresa "escribir VERSION en .env" no
# Se construye aparte para que, si falla, lo que corre no se haya detenido.
dc ${PERFIL[@]+"${PERFIL[@]}"} build || regresa "la construcción" no
if ! levanta --build --wait; then
  dc logs --tail 30 api valkey >&2 || true
  regresa "el arranque" si
fi
if ! salud; then
  di "/api/salud contestó con la versión «${CONTESTA:-nada}» y se esperaba «${NUEVA}»" >&2
  regresa "la revisión de /api/salud" si
fi
if [[ -n "$(ajuste HUMO_USUARIO)" && -n "$(ajuste HUMO_CONTRASENA)" ]]; then
  HUMO_USUARIO=$(ajuste HUMO_USUARIO) HUMO_CONTRASENA=$(ajuste HUMO_CONTRASENA) scripts/humo.sh "$URL" || regresa "el humo (scripts/humo.sh)" si
else
  di "AVISO: sin HUMO_USUARIO y HUMO_CONTRASENA solo se revisó /api/salud; scripts/humo.sh no corrió"
fi
di "listo: corre $NUEVA (antes $ANTES)"
exit 0
}
