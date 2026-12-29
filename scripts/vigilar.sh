#!/usr/bin/env bash
# Revisa el servidor y solo habla si algo anda mal: una línea por problema nuevo.
# Termina en 0 solo si todo está bien. Un problema que sigue no se repite hasta pasadas
# 24 horas, pero el código sigue en 1; cuando se arregla, lo dice una vez.
# Lo que no se pudo revisar cuenta como problema, nunca como bien.
# Pensado para cron cada 15 minutos. Se configura en .env; ver «Vigilancia» en docs/despliegue.md.
set -uo pipefail
cd "$(dirname "$0")/.."
source scripts/respaldo-comun.sh

AJUSTES=$(dc config --environment 2>/dev/null) && [[ -n "$AJUSTES" ]] || falla "no se pudo leer la configuración de compose.prod.yml"
ajuste() { sed -n "s/^$1=//p" <<<"$AJUSTES"; }

# Un renglón por problema: «clave texto». La clave sirve para reconocerlo en la corrida siguiente,
# aunque el texto cambie de cifra.
PROBLEMAS=
problema() { PROBLEMAS+="$1 $2"$'\n'; }
MB() { echo $(($1 / 1048576)); }
# umbral NOMBRE OMISIÓN MÍNIMO MÁXIMO: imprime el valor; si el ajuste no sirve, la omisión y falla.
umbral() {
  local v; v=$(ajuste "$1")
  [[ -n "$v" ]] || { echo "$2"; return 0; }
  if [[ "$v" =~ ^[0-9]{1,6}$ ]] && ((10#$v >= $3 && 10#$v <= $4)); then echo $((10#$v)); else echo "$2"; return 1; fi
}
TOPE=$(umbral VIGILAR_MEMORIA_PCT 75 1 100) || problema ajuste-memoria "VIGILAR_MEMORIA_PCT tiene que ser un número de 1 a 100; se revisa con $TOPE"
REPETIR=$(umbral VIGILAR_REPETIR_HORAS 24 1 8760) || problema ajuste-repetir "VIGILAR_REPETIR_HORAS tiene que ser un número de 1 a 8760; se usa $REPETIR"

# Una sola corrida a la vez. Un candado de más de 10 minutos es de una corrida que murió.
ESTADO=$(ajuste VIGILAR_ESTADO); ESTADO=${ESTADO:-.vigilar}
mkdir -p "$ESTADO" 2>/dev/null || falla "no se pudo crear $ESTADO"
CANDADO="$ESTADO/candado"
[[ -z "$(find "$CANDADO" -maxdepth 0 -mmin +10 2>/dev/null)" ]] || rmdir "$CANDADO" 2>/dev/null
mkdir "$CANDADO" 2>/dev/null || falla "otra corrida sigue en marcha o no se puede escribir en $ESTADO"
trap 'rmdir "$CANDADO" 2>/dev/null' EXIT
# guardar ARCHIVO: escribe lo que llega por la entrada, completo o nada.
guardar() { cat > "$1.nuevo" 2>/dev/null && mv "$1.nuevo" "$1" 2>/dev/null; }

# La API
PUERTO=$(ajuste PUERTO_API)
SALUD=$(curl -s --max-time 10 "http://127.0.0.1:${PUERTO:-8787}/api/salud" 2>/dev/null || true)
[[ "$SALUD" == *'"ok":true'* && "$SALUD" == *'"valkey":"PONG"'* ]] || problema api "la API no responde ok en /api/salud"

# Valkey: memoria y comandos lentos
INFO=$(api_valkey INFO 2>/dev/null | tr -d '\r') || INFO=
dato() { sed -n "s/^$1://p" <<<"$INFO" | head -1; }
USADA=$(dato used_memory); MAXIMA=$(dato maxmemory); ARRANQUE=$(dato run_id)
if [[ ! "$USADA" =~ ^[0-9]+$ || ! "$MAXIMA" =~ ^[0-9]+$ || -z "$ARRANQUE" ]]; then
  problema valkey "Valkey no responde"
else
  if ((MAXIMA == 0)); then
    problema memoria "Valkey no tiene tope de memoria (maxmemory 0) y usa $(MB "$USADA") MB"
  elif ((USADA * 100 > MAXIMA * TOPE)); then
    problema memoria "Valkey usa $((USADA * 100 / MAXIMA)) % de su memoria ($(MB "$USADA") de $(MB "$MAXIMA") MB); avisa al pasar de $TOPE %"
  fi

  # Lo ya avisado se recuerda por el número de la entrada. Ese número vuelve a 0 cuando Valkey
  # reinicia, así que se guarda junto con el identificador de ese arranque.
  ARRANQUE_VISTO=; VISTO=
  [[ -r "$ESTADO/slowlog" ]] && read -r ARRANQUE_VISTO VISTO < "$ESTADO/slowlog"
  [[ "$ARRANQUE_VISTO" == "$ARRANQUE" && "$VISTO" =~ ^-?[0-9]+$ ]] || VISTO=-1
  LEIDO=si; LENTOS=$(api_valkey --no-raw SLOWLOG GET -1 2>/dev/null | tr -d '\r') || LEIDO=no
  RESUMEN=
  if [[ "$LENTOS" == *NOPERM* ]]; then
    problema slowlog "la cuenta api no puede leer SLOWLOG: reinicia Valkey para que tome sus permisos (docs/despliegue.md, «Vigilancia»)"
  elif [[ $LEIDO == si && "$LENTOS" == "(empty array)" ]]; then
    RESUMEN="$VISTO 0 0 -"
  elif [[ $LEIDO == si && "$LENTOS" =~ ^\ *1\)\ 1\)\ \(integer\)\ [0-9]+ ]]; then
    # Del comando solo se toma el nombre: sus argumentos pueden llevar datos de pacientes.
    # Si no cada entrada trae su duración y su comando, la lectura no sirve.
    RESUMEN=$(awk -v visto="$VISTO" '
      BEGIN { mayor = visto + 0 }
      /^ *[0-9]+\) 1\) \(integer\) [0-9]+$/ { entradas++; id = $NF + 0; us = -1; if (id > mayor) mayor = id }
      /^ +3\) \(integer\) [0-9]+$/ { us = $NF + 0 }
      /^ +4\) 1\) "/ {
        if (us < 0) next
        completas++
        if (id > visto && us > 50000) {
          n++
          if (us > peor) { peor = us; nombre = $0; sub(/^ +4\) 1\) "/, "", nombre); sub(/".*/, "", nombre); gsub(/[^A-Za-z|_-]/, "", nombre) }
        }
        us = -1
      }
      END { if (entradas > 0 && entradas == completas) print mayor, n + 0, int(peor / 1000), (nombre == "" ? "-" : toupper(nombre)) }' <<<"$LENTOS")
  fi
  if [[ -n "$RESUMEN" ]]; then
    read -r MAYOR CUANTOS PEOR NOMBRE <<<"$RESUMEN"
    # Esto es un hecho, no un estado: se avisa una vez y no tiene «resuelto».
    ((CUANTOS == 0)) || problema lentos "comandos de Valkey de más de 50 ms desde la última revisión: $CUANTOS; el más lento, $NOMBRE, $PEOR ms"
    echo "$ARRANQUE $MAYOR" | guardar "$ESTADO/slowlog" || problema estado "no se pudo escribir en $ESTADO: los comandos lentos se van a avisar de nuevo"
  elif [[ "$LENTOS" != *NOPERM* ]]; then
    problema slowlog "no se pudo leer el SLOWLOG de Valkey"
  fi
fi

# El disco donde Docker guarda la base
DISCO=$(ajuste DIR_DATOS); DISCO=${DISCO:-/var/lib/docker}
OCUPADO=$(df -P "$DISCO" 2>/dev/null | awk 'NR == 2 { print $5 }') || OCUPADO=
if [[ ! "$OCUPADO" =~ ^[0-9]{1,3}%$ ]] || ((10#${OCUPADO%\%} > 100)); then
  problema disco "no se pudo leer el disco de $DISCO"
elif ((100 - 10#${OCUPADO%\%} < 15)); then
  problema disco "al disco de $DISCO le queda $((100 - 10#${OCUPADO%\%})) % libre; avisa bajo 15 %"
fi

# El último respaldo, en la carpeta que usa respaldar.sh. Sin llave pública no hay respaldos configurados.
if [[ -n "$(ajuste RESPALDO_LLAVE_PUBLICA)" ]]; then
  CARPETA=$(ajuste RESPALDO_DIR); CARPETA=${CARPETA:-respaldos}
  RECIENTE=$(find "$CARPETA" -maxdepth 1 -type f -name 'expediente-rosa-*.rdb.age' -size +0 -mmin -1560 2>/dev/null | head -1)
  if [[ -z "$RECIENTE" ]]; then
    ULTIMO=$(find "$CARPETA" -maxdepth 1 -type f -name 'expediente-rosa-*.rdb.age' -size +0 2>/dev/null | sed 's|.*/||' | sort | tail -1)
    if [[ -n "$ULTIMO" ]]; then problema respaldo "el último respaldo tiene más de 26 horas: $ULTIMO"
    else problema respaldo "no hay ningún respaldo en $CARPETA"; fi
  fi
fi

# Qué se dice esta vez: lo nuevo, lo que lleva más de $REPETIR horas sin repetirse y lo que se arregló.
AHORA=$(date +%s); AVISADOS="$ESTADO/avisados"; DECIR=; QUEDAN=
avisado() { [[ -r "$AVISADOS" ]] && awk -v c="$1" '$1 == c { print $2; exit }' "$AVISADOS"; }
while read -r CLAVE TEXTO; do
  [[ -n "$CLAVE" ]] || continue
  [[ "$CLAVE" != lentos ]] || { DECIR+="$TEXTO"$'\n'; continue; }
  CUANDO=$(avisado "$CLAVE")
  if [[ "$CUANDO" =~ ^[0-9]+$ ]] && ((AHORA - CUANDO < REPETIR * 3600 && AHORA >= CUANDO)); then
    QUEDAN+="$CLAVE $CUANDO $TEXTO"$'\n'
  else
    DECIR+="$TEXTO"$'\n'; QUEDAN+="$CLAVE $AHORA $TEXTO"$'\n'
  fi
done <<<"$PROBLEMAS"
if [[ -r "$AVISADOS" ]]; then
  while read -r CLAVE CUANDO TEXTO; do
    [[ -n "$CLAVE" ]] || continue
    grep -q "^$CLAVE " <<<"$PROBLEMAS" || DECIR+="resuelto: $TEXTO"$'\n'
  done < "$AVISADOS"
fi

if [[ -n "$DECIR" ]]; then
  printf '%s' "$DECIR"
  AVISO=$(ajuste VIGILAR_AVISO_CMD); SALIO=si
  if [[ -n "$AVISO" ]]; then
    sh -c "$AVISO \"\$1\"" aviso "${DECIR%$'\n'}" >/dev/null 2>&1 || { SALIO=no; echo "el aviso no salió: VIGILAR_AVISO_CMD terminó en error"; }
  fi
  # Si el aviso no salió, no se da por avisado: la corrida siguiente lo intenta otra vez.
  if [[ $SALIO == si ]]; then
    printf '%s' "$QUEDAN" | guardar "$AVISADOS" || { echo "no se pudo escribir en $ESTADO: los avisos se van a repetir"; exit 1; }
  fi
fi
[[ -z "$PROBLEMAS" ]] || exit 1
