#!/usr/bin/env bash
# Respalda Valkey con la API corriendo: una foto consistente, cifrada antes de tocar el disco.
# Este servidor solo tiene la llave pública: puede cifrar respaldos, pero no abrirlos.
# Se configura en .env; ver docs/despliegue.md.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/respaldo-comun.sh
toma_candado sigue; trap suelta_candado EXIT

AJUSTES=$(dc config --environment)
ajuste() { sed -n "s/^$1=//p" <<<"$AJUSTES"; }
LLAVE=$(ajuste RESPALDO_LLAVE_PUBLICA); S3=$(ajuste RESPALDO_S3)
CARPETA=$(ajuste RESPALDO_DIR); CARPETA=${CARPETA:-respaldos}
CONSERVAR=$(ajuste RESPALDO_CONSERVAR); CONSERVAR=${CONSERVAR:-14}
[[ -n "$LLAVE" ]] || falla "falta RESPALDO_LLAVE_PUBLICA en .env"
[[ "$CONSERVAR" =~ ^[1-9][0-9]*$ ]] || falla "RESPALDO_CONSERVAR tiene que ser un número mayor que 0"

# Tras un borrado accidental, los respaldos vacíos irían desplazando a los buenos.
case "$(con_datos)" in
  si) ;;
  no) falla "la base está vacía: no se respalda" ;;
  *) falla "Valkey no responde" ;;
esac

mkdir -p "$CARPETA"; cd "$CARPETA"; CARPETA=$PWD; cd - >/dev/null
NOMBRE="expediente-rosa-$(date -u +%Y%m%dT%H%M%SZ).rdb.age"
PARCIAL="$CARPETA/.$NOMBRE.parcial"
trap 'rm -f "$PARCIAL"; suelta_candado' EXIT
dc exec -T valkey sh -c 'REDISCLI_AUTH=$(cat /run/valkey/respaldo) exec valkey-cli --user respaldo --rdb -' </dev/null \
  | dc run --rm -T age -r "$LLAVE" > "$PARCIAL" || falla "no se pudo copiar o cifrar la base"

cd "$CARPETA"
echo "$(openssl dgst -sha256 -r < "$PARCIAL" | cut -d' ' -f1)  $NOMBRE" > "$NOMBRE.sha256"
mv "$PARCIAL" "$NOMBRE"
ls -1 | grep -E '^expediente-rosa-[0-9TZ]+\.rdb\.age$' | sort -r | tail -n "+$((CONSERVAR + 1))" | while read -r viejo; do rm -f "$viejo" "$viejo.sha256"; done
if [[ -n "$S3" ]]; then
  for a in "$NOMBRE" "$NOMBRE.sha256"; do
    aws s3 cp --only-show-errors "$a" "${S3%/}/" || falla "$a no subió a $S3; queda en $CARPETA"
  done
fi
echo "$CARPETA/$NOMBRE"
