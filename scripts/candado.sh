# Una operación a la vez sobre esta instalación. respaldar.sh, restaurar.sh, actualizar.sh y demo-prod-reset.sh
# toman el mismo candado: la carpeta .candado-operacion, en la raíz del repo, con el pid de quien lo tiene
# (mkdir es atómico y no pide flock). Se carga con `source`; quien lo carga define falla().
#
# El dueño es el proceso anotado en .candado-operacion/pid. Ese archivo aparece ya completo y solo si no
# existía (ln es atómico), así que de varios que lo intentan a la vez lo anota uno.
#
# Un candado muerto nunca detiene a nadie para siempre. Se da por muerto si:
#   - el proceso anotado ya no existe;
#   - existe, pero no es uno de estos scripts (tras reiniciar la máquina, el número le tocó a otro);
#   - no trae pid y lleva más de CANDADO_SIN_PID_S segundos así (quien lo tomó murió antes de anotarse).
# La edad sola no vence a un dueño vivo. Solo si no hay `ps` para mirarlo, a los CANDADO_VENCE_S segundos.
#
# Relevar a un muerto no borra la carpeta, así que mientras tanto nadie la puede crear: quien releva se lleva
# el pid del muerto con mv (atómico: le sale a uno), vuelve a mirar que lo que se llevó sea de un muerto y
# anota el suyo. Si otro lo relevó antes y lo que se llevó es de uno vivo, lo devuelve y se va.
CANDADO_VENCE_S=${CANDADO_VENCE_S:-21600} CANDADO_SIN_PID_S=${CANDADO_SIN_PID_S:-60}
candado_edad() { local t; t=$(stat -c %Y "$1" 2>/dev/null) || t=$(stat -f %m "$1" 2>/dev/null) || return 1; echo $(( $(date +%s) - t )); }
# -ww: sin él, con COLUMNS exportada ps corta el comando y el nombre del script no aparece.
candado_es_operacion() { ps -ww -o command= -p "$1" 2>/dev/null | grep -Eq '(^|[ /])(respaldar|restaurar|actualizar|demo-prod-reset)\.sh( |$)'; }
# candado_muerto <lo que marca su edad: el archivo pid, o la carpeta si no hay> <pid anotado, o nada>
candado_muerto() {
  local edad limite=$CANDADO_SIN_PID_S
  if [[ "$2" =~ ^[0-9]+$ ]]; then
    if command -v ps >/dev/null 2>&1; then ! candado_es_operacion "$2"; return; fi
    limite=$CANDADO_VENCE_S
  elif [[ -n "$2" ]]; then return 0 # basura: nadie de aquí anota eso
  fi
  edad=$(candado_edad "$1") || return 1 # ya no está: no hay nada que relevar
  (( edad > limite ))
}
candado_anota() {
  local t="$1/pide.$$" r=0
  { echo $$ > "$t" && chmod 644 "$t" && ln "$t" "$1/pid"; } 2>/dev/null || r=1
  rm -f "$t" 2>/dev/null || true
  return $r
}
candado_mio() { export CANDADO_DE=$$; CANDADO_MIO=si; }
# toma_candado [sigue]. Sin permiso para escribir el candado, falla diciendo eso; con «sigue» (el respaldo
# diario, que antes del candado ya corría así) avisa y sigue sin él. Lo mismo con un candado muerto que no
# se deja relevar. Con uno vivo, siempre falla.
toma_candado() {
  local sigue=${1:-} c="$PWD/.candado-operacion" de visto intento terco=
  CANDADO=$c
  for intento in 1 2 3 4 5 6 7 8 9 10; do
    if mkdir -m 755 "$c" 2>/dev/null; then
      if candado_anota "$c"; then candado_mio; return 0; fi
      rmdir "$c" 2>/dev/null || true; continue # tardé tanto en anotarme que otro me dio por muerto
    fi
    if [[ ! -d "$c" ]]; then
      [[ ! -w "$PWD" ]] || continue # lo soltaron justo ahora
      [[ "$sigue" != sigue ]] || { echo "$(basename "$0" .sh): aviso: no se puede escribir en $PWD, así que se sigue sin candado" >&2; return 0; }
      falla "no se puede crear el candado $c: $(id -un) no puede escribir en esa carpeta. No se tocó nada"
    fi
    if [[ ! -e "$c/pid" ]]; then
      [[ -d "$c" ]] || continue
      candado_muerto "$c" "" || falla "ya corre otra operación sobre esta instalación (proceso que todavía no se anota). No se tocó nada"
      if candado_anota "$c"; then candado_mio; return 0; fi
      [[ -e "$c/pid" ]] || { terco=si; break; } # no se deja escribir
      continue
    fi
    de=$(cat "$c/pid" 2>/dev/null) || continue
    # Lo tiene quien me llamó (actualizar.sh o demo-prod-reset.sh corren respaldar.sh): se sigue sin tomarlo.
    [[ -z "$de" || "$de" != "${CANDADO_DE:-}" ]] || return 0
    candado_muerto "$c/pid" "$de" || falla "ya corre otra operación sobre esta instalación (proceso $de). No se tocó nada"
    if ! mv "$c/pid" "$c/relevo.$$" 2>/dev/null; then
      [[ "$(cat "$c/pid" 2>/dev/null)" != "$de" ]] || { terco=si; break; } # sigue ahí el muerto: no se deja quitar
      continue # otro lo relevó antes
    fi
    visto=$(cat "$c/relevo.$$" 2>/dev/null) || visto=
    # Se juzga lo que de verdad se llevó: si otro relevó al muerto justo antes, es el pid de uno vivo y se le devuelve.
    if candado_muerto "$c/relevo.$$" "$visto"; then
      if candado_anota "$c"; then rm -f "$c/relevo.$$"; candado_mio; return 0; fi
    else
      ln "$c/relevo.$$" "$c/pid" 2>/dev/null || true
    fi
    rm -f "$c/relevo.$$" 2>/dev/null || true
  done
  [[ -n "$terco" ]] || falla "ya corren otras operaciones sobre esta instalación y no se pudo tomar el candado $c. No se tocó nada"
  [[ "$sigue" != sigue ]] || { echo "$(basename "$0" .sh): aviso: hay un candado muerto en $c que no se pudo relevar; se sigue sin candado. Bórralo" >&2; return 0; }
  falla "hay un candado muerto en $c y no se pudo relevar. Bórralo a mano. No se tocó nada"
}
# Solo si sigue siendo mío: si me dieron por muerto, ahora es de otro. Si justo ahora el pid no está, es que
# alguien se lo llevó para mirarlo y lo va a devolver: se le espera un momento.
suelta_candado() {
  local i
  if [[ "${CANDADO_MIO:-}" == si ]]; then
    for i in 1 2 3 4 5; do [[ -d "$CANDADO" && ! -e "$CANDADO/pid" ]] || break; sleep 0.2; done
    if [[ "$(cat "$CANDADO/pid" 2>/dev/null)" == "$$" ]]; then rm -rf "$CANDADO" 2>/dev/null || true; fi
  fi
  CANDADO_MIO=
}
