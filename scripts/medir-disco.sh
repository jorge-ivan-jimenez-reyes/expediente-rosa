#!/usr/bin/env bash
# Manda a CloudWatch qué porcentaje del disco está ocupado. Con el disco lleno Valkey se detiene.
#   scripts/medir-disco.sh NOMBRE-DEL-STACK
set -euo pipefail
USADO=$(df --output=pcent "${DIR_DATOS:-/var/lib/docker}" | tail -1 | tr -dc 0-9)
[[ -n "$USADO" ]] || { echo "no se pudo leer el disco" >&2; exit 1; }
aws cloudwatch put-metric-data --namespace ExpedienteRosa --metric-name DiscoUsado --unit Percent --dimensions "Stack=$1" --value "$USADO"
