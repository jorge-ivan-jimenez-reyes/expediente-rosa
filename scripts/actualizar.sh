#!/usr/bin/env bash
# Actualiza una instalación de compose.prod.yml y, si la versión nueva no sirve, regresa sola a la anterior.
#
#   scripts/actualizar.sh                 # a origin/main
#   scripts/actualizar.sh <referencia>    # a una rama de origin, una etiqueta o un commit
#   scripts/actualizar.sh --sin-respaldo  # solo si la base está vacía o el respaldo no puede correr
#   scripts/actualizar.sh --forzar        # aunque lo que corre no sea el commit de esta carpeta
#
# Respalda (si .env trae RESPALDO_LLAVE_PUBLICA), baja la referencia, pone VERSION en .env, construye,
# levanta, revisa que /api/salud conteste con la versión nueva y corre scripts/humo.sh si .env o el
# entorno traen HUMO_USUARIO y HUMO_CONTRASENA. El humo deja una paciente ficticia: ver su encabezado.
#
# Termina con 0 si quedó la versión nueva, con 1 si no cambió nada o regresó a la anterior, y con 2 si
# tampoco la anterior levantó. Regresar no deshace lo que la versión nueva haya escrito en la base.
# Ver docs/despliegue.md, «Actualizar».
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
version_env() { sed -n 's/^VERSION=//p' .env | tail -1; }
# Cambia VERSION sin arriesgar el resto de .env, que trae CLAVE_DATOS: escribe una copia junto al archivo,
# con su dueño y sus permisos, comprueba que solo cambió esa línea y hasta entonces la pone en su lugar.
# Si .env es un enlace, se reemplaza el archivo al que apunta y el enlace se queda.
pon_version() {
  [[ "$(version_env)" != "$1" ]] || return 0
  local destino=.env enlace copia
  while [[ -L "$destino" ]]; do
    enlace=$(readlink "$destino") || return 1
    [[ "$enlace" == /* ]] && destino=$enlace || destino=$(dirname "$destino")/$enlace
  done
  copia=$(mktemp "$(dirname "$destino")/.env.actualizar.XXXXXX") || return 1
  if cp -p "$destino" "$copia" \
    && awk -v v="$1" '/^VERSION=/ { if (!hay) print "VERSION=" v; hay = 1; next } { print } END { if (!hay) print "VERSION=" v }' "$destino" > "$copia" \
    && [[ "$(grep -c '^VERSION=' "$copia")" == 1 && "$(sed -n 's/^VERSION=//p' "$copia")" == "$1" ]] \
    && [[ "$(grep -v '^VERSION=' "$destino" | cksum)" == "$(grep -v '^VERSION=' "$copia" | cksum)" ]] \
    && mv -f "$copia" "$destino"; then
    return 0
  fi
  rm -f "$copia"
  return 1
}
levanta() { dc ${PERFIL[@]+"${PERFIL[@]}"} up -d "$@" ${RECREAR[@]+"${RECREAR[@]}"}; }
# salud <intentos>: deja en CORRE la versión que contesta y en VALKEY lo que dice de Valkey.
salud() {
  local i cuerpo=
  for ((i = 1; i <= $1; i++)); do
    cuerpo=$(curl -s --max-time 10 "$URL/api/salud") && break
    [[ $i == "$1" ]] || sleep 2
  done
  CORRE=$(sed -n 's/.*"version":"\([^"]*\)".*/\1/p' <<<"$cuerpo")
  VALKEY=$(sed -n 's/.*"valkey":"\([^"]*\)".*/\1/p' <<<"$cuerpo")
}
# regresa <qué falló>. FASE dice hasta dónde se llegó: nada, codigo (cambió el código y .env) o arriba (se levantó).
regresa() {
  trap '' INT TERM HUP
  local fase=$FASE datos="Lo que corría nunca se detuvo y los datos no se tocaron."
  [[ $fase != arriba ]] || datos="OJO: $NUEVA llegó a arrancar sobre la base y pudo cambiarla (una migración, la paciente del humo); regresar el código no lo deshace."
  [[ $fase != nada ]] || { di "$1 antes de cambiar nada. Sigue $ANTES." >&2; exit 1; }
  echo >&2
  di "FALLÓ $1 con $NUEVA. Regresando a $ANTES." >&2
  git checkout --quiet --detach "$ANTES_COMMIT" || { di "no se pudo regresar el código a $ANTES; revisa git status. Estado del servicio: desconocido." >&2; exit 2; }
  pon_version "${VERSION_ANTES:-$ANTES}" || { di "no se pudo regresar VERSION en .env a ${VERSION_ANTES:-$ANTES}; .env quedó como estaba, corrígelo antes de levantar nada." >&2; exit 2; }
  if [[ $fase == arriba ]]; then
    # Sin --build: la imagen anterior sigue en la máquina; si la borraron, compose la construye.
    if ! levanta --wait; then
      dc logs --tail 30 api valkey >&2 || true
      di "SIN SERVICIO: falló $1 con $NUEVA y tampoco levantó $ANTES. El código y .env quedaron en $ANTES. $datos" >&2
      exit 2
    fi
  fi
  di "falló $1 con $NUEVA. Quedó corriendo $ANTES, la versión anterior. $datos" >&2
  exit 1
}

REF=origin/main RESPALDAR=si FORZAR=no FASE=nada
for a in "$@"; do
  case "$a" in
    --sin-respaldo) RESPALDAR=no ;;
    --forzar) FORZAR=si ;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) falla "no conozco la opción $a" ;;
    *) REF=$a ;;
  esac
done

# --- Antes de tocar nada ------------------------------------------------------------------------
[[ -f .env ]] || falla "falta .env; ver docs/despliegue.md, «Primera vez»"
# Una operación a la vez: el mismo candado que toman respaldar.sh y demo-prod-reset.sh (scripts/respaldo-comun.sh).
CANDADO="$PWD/.candado-operacion"
mkdir "$CANDADO" 2>/dev/null || falla "ya corre otra operación sobre esta instalación (proceso $(cat "$CANDADO/pid" 2>/dev/null || echo desconocido)). Si ya no corre, borra $CANDADO. No cambió nada"
echo $$ > "$CANDADO/pid"; export CANDADO_DE=$$
trap 'rm -rf "$CANDADO"' EXIT
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || falla "hay cambios sin guardar en archivos del repo; guárdalos o deshazlos antes (git status)"
ANTES_COMMIT=$(git rev-parse HEAD) || falla "esto no es una copia del repo"
ANTES=$(git rev-parse --short HEAD)
VERSION_ANTES=$(version_env)
HUMO=no
if [[ -n "$(ajuste HUMO_USUARIO)" && -n "$(ajuste HUMO_CONTRASENA)" ]]; then
  HUMO=si
  command -v node >/dev/null || falla "scripts/humo.sh necesita node y no está instalado. Instálalo, o quita HUMO_USUARIO de .env para revisar solo /api/salud. No cambió nada"
fi
URL=http://127.0.0.1:$(ajuste PUERTO_API); [[ "$URL" == *: ]] && URL=${URL}8787
# Si una corrida anterior se cortó a la mitad, esta carpeta puede decir un commit que nunca corrió,
# y «regresar» a él sería regresar a algo sin probar.
salud 1
if [[ ${#CORRE} -lt 7 || "$ANTES_COMMIT" != "$CORRE"* ]]; then
  if [[ $FORZAR == si ]]; then
    di "AVISO: /api/salud dice «${CORRE:-nada}» y esta carpeta está en ${ANTES}; se sigue porque se pidió --forzar. Si falla, se regresa a ${ANTES}"
  else
    falla "/api/salud dice que corre «${CORRE:-nada}» y esta carpeta está en ${ANTES}: no coinciden, quizá una actualización se cortó a la mitad. Deja la carpeta en el commit que corre (git checkout --detach <commit>) o repite con --forzar. No cambió nada"
  fi
fi
git fetch --quiet --tags origin || falla "no se pudo bajar de origin; no cambió nada"
# Primero origin: «main» a secas es la rama de origin, no la copia local, que se queda atrás.
NUEVA_COMMIT=$(git rev-parse --verify --quiet "origin/$REF^{commit}" || git rev-parse --verify --quiet "$REF^{commit}") \
  || falla "no existe la referencia «${REF}»; no cambió nada"
NUEVA=$(git rev-parse --short "$NUEVA_COMMIT")
# Si el proxy con certificado ya corre, se actualiza con él.
PERFIL=(); [[ -z "$(dc --profile tls ps -q proxy 2>/dev/null)" ]] || PERFIL=(--profile tls)
# Valkey y el proxy montan archivos de despliegue/: solo los toman si se recrean, y son unos segundos sin servicio.
RECREAR=(); git diff --quiet "$ANTES_COMMIT" "$NUEVA_COMMIT" -- despliegue || RECREAR=(--force-recreate)

if [[ "$ANTES_COMMIT" == "$NUEVA_COMMIT" ]]; then di "ya está en $ANTES; se vuelve a construir y levantar"; else di "de $ANTES a $NUEVA"; fi

# Ctrl-C, cerrar la terminal o que se corte la sesión no dejan la instalación a medias.
trap 'regresa "la interrupción (INT)"' INT
trap 'regresa "la interrupción (TERM)"' TERM
trap 'regresa "la interrupción (HUP)"' HUP

if [[ $RESPALDAR == no ]]; then
  di "sin respaldo, porque así se pidió"
elif [[ -z "$(ajuste RESPALDO_LLAVE_PUBLICA)" ]]; then
  di "AVISO: no hay RESPALDO_LLAVE_PUBLICA en .env, así que se actualiza sin respaldo"
else
  RESPALDO=$(scripts/respaldar.sh) || falla "el respaldo falló y no cambió nada. Arréglalo o, si la base está vacía, repite con --sin-respaldo"
  di "respaldo en $RESPALDO"
fi

# --- La versión nueva ---------------------------------------------------------------------------
FASE=codigo
git checkout --quiet --detach "$NUEVA_COMMIT" || regresa "el cambio de código (git checkout)"
pon_version "$NUEVA" || regresa "escribir VERSION en .env"
# Se construye aparte para que, si falla, lo que corre no se haya detenido.
dc ${PERFIL[@]+"${PERFIL[@]}"} build || regresa "la construcción"
FASE=arriba
if ! levanta --build --wait; then
  dc logs --tail 30 api valkey >&2 || true
  regresa "el arranque"
fi
salud 5
if [[ "$CORRE" != "$NUEVA" || "$VALKEY" != PONG ]]; then
  di "/api/salud contestó versión «${CORRE:-nada}» y Valkey «${VALKEY:-nada}»; se esperaba «${NUEVA}» y «PONG»" >&2
  regresa "la revisión de /api/salud"
fi
if [[ $HUMO == si ]]; then
  HUMO_USUARIO=$(ajuste HUMO_USUARIO) HUMO_CONTRASENA=$(ajuste HUMO_CONTRASENA) scripts/humo.sh "$URL" || regresa "el humo (scripts/humo.sh)"
else
  di "AVISO: sin HUMO_USUARIO y HUMO_CONTRASENA solo se revisó /api/salud; scripts/humo.sh no corrió"
fi
trap - INT TERM HUP
di "listo: corre $NUEVA (antes $ANTES)"
exit 0
}
