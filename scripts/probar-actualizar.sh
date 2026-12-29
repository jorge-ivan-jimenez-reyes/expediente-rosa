#!/usr/bin/env bash
# Ida y regreso de scripts/actualizar.sh, sin Docker ni red: un repo de juguete hace de servidor,
# y `docker` y `curl` son dobles que anotan lo que se les pide. Lo que un commit de juguete trae
# decide qué falla: el archivo `no-construye`, `no-arranca` o `humo-falla`.
set -uo pipefail
AQUI=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
BIEN=0 MAL=0
ok() { echo "  ok   $1"; BIEN=$((BIEN + 1)); }
mal() { echo "  MAL  $1"; MAL=$((MAL + 1)); sed 's/^/         | /' "$T/salida" 2>/dev/null; }
igual() { [[ "$2" == "$3" ]] && ok "$1" || mal "$1: esperaba «$3», llegó «$2»"; }
trae() { [[ "$2" == *"$3"* ]] && ok "$1" || mal "$1: no trae «$3»"; }
no_trae() { [[ "$2" != *"$3"* ]] && ok "$1" || mal "$1: trae «$3»"; }

# --- Los dobles -------------------------------------------------------------------------------
mkdir "$T/bin"
cat > "$T/bin/docker" <<'FIN'
#!/usr/bin/env bash
# Anota la llamada con la VERSION del .env. `up` deja «corriendo» esa versión, salvo que el commit diga que no.
version=$(sed -n 's/^VERSION=//p' .env | tail -1)
echo "$version $*" >> "$BITACORA"
case " $* " in
  *" ps "*) [[ -f "$ESTADO/proxy" ]] && echo proxy-1; exit 0 ;;
  *" build "*) [[ -f no-construye ]] && { echo "doble: la imagen no construye" >&2; exit 17; }; exit 0 ;;
  *" up "*)
    [[ -f "$ESTADO/no-regresa" && " $* " != *" --build "* ]] && { echo "doble: tampoco arranca la anterior" >&2; exit 1; }
    [[ -f no-arranca ]] && { rm -f "$ESTADO/corriendo"; echo "doble: la API no quedó sana" >&2; exit 1; }
    echo "$version" > "$ESTADO/corriendo"; exit 0 ;;
  *" logs "*) echo "doble: últimas líneas del log"; exit 0 ;;
esac
FIN
cat > "$T/bin/curl" <<'FIN'
#!/usr/bin/env bash
echo "curl $*" >> "$BITACORA"
[[ -f "$ESTADO/corriendo" ]] || exit 7
echo "{\"ok\":true,\"valkey\":\"PONG\",\"cifrado\":true,\"version\":\"$(cat "$ESTADO/corriendo")\"}"
FIN
chmod +x "$T/bin/docker" "$T/bin/curl"
export PATH="$T/bin:$PATH" BITACORA="$T/bitacora" ESTADO="$T/estado"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=prueba GIT_AUTHOR_EMAIL=prueba@ejemplo.org GIT_COMMITTER_NAME=prueba GIT_COMMITTER_EMAIL=prueba@ejemplo.org
unset HUMO_USUARIO HUMO_CONTRASENA RESPALDO_LLAVE_PUBLICA PUERTO_API VERSION COMPOSE_PROFILES

# --- El repo de juguete: origen, quien publica y el servidor ---------------------------------------
git init -q --bare -b main "$T/origen.git"
git clone -q "$T/origen.git" "$T/autor" 2>/dev/null
cd "$T/autor" && git checkout -q -b main
mkdir scripts despliegue
cp "$AQUI/actualizar.sh" scripts/
cat > scripts/respaldar.sh <<'FIN'
#!/usr/bin/env bash
echo "respaldar $(git rev-parse --short HEAD)" >> "$BITACORA"
[[ -f "$ESTADO/respaldo-falla" ]] && { echo "respaldar: Valkey no responde" >&2; exit 1; }
echo /respaldos/expediente-rosa-ficticio.rdb.age
FIN
cat > scripts/humo.sh <<'FIN'
#!/usr/bin/env bash
echo "humo $1 $HUMO_USUARIO $(git rev-parse --short HEAD)" >> "$BITACORA"
[[ -f humo-falla ]] && { echo "  MAL  login: esperaba «200», llegó «500»"; echo "20 bien, 1 mal"; exit 1; }
echo "33 bien, 0 mal"
FIN
chmod +x scripts/*.sh
echo 'name: juguete' > compose.prod.yml; echo .env > .gitignore; echo uno > despliegue/valkey.conf
publica() { git add -A && git commit -q -m "$1" && git push -q origin HEAD:main && git rev-parse --short HEAD; }
V1=$(publica "versión 1")
git clone -q "$T/origen.git" "$T/servidor"
S="$T/servidor"
printf 'VERSION=%s\nVALKEY_CONTRASENA=ficticia\nRESPALDO_LLAVE_PUBLICA=age1ficticia\nHUMO_USUARIO=enfermera\nHUMO_CONTRASENA=ficticia\n' "$V1" > "$S/.env"
chmod 600 "$S/.env"
mkdir "$ESTADO"; echo "$V1" > "$ESTADO/corriendo"

# corre [argumentos]: ejecuta el script del servidor y deja salida, código y bitácora nueva.
corre() { : > "$BITACORA"; (cd "$S" && scripts/actualizar.sh "$@") > "$T/salida" 2>&1; CODIGO=$?; SALIDA=$(cat "$T/salida"); LLAMADAS=$(cat "$BITACORA"); }
en_servidor() { git -C "$S" rev-parse --short HEAD; }
en_env() { sed -n 's/^VERSION=//p' "$S/.env"; }
linea() { grep -n -m1 -- "$1" "$BITACORA" | cut -d: -f1; }

echo "Ida: hay una versión nueva en origin/main"
V2=$(echo dos > version && publica "versión 2")
corre
igual "termina bien" "$CODIGO" 0
igual "el servidor queda en el commit nuevo" "$(en_servidor)" "$V2"
igual "VERSION en .env es el commit corto" "$(en_env)" "$V2"
igual "VERSION aparece una sola vez" "$(grep -c '^VERSION=' "$S/.env")" 1
trae "el resto de .env sigue" "$(cat "$S/.env")" "VALKEY_CONTRASENA=ficticia"
igual ".env conserva sus permisos" "$(ls -l "$S/.env" | cut -c1-10)" "-rw-------"
trae "levanta con el comando documentado" "$LLAMADAS" "$V2 compose -f compose.prod.yml up -d --build --wait"
trae "respalda con la versión que estaba" "$LLAMADAS" "respaldar $V1"
[[ $(linea "^respaldar") -lt $(linea " up -d") ]] && ok "el respaldo va antes de levantar" || mal "el respaldo no fue antes de levantar"
trae "corre el humo contra la API local" "$LLAMADAS" "humo http://127.0.0.1:8787 enfermera $V2"
igual "queda corriendo la nueva" "$(cat "$ESTADO/corriendo")" "$V2"
trae "dice de dónde a dónde" "$SALIDA" "$V1"
no_trae "sin cambios en despliegue/, no recrea Valkey" "$LLAMADAS" "--force-recreate"
no_trae "sin proxy, no usa el perfil tls" "$LLAMADAS" "--profile tls up"

echo "Regreso: la versión nueva no pasa el humo"
V3=$(touch humo-falla && publica "versión 3: rompe el login")
corre
igual "termina con error" "$CODIGO" 1
igual "el servidor regresa al commit anterior" "$(en_servidor)" "$V2"
igual "VERSION regresa" "$(en_env)" "$V2"
igual "queda corriendo la anterior" "$(cat "$ESTADO/corriendo")" "$V2"
trae "sí llegó a levantar la nueva" "$LLAMADAS" "$V3 compose -f compose.prod.yml up -d --build --wait"
trae "y volvió a levantar la anterior, sin construir" "$LLAMADAS" "$V2 compose -f compose.prod.yml up -d --wait"
trae "dice que falló el humo" "$SALIDA" "humo"
trae "enseña lo que dijo el humo" "$SALIDA" "20 bien, 1 mal"
trae "dice a qué commit regresó" "$SALIDA" "$V2"
trae "dice qué commit no sirvió" "$SALIDA" "$V3"

echo "Regreso: la versión nueva no construye"
git -C "$T/autor" rm -q humo-falla
V4=$(cd "$T/autor" && touch no-construye && publica "versión 4: no construye")
corre
igual "termina con error" "$CODIGO" 1
igual "el servidor regresa" "$(en_servidor)" "$V2"
igual "VERSION regresa" "$(en_env)" "$V2"
no_trae "nunca detuvo lo que corría" "$LLAMADAS" " up "
trae "dice que falló la construcción" "$SALIDA" "la construcción"
trae "enseña el error" "$SALIDA" "la imagen no construye"

echo "Regreso: la versión nueva no arranca"
git -C "$T/autor" rm -q no-construye
V5=$(cd "$T/autor" && touch no-arranca && publica "versión 5: no arranca")
corre
igual "termina con error" "$CODIGO" 1
igual "el servidor regresa" "$(en_servidor)" "$V2"
igual "queda corriendo la anterior" "$(cat "$ESTADO/corriendo")" "$V2"
trae "dice que falló el arranque" "$SALIDA" "el arranque"
trae "enseña el log" "$SALIDA" "últimas líneas del log"
no_trae "no corre el humo sobre algo que no arrancó" "$LLAMADAS" "humo http"

echo "Ni la anterior vuelve"
V6=$(cd "$T/autor" && echo seis > version && publica "versión 6: tampoco arranca")
touch "$ESTADO/no-regresa"
corre
igual "termina con un código distinto" "$CODIGO" 2
trae "dice que el servicio quedó caído" "$SALIDA" "SIN SERVICIO"
igual "deja el commit anterior para arreglarlo a mano" "$(en_servidor)" "$V2"
trae "dice qué commit no sirvió" "$SALIDA" "$V6"
rm "$ESTADO/no-regresa"; echo "$V2" > "$ESTADO/corriendo"

echo "El respaldo falla: no se toca nada"
git -C "$T/autor" rm -q no-arranca
V7=$(cd "$T/autor" && echo siete > version && echo dos > despliegue/valkey.conf && publica "versión 7: cambia la configuración de Valkey")
touch "$ESTADO/respaldo-falla"
corre
igual "termina con error" "$CODIGO" 1
igual "el servidor sigue donde estaba" "$(en_servidor)" "$V2"
no_trae "no llama a docker para construir ni levantar" "$LLAMADAS" " build"
trae "dice que fue el respaldo" "$SALIDA" "respaldo"
corre --sin-respaldo
igual "con --sin-respaldo sí avanza" "$CODIGO" 0
no_trae "y no respalda" "$LLAMADAS" "respaldar"
igual "queda en la nueva" "$(en_servidor)" "$V7"
trae "cambió despliegue/: recrea los contenedores" "$LLAMADAS" "up -d --build --wait --force-recreate"
rm "$ESTADO/respaldo-falla"

echo "Otra referencia, el proxy y lo que no está configurado"
corre "$V2"
igual "acepta un commit como argumento" "$CODIGO" 0
igual "queda en ese commit" "$(en_servidor)" "$V2"
igual "VERSION es ese commit" "$(en_env)" "$V2"
corre no-existe
igual "una referencia que no existe termina con error" "$CODIGO" 1
igual "y no mueve nada" "$(en_servidor)" "$V2"
no_trae "ni respalda" "$LLAMADAS" "respaldar"
touch "$ESTADO/proxy"
grep -v -e '^RESPALDO_LLAVE_PUBLICA=' -e '^HUMO_' -e '^VERSION=' "$S/.env" > "$T/env" && cat "$T/env" > "$S/.env"
corre
igual "sin respaldo ni humo configurados, actualiza" "$CODIGO" 0
igual "queda en origin/main" "$(en_servidor)" "$V7"
igual "agrega VERSION si no estaba" "$(en_env)" "$V7"
no_trae "no respalda sin llave pública" "$LLAMADAS" "respaldar"
trae "avisa que no hubo respaldo" "$SALIDA" "RESPALDO_LLAVE_PUBLICA"
no_trae "no corre humo.sh sin cuenta" "$LLAMADAS" "humo http"
trae "pero revisa /api/salud" "$LLAMADAS" "curl"
trae "avisa que el humo completo no corrió" "$SALIDA" "HUMO_USUARIO"
trae "con el proxy corriendo, usa el perfil tls" "$LLAMADAS" "--profile tls up -d --build --wait"
rm "$ESTADO/proxy"

echo "La versión que contesta no es la que se pidió"
V8=$(cd "$T/autor" && echo ocho > version && publica "versión 8")
cat > "$T/bin/curl" <<'FIN'
#!/usr/bin/env bash
echo '{"ok":true,"valkey":"PONG","cifrado":true,"version":"otra"}'
FIN
corre
igual "termina con error" "$CODIGO" 1
igual "regresa" "$(en_servidor)" "$V7"
trae "dice qué versión contestó" "$SALIDA" "otra"

echo "Cambios locales en el servidor"
echo local >> "$S/version"
corre
igual "termina con error" "$CODIGO" 1
trae "dice que hay cambios sin guardar" "$SALIDA" "cambios"
no_trae "no llama a docker para construir" "$LLAMADAS" " build"
igual "no los pisa" "$(tail -1 "$S/version")" local

echo "$BIEN bien, $MAL mal"
[[ $MAL == 0 ]]
