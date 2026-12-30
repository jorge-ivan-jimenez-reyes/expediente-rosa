# Lo que comparten scripts/archivar-bitacora.sh y despliegue/nativo/rosa.sh archivar. Se carga con `source`.
# Quien lo carga define:
#   bitacora            función que corre el comando (dist/bitacora.js) con sus argumentos
#   falla               función que avisa y termina con error
#   BITACORA_EN_DISCO   la carpeta de los archivos, vista desde esta máquina
#   BITACORA_S3         a dónde se suben (vacío: no se suben)
#
# Nada se borra de Valkey sin haberse subido: `borrar` recibe, por nombre, solo los archivos que esta misma
# corrida subió y confirmó. Lo que otra corrida archive entre tanto no está en esa lista y no se toca.

# Una corrida a la vez en esta carpeta. Con mkdir, que es atómico y existe en todos lados (flock no está en macOS).
# Si quien lo tenía ya no existe (kill -9, se fue la luz), se toma.
bitacora_candado() {
  local candado="$BITACORA_EN_DISCO/.candado-corrida" de
  if ! mkdir "$candado" 2>/dev/null; then
    de=$(cat "$candado/pid" 2>/dev/null || true)
    if [[ -z "$de" ]] || kill -0 "$de" 2>/dev/null; then
      echo "Hay otra corrida archivando la bitácora${de:+ (proceso $de)}: esta no hizo nada." >&2
      return 1
    fi
    # Renombrar es atómico: de dos que lo vean muerto, solo una se lo lleva.
    mv "$candado" "$candado.muerto.$$" 2>/dev/null && rm -rf "$candado.muerto.$$"
    mkdir "$candado" 2>/dev/null || { echo "Hay otra corrida archivando la bitácora: esta no hizo nada." >&2; return 1; }
  fi
  echo $$ > "$candado/pid"
  BITACORA_CANDADO=$candado
}
bitacora_soltar() {
  [[ -n "${BITACORA_CANDADO:-}" && "$(cat "$BITACORA_CANDADO/pid" 2>/dev/null || true)" == "$$" ]] && rm -rf "$BITACORA_CANDADO"
  BITACORA_CANDADO=
}

# Sube y confirma lo que está pendiente en este momento, y borra de Valkey solo eso.
bitacora_tanda() {
  local lista a f n=0
  local -a suyos
  lista=$(bitacora pendientes) || falla "no se pudo saber qué archivos faltan de subir: no se borró nada de Valkey"
  while read -r a; do
    [[ -n "$a" ]] || continue
    suyos[n]=$(basename "$a"); n=$((n + 1))
  done <<<"$lista"
  [[ $n -gt 0 ]] || return 0
  if [[ -n "${BITACORA_S3:-}" ]]; then
    for a in "${suyos[@]}"; do
      for f in "$a" "$a.sha256" "$a.json"; do
        aws s3 cp --only-show-errors "$BITACORA_EN_DISCO/$f" "${BITACORA_S3%/}/" || falla "$f no subió a $BITACORA_S3: no se borró nada de Valkey"
        aws s3 ls "${BITACORA_S3%/}/$f" >/dev/null || falla "$f no aparece en $BITACORA_S3 después de subirlo: no se borró nada de Valkey"
      done
    done
  fi
  bitacora borrar "${suyos[@]}"
}

# Primero lo que una corrida anterior dejó a medias; luego lo nuevo.
bitacora_corrida() {
  bitacora_candado || return 1
  # BITACORA_AL_SALIR: lo que quien carga esto ya hacía al salir (el trap se reemplaza, no se suma).
  trap 'bitacora_soltar; '"${BITACORA_AL_SALIR:-:}" EXIT
  bitacora_tanda
  bitacora archivar --sin-borrar "$@"
  bitacora_tanda
  bitacora_soltar
}
