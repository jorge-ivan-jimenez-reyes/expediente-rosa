#!/usr/bin/env bash
# Deja un servidor de demostración (compose.prod.yml) en su punto de partida: respalda si hay respaldo
# configurado, vacía la base, recrea las cuentas con las contraseñas de siempre, recarga las pacientes
# ficticias y termina con scripts/humo.sh. Pensado para cron; ver docs/despliegue.md, «Servidor de demostración».
#
# BORRA TODA LA BASE. Tres candados, y cualquiera que no se pueda comprobar es un no:
#   1. El archivo .env de esta carpeta trae la línea DEMO=1. Lo que venga en el entorno no cuenta.
#   2. La base trae la marca que este mismo script deja al sembrar (demo:marca), o está vacía.
#   3. Cada cuenta de la base está en el archivo de DEMO_CUENTAS, con ese rol y esa contraseña.
# Una base con gente de verdad no pasa de ahí aunque sus cuentas se llamen igual.
#
# En .env:
#   DEMO=1
#   DEMO_CUENTAS=/ruta/fuera/del/repo/cuentas-demo.txt   una por línea: login rol contraseña [Nombre completo]
#   DEMO_SEED=seed/pacientes.json                        opcional
#   DEMO_URL=https://demo.ejemplo.org                    opcional: por dónde entra el humo (si no, 127.0.0.1)
# En la máquina hacen falta node y curl, que usa scripts/humo.sh.
#
# Termina con 0 si quedó lista, con 1 si no borró nada y con 2 si falló después de vaciar la base (quedó
# vacía o a medias: se vuelve a correr). Si se corta con la API detenida, la vuelve a levantar y dice en qué paso quedó.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/respaldo-comun.sh

PASO="los candados" API_DETENIDA=no VACIADA=no
al_salir() {
  local codigo=$?
  trap - EXIT; trap '' INT TERM HUP
  if [[ $codigo != 0 ]]; then
    if [[ $API_DETENIDA == si ]]; then
      if dc up -d --wait --no-recreate api >&2; then echo "demo-prod-reset: la API quedó levantada otra vez" >&2
      else echo "demo-prod-reset: SIN SERVICIO: la API no volvió a levantar; revisa docker compose -f compose.prod.yml logs api" >&2; fi
    fi
    if [[ $VACIADA == si ]]; then
      codigo=2; echo "demo-prod-reset: se quedó en el paso «${PASO}», con el borrado ya empezado: la demostración quedó vacía o a medias. Vuelve a correrlo" >&2
    else
      echo "demo-prod-reset: se quedó en el paso «${PASO}», antes de borrar: la base quedó como estaba" >&2
    fi
  fi
  suelta_candado
  exit "$codigo"
}
trap al_salir EXIT
trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP

# DEMO y DEMO_CUENTAS salen solo del archivo .env de esta carpeta: la línea exacta, sin comentar, y la última
# si se repite. No se le pregunta a docker compose, porque ahí una variable heredada del entorno le gana al
# archivo, y un DEMO=1 suelto en la sesión de alguien abriría el candado de un servidor que no es de demostración.
[[ -z "${COMPOSE_ENV_FILES:-}" ]] || falla "COMPOSE_ENV_FILES está puesto: docker compose no leería el .env de esta carpeta. No se tocó nada"
[[ -f .env && -r .env ]] || falla "falta .env o no se puede leer: sin él no se sabe si este servidor es de demostración. No se tocó nada"
del_env() { sed -n "s/^$1=//p" .env | tail -1; }
[[ "$(del_env DEMO)" == 1 ]] || falla "este servidor no es de demostración: el archivo .env no trae la línea DEMO=1. No se tocó nada"
unset DEMO DEMO_CUENTAS DEMO_SEED DEMO_URL
CUENTAS=$(del_env DEMO_CUENTAS)
[[ -n "$CUENTAS" && -f "$CUENTAS" && -r "$CUENTAS" ]] || falla "DEMO_CUENTAS, en .env, no apunta a un archivo que se pueda leer. No se tocó nada"
CUENTAS=$(realpath "$CUENTAS")
[[ "$CUENTAS" != "$(realpath .)"/* ]] || falla "el archivo de DEMO_CUENTAS tiene que estar fuera del repo. No se tocó nada"
SEED=$(del_env DEMO_SEED); SEED=${SEED:-seed/pacientes.json}
[[ -f "$SEED" ]] || falla "no existe $SEED. No se tocó nada"
# El seed y el humo entran con coordinación: puede sembrar y dar de alta. Los comentarios no cuentan, como en importar.
read -r USUARIO CONTRASENA < <(awk '!/^[[:space:]]*#/ && $2=="coordinacion"{print $1, $3; exit}' "$CUENTAS") || true
[[ -n "${USUARIO:-}" && -n "${CONTRASENA:-}" ]] || falla "el archivo de DEMO_CUENTAS necesita una cuenta de coordinacion. No se tocó nada"
command -v node >/dev/null && command -v curl >/dev/null || falla "faltan node y curl para la prueba de humo. No se tocó nada"
toma_candado
# Lo demás sí sale de docker compose, como en respaldar.sh.
AJUSTES=$(dc config --environment) || falla "docker compose no pudo leer la configuración. No se tocó nada"
ajuste() { sed -n "s/^$1=//p" <<<"$AJUSTES"; }
PUERTO=$(ajuste PUERTO_API); URL=$(del_env DEMO_URL); URL=${URL:-http://127.0.0.1:${PUERTO:-8787}}
usuario() { dc exec -T api node dist/usuario.js "$@"; }

PASO="1/5 revisar que la base sea de demostración"; echo "$PASO"
dc up -d --wait --no-recreate valkey api || falla "los servicios no arrancan. No se tocó nada"
usuario importar --revisar < "$CUENTAS" >/dev/null || falla "la base no pasó la revisión. No se tocó nada"

PASO="2/5 respaldo"; echo "$PASO"
if [[ -z "$(ajuste RESPALDO_LLAVE_PUBLICA)" ]]; then echo "  sin RESPALDO_LLAVE_PUBLICA: no hay respaldo"
else
  case "$(con_datos)" in
    si) scripts/respaldar.sh || falla "el respaldo falló. No se borró nada" ;;
    no) echo "  la base está vacía: nada que respaldar" ;;
    *) falla "Valkey no responde. No se borró nada" ;;
  esac
fi

PASO="3/5 vaciar la base"; echo "$PASO"
# Con la API detenida: al volver escribe sus marcas y una época nueva, y los teléfonos ven que la base es otra.
# La cuenta de Valkey de la API no tiene FLUSHALL: se borra llave por llave, en una sola orden que antes
# vuelve a exigir la marca (o una base vacía) y que la borra al final: si se corta, la base sigue marcada.
API_DETENIDA=si
dc stop api
VACIADA=si # desde aquí ya no se puede decir que la base quedó como estaba: si la orden se corta, pudo borrar una parte
BORRADO=$(api_valkey EVAL "local m='demo:marca'
  local function cada(f) local c='0' repeat local r=redis.call('SCAN',c,'COUNT',1000) c=r[1]
    for _,k in ipairs(r[2]) do if f(k) then return true end end until c=='0' end
  if redis.call('EXISTS',m)==0 and cada(function(k) return k:sub(1,10)~='migracion:' and k~='epoca' end) then return 'SIN-MARCA' end
  local n=0 repeat cada(function(k) if k~=m then n=n+redis.call('DEL',k) end end) until redis.call('DBSIZE')<=redis.call('EXISTS',m)
  redis.call('DEL',m) return 'VACIA '..n" 0 | tr -d '\r') || falla "el borrado falló"
[[ "$BORRADO" != SIN-MARCA ]] || { VACIADA=no; falla "la base tiene datos y no trae la marca de demostración. No se borró nada"; }
[[ "$BORRADO" == VACIA* ]] || falla "el borrado contestó «${BORRADO}»"
[[ "$(api_valkey DBSIZE | tr -d '\r')" == 0 ]] || falla "la base no quedó vacía"
dc up -d --wait --no-recreate api || falla "la API no arrancó sobre la base vacía"
API_DETENIDA=no

PASO="4/5 cuentas y pacientes ficticias"; echo "$PASO"
usuario importar < "$CUENTAS" || falla "no se pudieron crear las cuentas"
# Sin valor en la línea de órdenes: la contraseña no sale en la lista de procesos.
SEED_USUARIO=$USUARIO SEED_CONTRASENA=$CONTRASENA \
  dc exec -T -e SEED_USUARIO -e SEED_CONTRASENA -e SEED_ARCHIVO=- -e API_URL=http://127.0.0.1:8787/api api node dist/seed.js < "$SEED" | grep -E '^(Total|MAL)' \
  || falla "no se pudieron cargar las pacientes de $SEED"

PASO="5/5 humo"; echo "$PASO"
HUMO=$(HUMO_USUARIO=$USUARIO HUMO_CONTRASENA=$CONTRASENA scripts/humo.sh "$URL") || { echo "$HUMO" >&2; falla "la prueba de humo falló contra $URL"; }
echo "  $(tail -1 <<<"$HUMO")"
echo "Demostración lista: $(api_valkey SCARD pacientes | tr -d '\r') pacientes, contando la del humo."
