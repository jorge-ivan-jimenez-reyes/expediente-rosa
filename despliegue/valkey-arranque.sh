#!/bin/sh
# Escribe las cuentas de Valkey en memoria (tmpfs) y arranca. `default` queda apagada.
# La cuenta `api` no puede vaciar la base, cambiar la configuración ni apagar el servidor.
# La cuenta `respaldo` solo puede pedir una copia completa. Su contraseña se inventa en cada
# arranque y no sale de este contenedor.
set -eu
: "${VALKEY_CONTRASENA:?falta VALKEY_CONTRASENA}"
umask 077
huella() { sha256sum | cut -d' ' -f1; }
hash=$(printf %s "$VALKEY_CONTRASENA" | huella)
head -c 32 /dev/urandom | huella > /run/valkey/respaldo
{
  echo "user default off"
  echo "user api on #$hash ~* &* +@all -@admin -@dangerous +info"
  echo "user respaldo on #$(tr -d '\n' < /run/valkey/respaldo | huella) -@all +ping +sync +psync +replconf"
} > /run/valkey/usuarios.acl
exec valkey-server /etc/valkey/valkey.conf
