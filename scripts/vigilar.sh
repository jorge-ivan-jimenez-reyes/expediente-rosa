#!/usr/bin/env bash
# Revisa el servidor y solo habla si algo anda mal: una línea por problema nuevo.
# Termina en 0 solo si todo está bien. Un problema que sigue no se repite hasta pasadas
# 24 horas, pero el código sigue en 1; cuando se arregla, lo dice una vez.
# Lo que no se pudo revisar cuenta como problema, nunca como bien.
# Si ni siquiera puede empezar (Docker colgado, candado puesto, estado sin escritura) también avisa
# por VIGILAR_AVISO_CMD: ver «falla».
# Pensado para cron cada 15 minutos. Se configura en .env; ver «Vigilancia» en docs/despliegue.md.
set -uo pipefail
cd "$(dirname "$0")/.."
source scripts/respaldo-comun.sh

AJUSTES=; TMP=; CANDADO=; VENCIDOS=; LIMITE=20
RELOJ=$(command -v timeout || command -v gtimeout) || RELOJ=
salir() {
  [[ -z "$TMP" ]] || rm -rf "$TMP"
  [[ -z "$VENCIDOS" ]] || { rm -f "$VENCIDOS"; rmdir "$CANDADO" 2>/dev/null; }
}
trap salir EXIT
ajuste() { sed -n "s/^$1=//p" <<<"$AJUSTES"; }
# leer NOMBRE: el ajuste. Mientras Docker no haya entregado la configuración (o si Docker es justo lo
# que falla) sale del entorno y, si ahí no está, de .env.
leer() {
  if [[ -n "$AJUSTES" ]]; then ajuste "$1"
  elif [[ -n "${!1+x}" ]]; then printf '%s\n' "${!1}"
  elif [[ -r .env ]]; then sed -n "s/^$1=//p" .env | tail -1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
  fi
}
# limitado SEGUNDOS COMANDO...: con timeout; si no hay, lo espera y lo corta el propio script.
limitado() {
  local s=$1 p n=0; shift
  if [[ -n "$RELOJ" ]]; then "$RELOJ" -k 5 "$s" "$@"; return; fi
  "$@" & p=$!
  while kill -0 "$p" 2>/dev/null && ((n++ < s)); do sleep 1; done
  ! kill -9 "$p" 2>/dev/null || return 124
  wait "$p"
}
# avisar TEXTO: lo manda por VIGILAR_AVISO_CMD, si hay; a lo más 60 segundos.
avisar() {
  local orden; orden=$(leer VIGILAR_AVISO_CMD)
  [[ -n "$orden" ]] || return 0
  limitado 60 sh -c "$orden \"\$1\"" aviso "$1" >/dev/null 2>&1 </dev/null
}
# falla TEXTO [CLAVE]: no se pudo revisar nada. Lo dice por stderr siempre, y por VIGILAR_AVISO_CMD
# sin inundar: deja en el estado la marca falla-CLAVE con la hora y no repite hasta pasadas
# VIGILAR_REPETIR_HORAS. Si no puede escribir la marca (disco lleno, carpeta sin permiso) no tiene
# con qué recordar: entonces avisa solo en la corrida del primer cuarto de cada hora, una vez por
# hora con el cron de 15 minutos. La marca se borra en cuanto una corrida logra empezar.
falla() {
  local texto clave=${2:-otra} dir horas ahora cuando marca
  texto="$(basename "$0" .sh): $1"
  echo "$texto" >&2
  dir=$(leer VIGILAR_ESTADO); dir=${dir:-.vigilar}; marca="$dir/falla-$clave"
  horas=$(leer VIGILAR_REPETIR_HORAS); [[ "$horas" =~ ^[0-9]{1,4}$ ]] && ((10#$horas >= 1)) || horas=24
  ahora=$(date +%s 2>/dev/null); [[ "$ahora" =~ ^[0-9]+$ ]] || ahora=0
  cuando=$(cat "$marca" 2>/dev/null)
  if [[ "$cuando" =~ ^[0-9]+$ ]] && ((ahora >= cuando && ahora - cuando < 10#$horas * 3600)); then exit 1; fi
  if mkdir -p "$dir" 2>/dev/null && { echo "$ahora" > "$marca.$$"; } 2>/dev/null && mv "$marca.$$" "$marca" 2>/dev/null; then
    avisar "$texto" || { rm -f "$marca"; echo "el aviso no salió: VIGILAR_AVISO_CMD terminó en error" >&2; }
  else
    rm -f "$marca.$$" 2>/dev/null
    ((ahora / 900 % 4 != 0)) || avisar "$texto" || echo "el aviso no salió: VIGILAR_AVISO_CMD terminó en error" >&2
  fi
  exit 1
}

# Nada de afuera corre sin tiempo límite: con Docker colgado, una vigilancia que espera no avisa nunca.
[[ -n "$RELOJ" ]] || falla "falta el comando timeout (coreutils): sin él no se puede poner tiempo límite y no se revisa nada" timeout
# La salida de cada comando va a un archivo y se lee al terminar: por una tubería, un proceso que el
# comando dejó vivo en otra sesión la retiene abierta y la espera dura lo que dure él, no el límite.
# En /dev/shm (memoria) si el disco de la carpeta temporal está lleno.
TMP=$(mktemp -d 2>/dev/null || mktemp -d /dev/shm/vigilar.XXXXXX 2>/dev/null) || falla "no se pudo crear una carpeta temporal: no se revisó nada" temporal
# con_limite COMANDO...: lo corta a los $LIMITE segundos y anota cuál fue.
con_limite() {
  local f c; f=$(mktemp "$TMP/s.XXXXXX" 2>/dev/null) || return 1
  "$RELOJ" -k 5 "$LIMITE" "$@" > "$f" 2>/dev/null </dev/null; c=$?
  cat "$f"
  if ((c == 124 || c == 137)); then [[ -z "$VENCIDOS" ]] || echo "$1" >> "$VENCIDOS"; fi
  return $c
}
# La de respaldo-comun.sh, con límite; api_valkey pasa por aquí.
dc() { con_limite docker compose --progress quiet -f compose.prod.yml "$@"; }

LEIDOS=$(dc config --environment 2>/dev/null); case $? in
  0) [[ -n "$LEIDOS" ]] || falla "no se pudo leer la configuración de compose.prod.yml" configuracion ;;
  124 | 137) falla "docker no contestó en $LIMITE s: no se revisó nada" docker ;;
  *) falla "no se pudo leer la configuración de compose.prod.yml" configuracion ;;
esac
AJUSTES=$LEIDOS

# Un renglón por problema: «clave nivel texto». La clave sirve para reconocerlo en la corrida siguiente,
# aunque el texto cambie de cifra.
# El nivel (1 si no se dice) sube cuando el mismo problema empeora: eso se avisa sin esperar.
PROBLEMAS=
problema() { PROBLEMAS+="$1 ${3:-1} $2"$'\n'; }
MB() { echo $(($1 / 1048576)); }
# umbral NOMBRE OMISIÓN MÍNIMO MÁXIMO: imprime el valor; si el ajuste no sirve, la omisión y falla.
umbral() {
  local v; v=$(ajuste "$1")
  [[ -n "$v" ]] || { echo "$2"; return 0; }
  if [[ "$v" =~ ^[0-9]{1,6}$ ]] && ((10#$v >= $3 && 10#$v <= $4)); then echo $((10#$v)); else echo "$2"; return 1; fi
}
TOPE=$(umbral VIGILAR_MEMORIA_PCT 75 1 100) || problema ajuste-memoria "VIGILAR_MEMORIA_PCT tiene que ser un número de 1 a 100; se revisa con $TOPE"
# Hasta 60: la configuración (25 s), cuatro llamadas de 65 y el aviso (65) suman menos de 6 minutos,
# así que una corrida nunca alcanza a la siguiente ni llega a los 10 minutos del candado.
SEGUNDOS=$(umbral VIGILAR_LIMITE_SEGUNDOS 20 1 60) || problema ajuste-limite "VIGILAR_LIMITE_SEGUNDOS tiene que ser un número de 1 a 60; se usa $SEGUNDOS"
LIMITE=$SEGUNDOS
REPETIR=$(umbral VIGILAR_REPETIR_HORAS 24 1 8760) || problema ajuste-repetir "VIGILAR_REPETIR_HORAS tiene que ser un número de 1 a 8760; se usa $REPETIR"

# Una sola corrida a la vez. Un candado de más de 10 minutos es de una corrida que murió; con el
# tiempo límite, ninguna dura tanto. Para retirarlo hay que tener antes el candado de retiro: así
# dos corridas no pueden quitarse una a la otra el candado recién puesto.
ESTADO=$(ajuste VIGILAR_ESTADO); ESTADO=${ESTADO:-.vigilar}
mkdir -p "$ESTADO" 2>/dev/null || falla "no se pudo crear $ESTADO (¿disco lleno?): no se revisó nada" estado
CANDADO="$ESTADO/candado"
viejo() { [[ -n "$(find "$1" -maxdepth 0 -mmin +10 2>/dev/null)" ]]; }
if viejo "$CANDADO"; then
  ! viejo "$CANDADO.retiro" || rmdir "$CANDADO.retiro" 2>/dev/null
  if mkdir "$CANDADO.retiro" 2>/dev/null; then
    ! viejo "$CANDADO" || rmdir "$CANDADO" 2>/dev/null
    rmdir "$CANDADO.retiro" 2>/dev/null
  fi
fi
mkdir "$CANDADO" 2>/dev/null || falla "otra corrida sigue en marcha o no se puede escribir en $ESTADO (¿disco lleno?): no se revisó nada" candado
VENCIDOS="$ESTADO/vencidos"
rm -f "$VENCIDOS" "$ESTADO"/falla-*
# guardar ARCHIVO: escribe lo que llega por la entrada, completo o nada.
guardar() { cat > "$1.nuevo" 2>/dev/null && mv "$1.nuevo" "$1" 2>/dev/null; }

# La API
PUERTO=$(ajuste PUERTO_API)
SALUD=$(con_limite curl -s --max-time 10 "http://127.0.0.1:${PUERTO:-8787}/api/salud" 2>/dev/null || true)
[[ "$SALUD" == *'"ok":true'* && "$SALUD" == *'"valkey":"PONG"'* ]] || problema api "la API no responde ok en /api/salud"

# Valkey: memoria y comandos lentos
INFO=$(api_valkey INFO 2>/dev/null | tr -d '\r') || INFO=
dato() { sed -n "s/^$1://p" <<<"$INFO" | head -1; }
MARCA=; USADA=$(dato used_memory); MAXIMA=$(dato maxmemory); ARRANQUE=$(dato run_id)
if [[ ! "$USADA" =~ ^[0-9]+$ || ! "$MAXIMA" =~ ^[0-9]+$ || -z "$ARRANQUE" ]]; then
  problema valkey "Valkey no responde"
else
  if ((MAXIMA == 0)); then
    problema memoria "Valkey no tiene tope de memoria (maxmemory 0) y usa $(MB "$USADA") MB" 3
  elif ((USADA * 100 > MAXIMA * TOPE)); then
    problema memoria "Valkey usa $((USADA * 100 / MAXIMA)) % de su memoria ($(MB "$USADA") de $(MB "$MAXIMA") MB); avisa al pasar de $TOPE %" $((USADA * 100 > MAXIMA * 90 ? 2 : 1))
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
    # La marca avanza al final, y solo si el aviso salió: si no, se perdería.
    MARCA="$ARRANQUE $MAYOR"
  elif [[ "$LENTOS" != *NOPERM* ]]; then
    problema slowlog "no se pudo leer el SLOWLOG de Valkey"
  fi
fi

# El disco donde Docker guarda la base
DISCO=$(ajuste DIR_DATOS); DISCO=${DISCO:-/var/lib/docker}
OCUPADO=$(con_limite df -P "$DISCO" 2>/dev/null | awk 'NR == 2 { print $5 }') || OCUPADO=
# No poder leerlo lleva su propia clave: con la del disco lleno, un df que falla una vez callaría
# durante $REPETIR horas el aviso de que después queda 1 % libre.
ILEGIBLE=no
if [[ ! "$OCUPADO" =~ ^[0-9]{1,3}%$ ]] || ((10#${OCUPADO%\%} > 100)); then
  ILEGIBLE=si; problema disco-ilegible "no se pudo leer el disco de $DISCO"
elif ((100 - 10#${OCUPADO%\%} < 15)); then
  problema disco "al disco de $DISCO le queda $((100 - 10#${OCUPADO%\%})) % libre; avisa bajo 15 %" $((100 - 10#${OCUPADO%\%} < 5 ? 2 : 1))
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

if [[ -s "$VENCIDOS" ]]; then
  problema limite "sin respuesta en $LIMITE s: $(sort -u "$VENCIDOS" | tr '\n' ' ' | sed 's/ $//')"
fi

# Qué se dice esta vez: lo nuevo, lo que empeoró, lo que lleva más de $REPETIR horas sin repetirse
# y lo que se arregló.
AHORA=$(date +%s); AVISADOS="$ESTADO/avisados"; DECIR=; QUEDAN=
avisado() { [[ -r "$AVISADOS" ]] && awk -v c="$1" '$1 == c { print $2, $3; exit }' "$AVISADOS"; }
while read -r CLAVE NIVEL TEXTO; do
  [[ -n "$CLAVE" ]] || continue
  [[ "$CLAVE" != lentos ]] || { DECIR+="$TEXTO"$'\n'; continue; }
  CUANDO=; NIVEL_ANTES=; read -r CUANDO NIVEL_ANTES <<<"$(avisado "$CLAVE")"
  if [[ "$CUANDO" =~ ^[0-9]+$ && "$NIVEL_ANTES" =~ ^[0-9]$ ]] && ((AHORA - CUANDO < REPETIR * 3600 && AHORA >= CUANDO && NIVEL <= NIVEL_ANTES)); then
    QUEDAN+="$CLAVE $CUANDO $NIVEL $TEXTO"$'\n'
  else
    DECIR+="$TEXTO"$'\n'; QUEDAN+="$CLAVE $AHORA $NIVEL $TEXTO"$'\n'
  fi
done <<<"$PROBLEMAS"
if [[ -r "$AVISADOS" ]]; then
  while read -r CLAVE CUANDO NIVEL TEXTO; do
    [[ -n "$CLAVE" ]] || continue
    ! grep -q "^$CLAVE " <<<"$PROBLEMAS" || continue
    # Sin poder leer el disco no se sabe si sigue lleno: lo avisado se queda como estaba.
    if [[ $CLAVE == disco && $ILEGIBLE == si ]]; then QUEDAN+="$CLAVE $CUANDO $NIVEL $TEXTO"$'\n'; continue; fi
    # Y si al volver a leerlo sigue lleno, eso es lo que hay que decir (o callar), no un «resuelto».
    [[ $CLAVE != disco-ilegible ]] || ! grep -q "^disco " <<<"$PROBLEMAS" || continue
    DECIR+="resuelto: $TEXTO"$'\n'
  done < "$AVISADOS"
fi

SALIO=si
if [[ -n "$DECIR" ]]; then
  printf '%s' "$DECIR"
  avisar "${DECIR%$'\n'}" || { SALIO=no; echo "el aviso no salió: VIGILAR_AVISO_CMD terminó en error"; }
fi
# Si el aviso no salió, no se da por avisado: la corrida siguiente lo intenta otra vez, también los
# comandos lentos. Lo avisado se guarda aunque no haya nada que decir: el nivel de un problema pudo bajar.
GUARDO=si
if [[ $SALIO == si ]]; then
  [[ -z "$MARCA" ]] || echo "$MARCA" | guardar "$ESTADO/slowlog" || GUARDO=no
  [[ -z "$QUEDAN" && ! -e "$AVISADOS" ]] || printf '%s' "$QUEDAN" | guardar "$AVISADOS" || GUARDO=no
fi
[[ $GUARDO == si ]] || { echo "no se pudo escribir en $ESTADO: los avisos se van a repetir"; exit 1; }
[[ -z "$PROBLEMAS" ]] || exit 1
