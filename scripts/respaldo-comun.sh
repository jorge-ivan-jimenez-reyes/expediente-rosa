# Lo que comparten respaldar.sh, restaurar.sh y demo-prod-reset.sh. Se carga con `source`, desde la raíz del repo.
umask 077
dc() { docker compose --progress quiet -f compose.prod.yml "$@"; }
falla() { echo "$(basename "$0" .sh): $1" >&2; exit 1; }
api_valkey() { dc exec -T valkey sh -c 'REDISCLI_AUTH=$VALKEY_CONTRASENA exec valkey-cli --user api "$@"' _ "$@" </dev/null; }
# "si" o "no". Las marcas migracion:* y la época no cuentan: la API las escribe al arrancar en una base vacía.
con_datos() { api_valkey EVAL "local c='0' repeat local r=redis.call('SCAN',c,'COUNT',1000) c=r[1]
  for _,k in ipairs(r[2]) do if k:sub(1,10)~='migracion:' and k~='epoca' then return 'si' end end until c=='0' return 'no'" 0; }

# Una operación a la vez sobre esta instalación: respaldar.sh, actualizar.sh y demo-prod-reset.sh toman el
# mismo candado, una carpeta con el pid de quien lo tiene (mkdir es atómico y no pide flock).
CANDADO="$PWD/.candado-operacion"
toma_candado() {
  local de
  if ! mkdir "$CANDADO" 2>/dev/null; then
    de=$(cat "$CANDADO/pid" 2>/dev/null) || de=
    # Lo tiene quien me llamó (actualizar.sh o demo-prod-reset.sh corren respaldar.sh): se sigue sin tomarlo.
    [[ -z "$de" || "$de" != "${CANDADO_DE:-}" ]] || return 0
    candado_de_un_muerto "$de" \
      || falla "ya corre otra operación sobre esta instalación (proceso ${de:-desconocido}). Si ya no corre, borra $CANDADO. No se tocó nada"
  fi
  echo $$ > "$CANDADO/pid"; export CANDADO_DE=$$; CANDADO_MIO=si
}
# Si quien lo tenía ya no existe (un corte de luz), se toma. Solo uno gana el mv; y si entre tanto alguien
# más lo tomó, el pid ya no es el del muerto y se le devuelve.
candado_de_un_muerto() {
  [[ -n "$1" ]] && ! ps -p "$1" >/dev/null 2>&1 && mv "$CANDADO/pid" "$CANDADO/pid.$$" 2>/dev/null || return 1
  if [[ "$(cat "$CANDADO/pid.$$")" == "$1" ]]; then rm -f "$CANDADO/pid.$$"; return 0; fi
  mv "$CANDADO/pid.$$" "$CANDADO/pid"; return 1
}
suelta_candado() { [[ "${CANDADO_MIO:-}" != si ]] || rm -rf "$CANDADO"; CANDADO_MIO=; }
