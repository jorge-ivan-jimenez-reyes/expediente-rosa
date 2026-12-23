# Lo que comparten respaldar.sh y restaurar.sh. Se carga con `source`.
umask 077
dc() { docker compose --progress quiet -f compose.prod.yml "$@"; }
falla() { echo "$(basename "$0" .sh): $1" >&2; exit 1; }
api_valkey() { dc exec -T valkey sh -c 'REDISCLI_AUTH=$VALKEY_CONTRASENA exec valkey-cli --user api "$@"' _ "$@" </dev/null; }
# "si" o "no". Las marcas migracion:* y la época no cuentan: la API las escribe al arrancar en una base vacía.
con_datos() { api_valkey EVAL "local c='0' repeat local r=redis.call('SCAN',c,'COUNT',1000) c=r[1]
  for _,k in ipairs(r[2]) do if k:sub(1,10)~='migracion:' and k~='epoca' then return 'si' end end until c=='0' return 'no'" 0; }
