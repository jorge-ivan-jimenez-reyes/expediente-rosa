#!/usr/bin/env bash
# Revisa el servidor y solo habla si algo anda mal: una línea por problema y código 1.
# Si todo está bien no imprime nada y termina en 0. Pensado para cron cada 15 minutos.
# Se configura en .env; ver «Vigilancia» en docs/despliegue.md.
set -uo pipefail
cd "$(dirname "$0")/.."
source scripts/respaldo-comun.sh

AJUSTES=$(dc config --environment 2>/dev/null) || falla "no se pudo leer la configuración de compose.prod.yml"
ajuste() { sed -n "s/^$1=//p" <<<"$AJUSTES"; }
PROBLEMAS=()
problema() { PROBLEMAS+=("$1"); }
MB() { echo $(($1 / 1048576)); }

# La API
PUERTO=$(ajuste PUERTO_API)
SALUD=$(curl -s --max-time 10 "http://127.0.0.1:${PUERTO:-8787}/api/salud" 2>/dev/null || true)
[[ "$SALUD" == *'"ok":true'* ]] || problema "la API no responde ok en /api/salud"

# Valkey: memoria y comandos lentos
INFO=$(api_valkey INFO 2>/dev/null | tr -d '\r' || true)
dato() { sed -n "s/^$1://p" <<<"$INFO" | head -1; }
USADA=$(dato used_memory); MAXIMA=$(dato maxmemory)
if [[ ! "$USADA" =~ ^[0-9]+$ || ! "$MAXIMA" =~ ^[0-9]+$ ]]; then
  problema "Valkey no responde"
else
  TOPE=$(ajuste VIGILAR_MEMORIA_PCT); TOPE=${TOPE:-75}
  if ((MAXIMA > 0 && USADA * 100 > MAXIMA * TOPE)); then
    problema "Valkey usa $((USADA * 100 / MAXIMA)) % de su memoria ($(MB "$USADA") de $(MB "$MAXIMA") MB); avisa al pasar de $TOPE %"
  fi

  # Lo ya avisado se recuerda por el número de la entrada. Ese número vuelve a 0 cuando Valkey
  # reinicia, así que se guarda junto con el identificador de ese arranque.
  ESTADO=$(ajuste VIGILAR_ESTADO); ESTADO=${ESTADO:-.vigilar-slowlog}
  ARRANQUE=$(dato run_id); ARRANQUE_VISTO=; VISTO=
  [[ -r "$ESTADO" ]] && read -r ARRANQUE_VISTO VISTO < "$ESTADO"
  [[ "$ARRANQUE_VISTO" == "$ARRANQUE" && "$VISTO" =~ ^[0-9]+$ ]] || VISTO=-1
  LENTOS=$(api_valkey --no-raw SLOWLOG GET -1 2>&1 | tr -d '\r' || true)
  if [[ "$LENTOS" == *"(integer)"* || "$LENTOS" == *"empty"* ]]; then
    # Del comando solo se toma el nombre: sus argumentos pueden llevar datos de pacientes.
    RESUMEN=$(awk -v visto="$VISTO" '
      /^ *[0-9]+\) 1\) \(integer\) [0-9]+$/ { id = $NF + 0; if (id > mayor) mayor = id }
      /^ +3\) \(integer\) [0-9]+$/ { us = $NF + 0 }
      /^ +4\) 1\) "/ {
        if (id > visto && us > 50000) {
          n++
          if (us > peor) { peor = us; nombre = $0; sub(/^ +4\) 1\) "/, "", nombre); sub(/".*/, "", nombre); gsub(/[^A-Za-z|_-]/, "", nombre) }
        }
      }
      BEGIN { mayor = visto + 0 }
      END { print mayor, n + 0, int(peor / 1000), toupper(nombre) }' <<<"$LENTOS")
    read -r MAYOR CUANTOS PEOR NOMBRE <<<"$RESUMEN"
    ((CUANTOS == 0)) || problema "comandos de Valkey de más de 50 ms desde la última revisión: $CUANTOS; el más lento, $NOMBRE, $PEOR ms"
    echo "$ARRANQUE $MAYOR" > "$ESTADO" 2>/dev/null || problema "no se pudo escribir $ESTADO: los comandos lentos se van a avisar de nuevo"
  elif [[ "$LENTOS" == *NOPERM* ]]; then
    problema "la cuenta api no puede leer SLOWLOG: reinicia Valkey para que tome sus permisos (docs/despliegue.md, «Vigilancia»)"
  else
    problema "no se pudo leer el SLOWLOG de Valkey"
  fi
fi

# El disco donde Docker guarda la base
DISCO=$(ajuste DIR_DATOS); DISCO=${DISCO:-/var/lib/docker}
OCUPADO=$(df -P "$DISCO" 2>/dev/null | awk 'NR == 2 { print $5 }' | tr -dc 0-9)
if [[ -z "$OCUPADO" ]]; then
  problema "no se pudo leer el disco de $DISCO"
elif ((100 - OCUPADO < 15)); then
  problema "al disco de $DISCO le queda $((100 - OCUPADO)) % libre; avisa bajo 15 %"
fi

# El último respaldo, si hay carpeta configurada
CARPETA=$(ajuste RESPALDO_DIR)
if [[ -n "$CARPETA" ]]; then
  RECIENTE=$(find "$CARPETA" -maxdepth 1 -name 'expediente-rosa-*.rdb.age' -mmin -1560 2>/dev/null | head -1)
  if [[ -z "$RECIENTE" ]]; then
    ULTIMO=$(ls -1 "$CARPETA" 2>/dev/null | grep -E '^expediente-rosa-[0-9TZ]+\.rdb\.age$' | sort | tail -1)
    if [[ -n "$ULTIMO" ]]; then problema "el último respaldo tiene más de 26 horas: $ULTIMO"
    else problema "no hay ningún respaldo en $CARPETA"; fi
  fi
fi

((${#PROBLEMAS[@]})) || exit 0
TEXTO=$(printf '%s\n' "${PROBLEMAS[@]}")
echo "$TEXTO"
AVISO=$(ajuste VIGILAR_AVISO_CMD)
if [[ -n "$AVISO" ]]; then
  sh -c "$AVISO \"\$1\"" aviso "$TEXTO" >/dev/null 2>&1 || echo "el aviso no salió: VIGILAR_AVISO_CMD terminó en error"
fi
exit 1
