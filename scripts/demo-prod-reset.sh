#!/usr/bin/env bash
# Deja un servidor de demostración (compose.prod.yml) en su punto de partida: respalda si hay respaldo
# configurado, vacía la base, recrea las cuentas con las contraseñas de siempre, recarga las pacientes
# ficticias y termina con scripts/humo.sh. Pensado para cron; ver docs/despliegue.md, «Servidor de demostración».
#
# BORRA TODA LA BASE. Solo corre si .env trae DEMO=1, y se niega si la base tiene una cuenta que no esté
# en el archivo de DEMO_CUENTAS: una base con gente de verdad no pasa de ahí.
#
# En .env:
#   DEMO=1
#   DEMO_CUENTAS=/ruta/fuera/del/repo/cuentas-demo.txt   una por línea: login rol contraseña [Nombre completo]
#   DEMO_SEED=seed/pacientes.json                        opcional
#   DEMO_URL=https://demo.ejemplo.org                    opcional: por dónde entra el humo (si no, 127.0.0.1)
# En la máquina hacen falta node y curl, que usa scripts/humo.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/respaldo-comun.sh

AJUSTES=$(dc config --environment)
ajuste() { sed -n "s/^$1=//p" <<<"$AJUSTES"; }
[[ "$(ajuste DEMO)" == 1 ]] || falla "este servidor no es de demostración: .env no trae DEMO=1. No se tocó nada"
CUENTAS=$(ajuste DEMO_CUENTAS)
[[ -n "$CUENTAS" && -f "$CUENTAS" ]] || falla "DEMO_CUENTAS no apunta a un archivo. No se tocó nada"
CUENTAS=$(realpath "$CUENTAS")
[[ "$CUENTAS" != "$(realpath .)"/* ]] || falla "el archivo de DEMO_CUENTAS tiene que estar fuera del repo. No se tocó nada"
SEED=$(ajuste DEMO_SEED); SEED=${SEED:-seed/pacientes.json}
[[ -f "$SEED" ]] || falla "no existe $SEED. No se tocó nada"
PUERTO=$(ajuste PUERTO_API); URL=$(ajuste DEMO_URL); URL=${URL:-http://127.0.0.1:${PUERTO:-8787}}
# El seed y el humo entran con coordinación: puede sembrar y dar de alta.
read -r USUARIO CONTRASENA < <(awk '$2=="coordinacion"{print $1, $3; exit}' "$CUENTAS") || true
[[ -n "${USUARIO:-}" && -n "${CONTRASENA:-}" ]] || falla "el archivo de DEMO_CUENTAS necesita una cuenta de coordinacion. No se tocó nada"
command -v node >/dev/null && command -v curl >/dev/null || falla "faltan node y curl para la prueba de humo. No se tocó nada"
usuario() { dc exec -T api node dist/usuario.js "$@"; }

echo "1/5 Revisar que la base sea de demostración"
dc up -d --wait --no-recreate valkey api || falla "los servicios no arrancan. No se tocó nada"
usuario importar --revisar < "$CUENTAS" >/dev/null || falla "no se tocó nada"

echo "2/5 Respaldo"
if [[ -z "$(ajuste RESPALDO_LLAVE_PUBLICA)" ]]; then echo "  sin RESPALDO_LLAVE_PUBLICA: no hay respaldo"
else
  case "$(con_datos)" in
    si) scripts/respaldar.sh || falla "el respaldo falló. No se borró nada" ;;
    no) echo "  la base está vacía: nada que respaldar" ;;
    *) falla "Valkey no responde. No se borró nada" ;;
  esac
fi

echo "3/5 Vaciar la base"
# Con la API detenida: al volver escribe sus marcas y una época nueva, y los teléfonos ven que la base es otra.
# La cuenta de Valkey de la API no tiene FLUSHALL: se borra llave por llave.
dc stop api
api_valkey EVAL "local c='0' repeat local r=redis.call('SCAN',c,'COUNT',1000) c=r[1]
  if #r[2]>0 then redis.call('DEL',unpack(r[2])) end until c=='0' return redis.call('DBSIZE')" 0 >/dev/null
[[ "$(api_valkey DBSIZE | tr -d '\r')" == 0 ]] || falla "la base no quedó vacía; la API queda detenida"
dc up -d --wait --no-recreate api || falla "la API no arrancó sobre la base vacía"

echo "4/5 Cuentas y pacientes ficticias"
usuario importar < "$CUENTAS" || falla "no se pudieron crear las cuentas"
# Sin valor en la línea de órdenes: la contraseña no sale en la lista de procesos.
SEED_USUARIO=$USUARIO SEED_CONTRASENA=$CONTRASENA \
  dc exec -T -e SEED_USUARIO -e SEED_CONTRASENA -e SEED_ARCHIVO=- -e API_URL=http://127.0.0.1:8787/api api node dist/seed.js < "$SEED" | grep -E '^(Total|MAL)' \
  || falla "no se pudieron cargar las pacientes de $SEED"

echo "5/5 Humo"
HUMO=$(HUMO_USUARIO=$USUARIO HUMO_CONTRASENA=$CONTRASENA scripts/humo.sh "$URL") || { echo "$HUMO" >&2; falla "la prueba de humo falló contra $URL"; }
echo "  $(tail -1 <<<"$HUMO")"
echo "Demostración lista: $(api_valkey SCARD pacientes | tr -d '\r') pacientes, contando la del humo."
