# Una operación a la vez sobre esta instalación. respaldar.sh, restaurar.sh, actualizar.sh y demo-prod-reset.sh
# toman el mismo candado: la carpeta .candado-operacion, en la raíz del repo, con el pid de quien lo tiene
# (mkdir es atómico y no pide flock). Se carga con `source`; quien lo carga define falla().
#
# Un candado muerto nunca detiene a nadie para siempre. Se da por muerto, y se quita, si:
#   - el proceso anotado ya no existe;
#   - existe, pero no es uno de estos scripts (tras reiniciar la máquina, el número le tocó a otro);
#   - no trae pid y tiene más de CANDADO_SIN_PID_S segundos (quien lo tomó murió antes de anotarse);
#   - tiene más de CANDADO_VENCE_S segundos: ninguna de estas operaciones dura tanto.
CANDADO_VENCE_S=${CANDADO_VENCE_S:-21600} CANDADO_SIN_PID_S=${CANDADO_SIN_PID_S:-60}
candado_edad() { local t; t=$(stat -c %Y "$1" 2>/dev/null) || t=$(stat -f %m "$1" 2>/dev/null) || return 1; echo $(( $(date +%s) - t )); }
# candado_muerto <carpeta> <pid anotado, o nada>
candado_muerto() {
  local edad
  edad=$(candado_edad "$1/pid" || candado_edad "$1") || return 0 # ya no está: no estorba
  (( edad <= CANDADO_VENCE_S )) || return 0
  [[ -n "$2" ]] || { (( edad > CANDADO_SIN_PID_S )); return; }
  [[ "$2" =~ ^[0-9]+$ ]] || return 0
  ps -o command= -p "$2" 2>/dev/null | grep -Eq '(^|[ /])(respaldar|restaurar|actualizar|demo-prod-reset)\.sh( |$)' && return 1
  return 0
}
# toma_candado [sigue]. Sin permiso para escribir el candado, falla diciendo eso; con «sigue» (el respaldo
# diario, que antes del candado ya corría así) avisa y sigue sin él. Lo mismo con un candado muerto que no
# se deja quitar. Con uno vivo, siempre falla.
toma_candado() {
  local sigue=${1:-} c="$PWD/.candado-operacion" de intento
  CANDADO=$c
  for intento in 1 2 3; do
    if mkdir -m 755 "$c" 2>/dev/null; then
      echo $$ > "$c/pid"; chmod 644 "$c/pid"; export CANDADO_DE=$$; CANDADO_MIO=si; return 0
    fi
    if [[ ! -d "$c" ]]; then
      [[ ! -w "$PWD" ]] || continue # lo soltaron justo ahora
      [[ "$sigue" != sigue ]] || { echo "$(basename "$0" .sh): aviso: no se puede escribir en $PWD, así que se sigue sin candado" >&2; return 0; }
      falla "no se puede crear el candado $c: $(id -un) no puede escribir en esa carpeta. No se tocó nada"
    fi
    de=$(cat "$c/pid" 2>/dev/null) || de=
    # Lo tiene quien me llamó (actualizar.sh o demo-prod-reset.sh corren respaldar.sh): se sigue sin tomarlo.
    [[ -z "$de" || "$de" != "${CANDADO_DE:-}" ]] || return 0
    candado_muerto "$c" "$de" \
      || falla "ya corre otra operación sobre esta instalación (proceso ${de:-que todavía no se anota}). No se tocó nada"
    # Quitar el muerto es de uno a la vez, y quien gana el turno lo vuelve a mirar: otro pudo quitarlo y tomarlo ya.
    if mkdir "$c.relevo" 2>/dev/null; then
      de=$(cat "$c/pid" 2>/dev/null) || de=
      if candado_muerto "$c" "$de"; then rm -rf "$c" 2>/dev/null || true; fi
      rmdir "$c.relevo"
    elif (( $(candado_edad "$c.relevo" || echo 0) > CANDADO_SIN_PID_S )); then rmdir "$c.relevo" 2>/dev/null || true
    else sleep 1
    fi
  done
  [[ "$sigue" != sigue ]] || { echo "$(basename "$0" .sh): aviso: hay un candado muerto en $c que no se pudo quitar; se sigue sin candado. Bórralo" >&2; return 0; }
  falla "hay un candado muerto en $c y no se pudo quitar. Bórralo a mano. No se tocó nada"
}
# Solo si sigue siendo mío: uno vencido por viejo pudo pasar a otro.
suelta_candado() {
  if [[ "${CANDADO_MIO:-}" == si && "$(cat "$CANDADO/pid" 2>/dev/null)" == "$$" ]]; then rm -rf "$CANDADO"; fi
  CANDADO_MIO=
}
