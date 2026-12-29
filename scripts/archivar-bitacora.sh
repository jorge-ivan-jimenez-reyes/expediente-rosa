#!/usr/bin/env bash
# Saca de Valkey la bitácora más vieja que BITACORA_ARCHIVAR_DIAS a un archivo cifrado con age, y solo
# después de comprobarlo (y de subirlo, si hay BITACORA_ARCHIVO_S3) la borra de Valkey.
# Sin BITACORA_ARCHIVAR_DIAS en .env no hace nada. Ver docs/despliegue.md, «Bitácora».
#
#   scripts/archivar-bitacora.sh              archiva, comprueba, sube y borra
#   scripts/archivar-bitacora.sh pendientes   los archivos que todavía no se borran de Valkey
#   scripts/archivar-bitacora.sh apartar ARCHIVO   un pendiente que ya no coincide con la bitácora deja de contar; no borra nada
#   scripts/archivar-bitacora.sh --bitacora-entera   archiva aunque el corte quede después del último renglón escrito
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/respaldo-comun.sh

AJUSTES=$(dc config --environment)
ajuste() { sed -n "s/^$1=//p" <<<"$AJUSTES"; }
DIAS=$(ajuste BITACORA_ARCHIVAR_DIAS); LLAVE=$(ajuste RESPALDO_LLAVE_PUBLICA); S3=$(ajuste BITACORA_ARCHIVO_S3)
CARPETA=$(ajuste BITACORA_ARCHIVO_DIR); CARPETA=${CARPETA:-archivo-bitacora}
if [[ -z "$DIAS" ]]; then
  echo "BITACORA_ARCHIVAR_DIAS no está puesta: la bitácora se queda completa en Valkey. No se hizo nada."
  exit 0
fi
[[ -n "$LLAVE" ]] || falla "falta RESPALDO_LLAVE_PUBLICA en .env"

mkdir -p "$CARPETA"; cd "$CARPETA"; CARPETA=$PWD; cd - >/dev/null
# La imagen de la API no trae age: se saca el binario de la imagen de los respaldos y se le presta.
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
dc build age >/dev/null
C=$(docker create expediente-rosa-age:1.4.0); docker cp -q "$C:/age" "$T/age"; docker rm "$C" >/dev/null
bitacora() {
  dc run --rm --no-deps -T --user "$(id -u):$(id -g)" -v "$CARPETA:/archivo" -v "$T/age:/usr/local/bin/age:ro" \
    -e BITACORA_ARCHIVO_DIR=/archivo -e BITACORA_ARCHIVAR_DIAS="$DIAS" -e RESPALDO_LLAVE_PUBLICA="$LLAVE" \
    api node dist/bitacora.js "$@" </dev/null
}
subir() {
  [[ -n "$S3" ]] || return 0
  local lista a f
  lista=$(bitacora pendientes) || falla "no se pudo saber qué archivos faltan de subir: no se borró nada de Valkey"
  while read -r a; do
    [[ -n "$a" ]] || continue
    a=$CARPETA/$(basename "$a")
    for f in "$a" "$a.sha256" "$a.json"; do
      aws s3 cp --only-show-errors "$f" "${S3%/}/" || falla "$f no subió a $S3: no se borró nada de Valkey"
    done
  done <<<"$lista"
}

[[ "${1:-}" == pendientes ]] && { bitacora pendientes | sed "s|^/archivo|$CARPETA|"; exit 0; }
[[ "${1:-}" == apartar ]] && { bitacora apartar "$(basename "${2:?uso: scripts/archivar-bitacora.sh apartar ARCHIVO}")"; exit 0; }
ENTERA=(); [[ "${1:-}" == --bitacora-entera ]] && ENTERA=(--bitacora-entera)
# Primero lo que una corrida anterior dejó a medias; luego lo nuevo. Nada se borra sin haber subido.
subir; bitacora borrar
bitacora archivar --sin-borrar ${ENTERA[@]+"${ENTERA[@]}"}
subir; bitacora borrar
