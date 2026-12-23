#!/bin/sh
# Escribe las cuentas de Valkey en memoria (tmpfs) y arranca. `default` queda apagada.
# La cuenta `api` no puede vaciar la base, cambiar la configuración ni apagar el servidor.
set -eu
: "${VALKEY_CONTRASENA:?falta VALKEY_CONTRASENA}"
umask 077
hash=$(printf %s "$VALKEY_CONTRASENA" | sha256sum | cut -d' ' -f1)
{
  echo "user default off"
  echo "user api on #$hash ~* &* +@all -@admin -@dangerous +info"
} > /run/valkey/usuarios.acl
exec valkey-server /etc/valkey/valkey.conf
