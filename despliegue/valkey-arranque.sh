#!/bin/sh
# Escribe las cuentas de Valkey en memoria (tmpfs) y arranca. `default` queda apagada.
# La cuenta `api` no puede vaciar la base, cambiar la configuración ni apagar el servidor.
# De lo administrativo solo lee INFO y SLOWLOG: los usa scripts/vigilar.sh.
# La cuenta `respaldo` solo puede pedir una copia completa. Su contraseña se inventa en cada
# arranque y no sale de este contenedor.
set -eu
: "${VALKEY_CONTRASENA:?falta VALKEY_CONTRASENA}"
# El tamaño se ajusta en .env (docs/despliegue.md, «Tamaños»). Sin nada, queda el de siempre.
maxmemory=${VALKEY_MAXMEMORY:-512mb} tope=${VALKEY_MEM_LIMIT:-1g}
# megas VALOR SUFIJO_DE_MEGAS SUFIJO_DE_GIGAS. Una sola forma de escribirlo: Valkey y Docker no
# entienden igual las demás (para Valkey 1g son mil millones de bytes; para Docker, 1024 MB).
megas() {
  case $1 in
    *"$3") n=${1%"$3"} f=1024 ;;
    *"$2") n=${1%"$2"} f=1 ;;
    *) return 1 ;;
  esac
  # Seis cifras como mucho: con más, la multiplicación se desborda y un número enorme pasaría por cero.
  case $n in '' | 0* | *[!0-9]* | ???????*) return 1 ;; esac
  echo $((n * f))
}
m=$(megas "$maxmemory" mb gb) || { echo "VALKEY_MAXMEMORY ($maxmemory) se escribe como 512mb o 1gb" >&2; exit 1; }
t=$(megas "$tope" m g) || { echo "VALKEY_MEM_LIMIT ($tope) se escribe como 1024m o 1g" >&2; exit 1; }
# Al reescribir el AOF Valkey llegó a ocupar 1.7 veces lo guardado. Si el tope no le deja ese
# lugar, el sistema lo mata.
[ $((m * 2)) -le "$t" ] || { echo "VALKEY_MAXMEMORY ($maxmemory) tiene que ser como mucho la mitad de VALKEY_MEM_LIMIT ($tope), el tope del contenedor" >&2; exit 1; }
umask 077
huella() { sha256sum | cut -d' ' -f1; }
hash=$(printf %s "$VALKEY_CONTRASENA" | huella)
head -c 32 /dev/urandom | huella > /run/valkey/respaldo
{
  echo "user default off"
  echo "user api on #$hash ~* &* +@all -@admin -@dangerous +info +slowlog|get"
  echo "user respaldo on #$(tr -d '\n' < /run/valkey/respaldo | huella) -@all +ping +sync +psync +replconf"
} > /run/valkey/usuarios.acl
exec valkey-server /etc/valkey/valkey.conf --maxmemory "$maxmemory"
