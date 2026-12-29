#!/usr/bin/env bash
# Despliegue sin Docker en una sola máquina: Valkey y la API con el panel, los dos en 127.0.0.1.
# Necesita node 22 o más, pnpm (o corepack), valkey-server, valkey-cli, openssl y curl.
# No abre nada a internet: eso lo hace un proxy o un túnel aparte (docs/despliegue.md, «Sin Docker»).
#
#   despliegue/nativo/rosa.sh preparar    crea la carpeta de estado, inventa los secretos y construye la API
#   despliegue/nativo/rosa.sh levantar    arranca Valkey y la API y espera a que estén sanos
#   despliegue/nativo/rosa.sh demo        cuentas de demostración con contraseñas nuevas y pacientes ficticias
#   despliegue/nativo/rosa.sh salud       0 si Valkey y la API responden
#   despliegue/nativo/rosa.sh humo        scripts/humo.sh contra esta instalación
#   despliegue/nativo/rosa.sh respaldar   copia la base, comprueba que se puede cargar y conserva las últimas
#   despliegue/nativo/rosa.sh archivar    saca la bitácora vieja a un archivo cifrado y la borra (si BITACORA_ARCHIVAR_DIAS está puesta);
#                                         con BITACORA_ARCHIVO_S3 no borra nada que no haya subido. También: archivar pendientes,
#                                         archivar apartar ARCHIVO y archivar --bitacora-entera (docs/despliegue.md, «Bitácora»)
#   despliegue/nativo/rosa.sh estado      qué corre y en qué puertos
#   despliegue/nativo/rosa.sh bajar       detiene la API y Valkey; los datos se quedan
#
# ROSA_DIR dice dónde vive el estado (secretos, datos, respaldos y logs). Por omisión, .rosa en el repo.
set -euo pipefail
REPO=$(cd "$(dirname "$0")/../.." && pwd)
ROSA_DIR=${ROSA_DIR:-$REPO/.rosa}
ENV="$ROSA_DIR/.env"
umask 077

falla() { echo "rosa: $1" >&2; exit 1; }
huella() { openssl dgst -sha256 -r | cut -d' ' -f1; }
vivo() { [[ -f "$1" ]] && kill -0 "$(cat "$1")" 2>/dev/null; }
ocupado() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
cargar() {
  [[ -f "$ENV" ]] || falla "falta $ENV: corre primero «rosa.sh preparar»"
  set -a; source "$ENV"; set +a
  URL=http://127.0.0.1:$PUERTO_API
  export VALKEY_URL="redis://api:$VALKEY_CONTRASENA@127.0.0.1:$PUERTO_VALKEY"
}
vk() { REDISCLI_AUTH=$VALKEY_CONTRASENA valkey-cli -h 127.0.0.1 -p "$PUERTO_VALKEY" --user api --no-auth-warning "$@"; }
esperar() { # esperar <segundos> <comando…>
  local hasta=$((SECONDS + $1)); shift
  until "$@" >/dev/null 2>&1; do (( SECONDS < hasta )) || return 1; sleep 0.3; done
}
api_sana() { [[ "$(curl -s --max-time 3 "$URL/api/salud")" == *'"ok":true'* ]]; }

preparar() {
  for c in node valkey-server valkey-cli openssl curl; do command -v "$c" >/dev/null || falla "falta $c en esta máquina"; done
  mkdir -p "$ROSA_DIR"/{valkey/datos,respaldos,logs}
  if [[ ! -f "$ENV" ]]; then
    { grep -vE '^[[:space:]]*(#|$)' "$REPO/despliegue/nativo/env.ejemplo"
      echo "VALKEY_CONTRASENA=$(openssl rand -hex 24)"
      echo "CLAVE_DATOS=$(openssl rand -base64 32)"
    } > "$ENV"
    echo "Secretos nuevos en $ENV. Guarda CLAVE_DATOS también fuera de esta máquina: sin ella no se leen notas ni consentimientos."
  fi
  cargar
  # La cuenta de respaldo solo puede pedir una copia completa. Su contraseña no sale de esta carpeta.
  [[ -f "$ROSA_DIR/valkey/respaldo.clave" ]] || openssl rand -hex 32 > "$ROSA_DIR/valkey/respaldo.clave"
  { echo "user default off"
    echo "user api on #$(printf %s "$VALKEY_CONTRASENA" | huella) ~* &* +@all -@admin -@dangerous +info"
    echo "user respaldo on #$(tr -d '\n' < "$ROSA_DIR/valkey/respaldo.clave" | huella) -@all +ping +sync +psync +replconf"
  } > "$ROSA_DIR/valkey/usuarios.acl"
  # Lo mismo que despliegue/valkey.conf, con rutas y puerto de esta máquina.
  { grep -vE '^(dir|aclfile) ' "$REPO/despliegue/valkey.conf"
    echo "bind 127.0.0.1"
    echo "port $PUERTO_VALKEY"
    echo "dir $ROSA_DIR/valkey/datos"
    echo "aclfile $ROSA_DIR/valkey/usuarios.acl"
  } > "$ROSA_DIR/valkey/valkey.conf"
  local pnpm=(pnpm); command -v pnpm >/dev/null || pnpm=(corepack pnpm)
  (cd "$REPO/api" && "${pnpm[@]}" install --frozen-lockfile --silent && "${pnpm[@]}" -s build)
  echo "Listo: API construida en api/dist y estado en $ROSA_DIR"
}

levantar() {
  cargar
  [[ -f "$REPO/api/dist/index.js" ]] || falla "falta api/dist: corre «rosa.sh preparar»"
  if ! vivo "$ROSA_DIR/valkey.pid"; then
    ocupado "$PUERTO_VALKEY" && falla "el puerto $PUERTO_VALKEY ya lo usa otro proceso: cambia PUERTO_VALKEY en $ENV y corre «preparar»"
    nohup valkey-server "$ROSA_DIR/valkey/valkey.conf" </dev/null >>"$ROSA_DIR/logs/valkey.log" 2>&1 &
    echo $! > "$ROSA_DIR/valkey.pid"
  fi
  esperar 20 vk ping || falla "Valkey no respondió; mira $ROSA_DIR/logs/valkey.log"
  if ! vivo "$ROSA_DIR/api.pid"; then
    ocupado "$PUERTO_API" && falla "el puerto $PUERTO_API ya lo usa otro proceso: cambia PUERTO_API en $ENV"
    VERSION=$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo sin-version)
    # exec: el pid que se anota es el de node, y no queda un shell con la terminal abierta.
    (cd "$REPO/api" && NODE_ENV=production PORT=$PUERTO_API ESCUCHA=127.0.0.1 VERSION=$VERSION \
      exec nohup node dist/index.js </dev/null >>"$ROSA_DIR/logs/api.log" 2>&1) &
    echo $! > "$ROSA_DIR/api.pid"
  fi
  esperar 30 api_sana || falla "la API no respondió; mira $ROSA_DIR/logs/api.log"
  echo "Arriba: $URL/panel/ · $(curl -s "$URL/api/salud")"
}

archivar() {
  cargar
  [[ -z "${BITACORA_ARCHIVAR_DIAS:-}" ]] || command -v age >/dev/null || falla "BITACORA_ARCHIVAR_DIAS está puesta pero falta age en esta máquina"
  export BITACORA_ARCHIVO_DIR=${BITACORA_ARCHIVO_DIR:-$ROSA_DIR/archivo-bitacora}
  local s3=${BITACORA_ARCHIVO_S3:-}
  bitacora() { (cd "$REPO/api" && node dist/bitacora.js "$@" </dev/null); }
  case "${1:-}" in pendientes|apartar) bitacora "$@"; return ;; esac
  # Sin días no se archiva nada, y sin S3 no hay nada que subir: lo decide el comando.
  if [[ -z "${BITACORA_ARCHIVAR_DIAS:-}" || -z "$s3" ]]; then bitacora archivar "$@"; return; fi
  # Con BITACORA_ARCHIVO_S3: nada se borra de Valkey sin haber subido antes. Si no sube, termina en error y no borra.
  command -v aws >/dev/null || falla "BITACORA_ARCHIVO_S3 está puesta pero falta aws en esta máquina: no se archivó ni se borró nada"
  subir() {
    local lista a f
    lista=$(bitacora pendientes) || falla "no se pudo saber qué archivos faltan de subir: no se borró nada de Valkey"
    while read -r a; do
      [[ -n "$a" ]] || continue
      for f in "$a" "$a.sha256" "$a.json"; do
        aws s3 cp --only-show-errors "$f" "${s3%/}/" || falla "$f no subió a $s3: no se borró nada de Valkey"
      done
    done <<<"$lista"
  }
  # Primero lo que una corrida anterior dejó a medias; luego lo nuevo.
  subir; bitacora borrar
  bitacora archivar --sin-borrar "$@"
  subir; bitacora borrar
}

demo() {
  cargar; api_sana || falla "la API no está arriba"
  local cuentas="$ROSA_DIR/cuentas-demo.txt" alta clave
  : > "$cuentas"
  # Contraseñas nuevas en cada corrida: la de la demo local es pública y aquí no se usa.
  while IFS='|' read -r login rol nombre cedula; do
    alta=$(cd "$REPO/api" && node dist/usuario.js alta "$login" "$rol" "$nombre" ${cedula:+"$cedula"} </dev/null)
    clave=${alta##*vez: }
    echo "$login $rol $clave" >> "$cuentas"
  done <<'FIN'
enfermera|enfermeria|Rocío Hernández (ficticia)|
medico|medico|Dr. Martín Cruz (ficticio)|
coordinacion|coordinacion|Ana López (ficticia)|
patologia|patologia|Dra. Patricia Ruiz (ficticia)|1234567
FIN
  clave=$(awk '$1=="coordinacion"{print $3}' "$cuentas")
  (cd "$REPO/api" && API_URL=$URL/api SEED_USUARIO=coordinacion SEED_CONTRASENA=$clave \
    SEED_ARCHIVO=${SEED_ARCHIVO:-$REPO/seed/pacientes.json} node_modules/.bin/tsx scripts/seed.ts) | tail -4
  echo "Cuentas y contraseñas de demostración en $cuentas (solo datos ficticios)."
}

salud() {
  cargar
  [[ "$(vk ping 2>&1)" == PONG ]] || falla "Valkey no responde en 127.0.0.1:$PUERTO_VALKEY"
  local s; s=$(curl -s --max-time 5 "$URL/api/salud") || falla "la API no responde en $URL"
  [[ "$s" == *'"ok":true'* && "$s" == *'"cifrado":true'* ]] || falla "la API no está sana: $s"
  echo "sana: $s"
}

humo() {
  cargar
  local c="$ROSA_DIR/cuentas-demo.txt"; [[ -f "$c" ]] || falla "faltan las cuentas: corre «rosa.sh demo»"
  HUMO_USUARIO=enfermera HUMO_CONTRASENA=$(awk '$1=="enfermera"{print $3}' "$c") "$REPO/scripts/humo.sh" "${1:-$URL}"
}

respaldar() {
  cargar
  local carpeta=${RESPALDO_DIR:-$ROSA_DIR/respaldos} conservar=${RESPALDO_CONSERVAR:-14}
  local nombre="expediente-rosa-$(date -u +%Y%m%dT%H%M%SZ).rdb"
  t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
  local llaves; llaves=$(vk dbsize) || falla "Valkey no responde"
  [[ "$llaves" =~ ^[0-9]+$ && "$llaves" -gt 2 ]] || falla "la base está vacía: no se respalda"
  REDISCLI_AUTH=$(cat "$ROSA_DIR/valkey/respaldo.clave") valkey-cli -h 127.0.0.1 -p "$PUERTO_VALKEY" --user respaldo --no-auth-warning --rdb "$t/copia.rdb" >"$t/salida" 2>&1 \
    || { cat "$t/salida" >&2; falla "no se pudo copiar la base"; }
  # Un respaldo que no se puede cargar no es un respaldo: se abre en un Valkey desechable y se cuentan las llaves.
  local puerto=$((PUERTO_VALKEY + 1))
  ocupado "$puerto" && falla "el puerto $puerto, que se usa para comprobar el respaldo, está ocupado"
  mkdir "$t/prueba"; cp "$t/copia.rdb" "$t/prueba/dump.rdb"
  valkey-server --bind 127.0.0.1 --port "$puerto" --dir "$t/prueba" --save "" --appendonly no >/dev/null 2>&1 & local pid=$!
  local cargadas=; esperar 20 valkey-cli -h 127.0.0.1 -p "$puerto" ping && cargadas=$(valkey-cli -h 127.0.0.1 -p "$puerto" dbsize)
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null || true
  [[ "$cargadas" =~ ^[0-9]+$ && "$cargadas" -gt 2 ]] || falla "el respaldo no se pudo cargar: no se guardó"
  mkdir -p "$carpeta"
  if [[ -n "${RESPALDO_LLAVE_PUBLICA:-}" ]]; then
    command -v age >/dev/null || falla "RESPALDO_LLAVE_PUBLICA está puesta pero falta age en esta máquina"
    nombre+=.age; age -r "$RESPALDO_LLAVE_PUBLICA" -o "$carpeta/$nombre" "$t/copia.rdb"
  else
    echo "aviso: sin RESPALDO_LLAVE_PUBLICA el respaldo queda sin cifrar. Solo sirve con datos ficticios." >&2
    cp "$t/copia.rdb" "$carpeta/$nombre"
  fi
  (cd "$carpeta" && echo "$(huella < "$nombre")  $nombre" > "$nombre.sha256"
    ls -1 | grep -E '^expediente-rosa-[0-9TZ]+\.rdb(\.age)?$' | sort -r | tail -n "+$((conservar + 1))" | while read -r viejo; do rm -f "$viejo" "$viejo.sha256"; done)
  echo "$carpeta/$nombre · $cargadas llaves cargadas en la comprobación, $llaves en la base"
}

estado() {
  cargar
  vivo "$ROSA_DIR/valkey.pid" && echo "valkey  arriba  127.0.0.1:$PUERTO_VALKEY  pid $(cat "$ROSA_DIR/valkey.pid")" || echo "valkey  abajo"
  vivo "$ROSA_DIR/api.pid" && echo "api     arriba  127.0.0.1:$PUERTO_API  pid $(cat "$ROSA_DIR/api.pid")" || echo "api     abajo"
  echo "respaldos: $(ls -1 "${RESPALDO_DIR:-$ROSA_DIR/respaldos}" 2>/dev/null | grep -cE '\.rdb(\.age)?$' || true)"
}

bajar() {
  # Primero la API, para que termine lo que tiene en curso; Valkey escribe al cerrar.
  for p in api valkey; do
    if vivo "$ROSA_DIR/$p.pid"; then
      kill "$(cat "$ROSA_DIR/$p.pid")"
      esperar 15 bash -c "! kill -0 $(cat "$ROSA_DIR/$p.pid") 2>/dev/null" || falla "$p no terminó"
    fi
    rm -f "$ROSA_DIR/$p.pid"
  done
  echo "Abajo. Los datos siguen en $ROSA_DIR/valkey/datos"
}

case "${1:-}" in
  preparar|levantar|demo|salud|respaldar|estado|bajar) "$1" ;;
  humo) humo "${2:-}" ;;
  archivar) shift; archivar "$@" ;;
  *) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
