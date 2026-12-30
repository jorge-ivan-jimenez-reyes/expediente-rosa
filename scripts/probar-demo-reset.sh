#!/usr/bin/env bash
# Prueba scripts/demo-prod-reset.sh. Lo peor que puede hacer es borrar una base con pacientes de verdad, así
# que casi todo aquí es comprobar que se niega.
#
# Primero sin Docker (SIN_DOCKER=1 corre solo esta parte): un servidor de juguete con su propio .env, y
# `docker` es un doble que anota lo que se le pide y guarda «la base» en un archivo. Si en la máquina hay
# valkey-server, además corre el borrado de verdad contra uno temporal.
# Después con Docker, contra compose.prod.yml, en una copia del repo con su .env: no toca un despliegue
# existente; usa su propio proyecto, volúmenes, puerto y secretos.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO=$PWD
T=$(mktemp -d)
VALKEY_PID= VIVO=
limpiar_juguete() { for p in $VALKEY_PID $VIVO; do kill "$p" 2>/dev/null || true; done; chmod -R u+w "$T" 2>/dev/null || true; rm -rf "$T"; }
trap limpiar_juguete EXIT
ok() { echo "  ok   $1"; }
falla() { echo "  MAL  $1"; sed 's/^/         | /' "$T/salida" 2>/dev/null | tail -30; exit 1; }
igual() { [[ "$2" == "$3" ]] && ok "$1" || falla "$1: esperaba «$3», llegó «$2»"; }
trae() { [[ "$2" == *"$3"* ]] && ok "$1" || falla "$1: no trae «$3»"; }
no_trae() { [[ "$2" != *"$3"* ]] && ok "$1" || falla "$1: trae «$3»"; }
unset DEMO DEMO_CUENTAS DEMO_SEED DEMO_URL COMPOSE_ENV_FILES CANDADO_DE RESPALDO_LLAVE_PUBLICA PUERTO_API

# --- Sin Docker ---------------------------------------------------------------------------------
S="$T/servidor"; export BITACORA="$T/bitacora" ESTADO="$T/estado" LLAVES="$T/llaves"
mkdir -p "$T/bin" "$S/scripts" "$S/seed" "$ESTADO"
cat > "$T/bin/docker" <<'FIN'
#!/usr/bin/env bash
# Anota la llamada. «La base» es $LLAVES, una llave por línea; con VALKEY_REAL, las órdenes de Valkey van a uno de verdad.
echo "docker $*" >> "$BITACORA"
if [[ -n "${VALKEY_REAL:-}" && " $* " == *" exec -T valkey "* ]]; then
  while [[ "$1" != _ ]]; do shift; done; shift
  exec $VALKEY_REAL "$@"
fi
case " $* " in
  *" config --environment "*) grep -v '^#' .env; [[ -z "${DEMO+x}" ]] || echo "DEMO=$DEMO" ;; # como compose: lo heredado gana
  *" up "*) [[ -f "$ESTADO/no-arranca" ]] && { echo "doble: la API no quedó sana" >&2; exit 1; }; touch "$ESTADO/api" ;;
  *" stop api "*) rm -f "$ESTADO/api"; [[ ! -f "$ESTADO/no-vuelve" ]] || touch "$ESTADO/no-arranca" ;;
  *"usuario.js importar --revisar "*) cat > /dev/null
    [[ -f "$ESTADO/base-ajena" ]] && { echo "Error: esa base tiene datos y no trae la marca de demostración (demo:marca)" >&2; exit 1; } ;;
  *"usuario.js importar "*) cat > /dev/null; echo demo:marca >> "$LLAVES"; echo usuario:coordinacion >> "$LLAVES"; echo "Cuentas: coordinacion" ;;
  *"seed.js "*) cat > /dev/null
    [[ -f "$ESTADO/seed-falla" ]] && { echo "doble: el seed no entra" >&2; exit 1; }
    echo pacientes >> "$LLAVES"; echo "Total: 2 pacientes" ;;
  *" EVAL "*"SIN-MARCA"*)
    [[ -f "$ESTADO/borrado-falla" ]] && { echo "doble: NOPERM" >&2; exit 1; }
    [[ -f "$ESTADO/sin-marca" ]] && { echo SIN-MARCA; exit 0; }
    : > "$LLAVES"; echo "VACIA 3" ;;
  *" EVAL "*) [[ -s "$LLAVES" ]] && echo si || echo no ;;
  *" DBSIZE "*) wc -l < "$LLAVES" | tr -d ' ' ;;
  *" SCARD "*) echo 3 ;;
esac
exit 0
FIN
chmod +x "$T/bin/docker"
cp scripts/demo-prod-reset.sh scripts/respaldo-comun.sh scripts/candado.sh scripts/restaurar.sh "$S/scripts/"
cp scripts/respaldar.sh "$S/scripts/respaldar-de-verdad.sh"
cat > "$S/scripts/respaldar.sh" <<'FIN'
#!/usr/bin/env bash
echo "respaldar" >> "$BITACORA"
[[ -f "$ESTADO/respaldo-falla" ]] && { echo "respaldar: no se pudo copiar o cifrar la base" >&2; exit 1; }
echo /respaldos/expediente-rosa-ficticio.rdb.age
FIN
cat > "$S/scripts/humo.sh" <<'FIN'
#!/usr/bin/env bash
echo "humo $1 $HUMO_USUARIO" >> "$BITACORA"; echo "33 bien, 0 mal"
FIN
chmod +x "$S"/scripts/*.sh
echo 'name: juguete' > "$S/compose.prod.yml"; echo '{"pacientes":[]}' > "$S/seed/pacientes.json"
CLAVE_FICTICIA=contrasena-ficticia-$$
printf '# login rol contraseña [Nombre]\n  # jefa coordinacion comentada-no-cuenta\nenfermera enfermeria otra-ficticia-%s\ncoordinacion coordinacion %s Ana López (ficticia)\n' "$$" "$CLAVE_FICTICIA" > "$T/cuentas.txt"
grep -v '^coordinacion' "$T/cuentas.txt" > "$T/sin-coordinacion.txt"
BASE_REAL=$'usuario:enfermera\nusuario:medico\npacientes'

# prepara <líneas de .env…>: una base con datos, la API arriba, nada anotado y ese .env (sin líneas, sin .env).
prepara() { rm -rf "$ESTADO" "$S/.env" "$S/.candado-operacion"; mkdir "$ESTADO"; touch "$ESTADO/api"; echo "$BASE_REAL" > "$LLAVES"; : > "$BITACORA"
  [[ $# == 0 ]] || printf '%s\n' "$@" > "$S/.env"; }
# corre [VARIABLE=valor…]: el script, con esas variables heredadas en el entorno.
corre() { CODIGO=0; (cd "$S" && env PATH="$T/bin:$PATH" "$@" scripts/demo-prod-reset.sh) > "$T/salida" 2>&1 || CODIGO=$?; SALIDA=$(cat "$T/salida"); LLAMADAS=$(cat "$BITACORA"); }
# intacta <qué>: salió con 1, la API no se detuvo y la base tiene las mismas llaves.
intacta() { igual "$1: sale con 1" "$CODIGO" 1
  no_trae "$1: no detiene la API" "$LLAMADAS" " stop "
  [[ -f "$ESTADO/api" ]] && ok "$1: la API sigue arriba" || falla "$1: la API quedó detenida"
  igual "$1: no borra ni una llave" "$(cat "$LLAVES")" "$BASE_REAL"; }
# ni_pregunta <qué> <por qué>: además, se negó sin llegar a llamar a docker.
ni_pregunta() { intacta "$1"; trae "$1: dice por qué" "$SALIDA" "$2"; igual "$1: no llama a docker" "$LLAMADAS" ""; }
DEMO_BIEN=(DEMO=1 "DEMO_CUENTAS=$T/cuentas.txt")

echo "El candado de .env no se abre desde el entorno"
prepara;                                           corre DEMO=1 "DEMO_CUENTAS=$T/cuentas.txt"; ni_pregunta "sin .env y con DEMO=1 heredado" "falta .env"
prepara DEMO=0 "DEMO_CUENTAS=$T/cuentas.txt";      corre DEMO=1; ni_pregunta "DEMO=0 en .env y DEMO=1 heredado" "no trae la línea DEMO=1"
prepara '#DEMO=1' "DEMO_CUENTAS=$T/cuentas.txt";   corre DEMO=1; ni_pregunta "#DEMO=1 en .env y DEMO=1 heredado" "no trae la línea DEMO=1"
prepara "DEMO_CUENTAS=$T/cuentas.txt";             corre DEMO=1; ni_pregunta ".env sin DEMO y DEMO=1 heredado" "no trae la línea DEMO=1"
for linea in ' DEMO=1' 'DEMO="1"' 'DEMO=1 ' 'DEMO=true' 'export DEMO=1' 'DEMO=11' $'DEMO=1\r'; do
  prepara "$linea" "DEMO_CUENTAS=$T/cuentas.txt";  corre DEMO=1; ni_pregunta "«${linea//$'\r'/\\r}» no es la línea exacta" "no trae la línea DEMO=1"
done
prepara DEMO=1 "DEMO_CUENTAS=$T/cuentas.txt" DEMO=0; corre DEMO=1; ni_pregunta "si DEMO se repite vale la última" "no trae la línea DEMO=1"
prepara "${DEMO_BIEN[@]}"; chmod 000 "$S/.env"
if [[ $EUID != 0 ]]; then corre DEMO=1 "DEMO_CUENTAS=$T/cuentas.txt"; ni_pregunta "con un .env que no se puede leer" "falta .env o no se puede leer"; fi
prepara DEMO=1;                                    corre "DEMO_CUENTAS=$T/cuentas.txt"; ni_pregunta "DEMO_CUENTAS solo heredado" "DEMO_CUENTAS, en .env"
prepara "${DEMO_BIEN[@]}";                         corre COMPOSE_ENV_FILES=/dev/null; ni_pregunta "con COMPOSE_ENV_FILES apuntando a otro lado" "COMPOSE_ENV_FILES"
cp "$T/cuentas.txt" "$S/cuentas.local"
prepara DEMO=1 "DEMO_CUENTAS=$S/cuentas.local";    corre; ni_pregunta "con las contraseñas dentro del repo" "fuera del repo"
prepara DEMO=1 "DEMO_CUENTAS=$T/sin-coordinacion.txt"; corre; ni_pregunta "sin cuenta de coordinación (la comentada no cuenta)" "necesita una cuenta de coordinacion"

echo "El candado de la base y el respaldo"
prepara "${DEMO_BIEN[@]}"; touch "$ESTADO/base-ajena"; corre; intacta "la base no trae la marca"
trae "dice que la base no pasó" "$SALIDA" "la base no pasó la revisión"
trae "dice en qué paso quedó" "$SALIDA" "se quedó en el paso «1/5"
prepara "${DEMO_BIEN[@]}" RESPALDO_LLAVE_PUBLICA=age1ficticia; touch "$ESTADO/respaldo-falla"; corre; intacta "el respaldo falló"
trae "corrió el respaldo" "$LLAMADAS" respaldar
trae "dice que no borró" "$SALIDA" "el respaldo falló. No se borró nada"
prepara "${DEMO_BIEN[@]}"; touch "$ESTADO/sin-marca"; corre
igual "si al borrar la marca ya no está: sale con 1" "$CODIGO" 1
igual "y no borra ni una llave" "$(cat "$LLAVES")" "$BASE_REAL"
[[ -f "$ESTADO/api" ]] && ok "y vuelve a levantar la API" || falla "la API quedó detenida"

echo "Una operación a la vez"
# Quien tiene el candado tiene que ser uno de estos scripts de verdad: uno que se llama respaldar.sh y no hace nada.
mkdir "$T/vivo"; printf '#!/usr/bin/env bash\nwhile :; do sleep 1; done\n' > "$T/vivo/respaldar.sh"
bash "$T/vivo/respaldar.sh" & VIVO=$!
C="$S/.candado-operacion"
candado() { mkdir "$C"; [[ -z "${1:-}" ]] || echo "$1" > "$C/pid"; }
viejo() { touch -t 202001010000 "$1"; }
# respalda: el respaldar.sh de verdad. Este .env no trae llave, así que si pasa el candado se queja de eso y de nada más.
respalda() { CODIGO=0; (cd "$S" && PATH="$T/bin:$PATH" scripts/respaldar-de-verdad.sh) > "$T/salida" 2>&1 || CODIGO=$?; SALIDA=$(cat "$T/salida"); }
pasa() { trae "$1: el respaldo no se queda bloqueado" "$SALIDA" "falta RESPALDO_LLAVE_PUBLICA"; no_trae "$1: no dice que corre otra" "$SALIDA" "ya corre otra operación"
  [[ ! -e "$C" ]] && ok "$1: no deja candado" || falla "$1: dejó el candado"; }
no_pasa() { igual "$1: respaldar.sh no corre" "$CODIGO-$(grep -c 'ya corre otra operación' "$T/salida")-$(cat "$BITACORA")" "1-1-"; }

prepara "${DEMO_BIEN[@]}"; candado "$VIVO"; corre
ni_pregunta "mientras corre otra operación" "ya corre otra operación"
[[ "$(cat "$C/pid")" == "$VIVO" ]] && ok "y no le quita el candado" || falla "le quitó el candado a la otra"
respalda; no_pasa "mientras corre otra operación"
CODIGO=0; touch "$T/llave" "$T/respaldo.rdb.age"; (cd "$S" && PATH="$T/bin:$PATH" scripts/restaurar.sh --llave "$T/llave" "$T/respaldo.rdb.age") > "$T/salida" 2>&1 || CODIGO=$?
igual "restaurar.sh tampoco corre con el candado tomado" "$CODIGO-$(grep -c 'ya corre otra operación' "$T/salida")-$(cat "$BITACORA")" "1-1-"
[[ "$(cat "$C/pid")" == "$VIVO" ]] && ok "ni el respaldo ni la restauración le quitan el candado" || falla "le quitaron el candado a la otra"

echo "Un candado muerto no detiene a nadie"
prepara "${DEMO_BIEN[@]}"; (exit 0) & MUERTO=$!; wait "$MUERTO"; candado "$MUERTO"; corre
igual "el proceso ya no existe: el reinicio corre" "$CODIGO" 0
prepara DEMO=1; candado "$MUERTO"; respalda; pasa "el proceso ya no existe"
prepara DEMO=1; candado 1; respalda; pasa "el pid ahora es de otro programa"
prepara "${DEMO_BIEN[@]}"; candado 1; corre
igual "el pid ahora es de otro programa: el reinicio corre" "$CODIGO" 0
prepara DEMO=1; candado; respalda; no_pasa "candado recién tomado, todavía sin pid"
prepara DEMO=1; candado; viejo "$C"; respalda; pasa "candado sin pid que ya tiene rato"
prepara DEMO=1; candado "$VIVO"; viejo "$C/pid"; respalda; no_pasa "candado viejo de una operación que sigue viva"
[[ "$(cat "$C/pid")" == "$VIVO" ]] && ok "y la edad no le quita el candado" || falla "le quitó el candado por viejo"
prepara DEMO=1; candado "$VIVO"; COLUMNS=20 respalda; no_pasa "con COLUMNS exportada, que le corta la salida a ps"
prepara DEMO=1; candado "no-es-un-pid"; respalda; pasa "candado con basura en el pid"
prepara DEMO=1; candado; echo 1 > "$C/relevo.1"; respalda; no_pasa "otro lo está relevando ahora"
prepara DEMO=1; candado; echo 1 > "$C/relevo.1"; viejo "$C"; respalda; pasa "otro murió relevando el candado"
if [[ $(id -u) != 0 ]]; then
  prepara DEMO=1; chmod 555 "$S"; respalda; chmod 755 "$S"
  trae "sin permiso para el candado: el respaldo sigue, como antes de que hubiera candado" "$SALIDA" "falta RESPALDO_LLAVE_PUBLICA"
  trae "y avisa" "$SALIDA" "se sigue sin candado"
  no_trae "sin decir que corre otra" "$SALIDA" "ya corre otra operación"
  prepara "${DEMO_BIEN[@]}"; chmod 555 "$S"; corre; chmod 755 "$S"
  intacta "sin permiso para el candado, el reinicio"; trae "dice que es por permiso" "$SALIDA" "no se puede crear el candado"
  no_trae "y no que corre otra" "$SALIDA" "ya corre otra operación"
  prepara DEMO=1; candado 1; chmod 555 "$C"; respalda
  trae "candado muerto que no se deja relevar: el respaldo sigue" "$SALIDA" "falta RESPALDO_LLAVE_PUBLICA"
  trae "y avisa" "$SALIDA" "se sigue sin candado"
  igual "sin tocarlo" "$(cat "$C/pid")" 1
  chmod 755 "$C"; prepara "${DEMO_BIEN[@]}"; candado 1; chmod 555 "$C"; corre
  intacta "candado muerto que no se deja relevar, el reinicio"; trae "dice que hay que borrarlo" "$SALIDA" "Bórralo a mano"
  chmod 755 "$C"
else
  echo "  SIN COMPROBAR: corriendo como root no se puede probar la falta de permiso para el candado"
fi

echo "El candado, por dentro"
# unidad <órdenes>: candado.sh cargado en un bash aparte, parado en el servidor de juguete.
unidad() { CODIGO=0; (cd "$S" && VIVO=$VIVO bash -c 'set -euo pipefail; falla() { echo "falla: $1"; exit 1; }; source scripts/candado.sh; '"$1") > "$T/salida" 2>&1 || CODIGO=$?; SALIDA=$(cat "$T/salida"); }
prepara; unidad 'toma_candado; [[ "$(cat .candado-operacion/pid)" == $$ ]]; suelta_candado; [[ ! -e .candado-operacion ]]'
igual "lo toma con su pid y lo suelta" "$CODIGO" 0
prepara; unidad 'toma_candado; echo $VIVO > .candado-operacion/pid; suelta_candado'
igual "si mientras tanto pasó a otro, al salir no se lo quita" "$CODIGO-$(cat "$C/pid" 2>/dev/null)" "0-$VIVO"
prepara; unidad 'toma_candado; mv .candado-operacion/pid .candado-operacion/relevo.1; (sleep 0.3; mv .candado-operacion/relevo.1 .candado-operacion/pid) & suelta_candado; wait'
[[ $CODIGO == 0 && ! -e "$C" ]] && ok "si al soltar alguien se llevó el pid para mirarlo, espera a que vuelva y suelta" || falla "no soltó el candado"
# Entre que uno ve al muerto y se lleva su pid, otro lo releva: lo que se llevó es de uno vivo, y lo devuelve.
prepara; candado 1; unidad 'mv() { [[ "$1" != */pid ]] || echo $VIVO > "$1"; command mv "$@"; }; toma_candado; echo ENTRA'
igual "si otro relevó al muerto justo antes, no entra" "$CODIGO-$(grep -c 'ya corre otra operación' "$T/salida")-$(grep -c ENTRA "$T/salida")" "1-1-0"
igual "y le devuelve el candado, sin restos" "$(cat "$C/pid" 2>/dev/null)-$(ls "$C" | tr '\n' ' ')" "$VIVO-pid "
# Sin ps no se puede mirar al dueño: solo entonces cuenta la edad.
mkdir "$T/sin-ps"; for h in stat date mkdir cat chmod ln rm mv rmdir grep sleep basename id; do ln -s "$(command -v "$h")" "$T/sin-ps/$h"; done
SIN_PS='PATH='"$T/sin-ps"'; toma_candado; echo ENTRA'
prepara; candado "$VIVO"; unidad "$SIN_PS"; igual "sin ps, un candado con pid reciente se respeta" "$CODIGO-$(cat "$C/pid")" "1-$VIVO"
prepara; candado "$VIVO"; viejo "$C/pid"; unidad "$SIN_PS"; trae "sin ps, uno de más de seis horas se releva" "$SALIDA" ENTRA

echo "Un candado muerto y varios a la vez: entra uno"
# Cada uno, ya con el candado, crea la carpeta «dentro» y la quita al salir: si la encuentra, hay dos dentro.
K="$T/carrera"; mkdir -p "$K/scripts"; cp scripts/candado.sh "$K/scripts/"
cat > "$K/scripts/respaldar.sh" <<'FIN'
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
falla() { echo "$1" > "no.$$"; exit 1; }
source scripts/candado.sh
# La mitad llega junta, al candado muerto; la otra mitad, repartida, mientras el que entró trabaja y suelta.
(( $$ % 2 )) || sleep "0.$(printf %02d $((RANDOM % 25)))"
toma_candado; trap suelta_candado EXIT
mkdir dentro 2>/dev/null || { echo dos > "dos.$$"; exit 3; }
sleep 0.05
echo si > "si.$$"; rmdir dentro
FIN
chmod +x "$K/scripts/respaldar.sh"
RONDAS=${CARRERA_RONDAS:-150} A_LA_VEZ=${CARRERA_PROCESOS:-8} DOS=0 NADIE=0 RESTOS=0 RAROS=0
for _ in $(seq "$RONDAS"); do
  rm -rf "$K/.candado-operacion" "$K/dentro" "$K"/si.* "$K"/no.* "$K"/dos.*
  mkdir "$K/.candado-operacion"; echo "$MUERTO" > "$K/.candado-operacion/pid"
  for _ in $(seq "$A_LA_VEZ"); do "$K/scripts/respaldar.sh" > /dev/null 2>&1 & done
  wait $(jobs -p | grep -vx "$VIVO") 2>/dev/null || true
  [[ -z "$(ls "$K" | grep '^dos\.' || true)" ]] || DOS=$((DOS + 1))
  [[ -n "$(ls "$K" | grep '^si\.' || true)" ]] || NADIE=$((NADIE + 1))
  [[ ! -e "$K/.candado-operacion" ]] || RESTOS=$((RESTOS + 1))
  RAROS=$((RAROS + $(cat "$K"/no.* 2>/dev/null | grep -vc 'ya corre otra operación' || true)))
done
igual "$A_LA_VEZ a la vez, $RONDAS rondas: rondas con dos dentro" "$DOS" 0
igual "rondas en que no entró nadie" "$NADIE" 0
igual "rondas en que quedó el candado puesto" "$RESTOS" 0
igual "los que no entran es porque ya corre otra" "$RAROS" 0
kill "$VIVO"; wait "$VIVO" 2>/dev/null || true; VIVO=

echo "Servidor de demostración"
prepara "${DEMO_BIEN[@]}" RESPALDO_LLAVE_PUBLICA=age1ficticia DEMO_URL=https://demo.ejemplo.org; corre DEMO=0
igual "con DEMO=1 en .env reinicia, diga lo que diga el entorno" "$CODIGO" 0
igual "queda lo sembrado" "$(cat "$LLAVES")" $'demo:marca\nusuario:coordinacion\npacientes'
igual "en orden: revisa, respalda, detiene, borra, cuentas, pacientes, humo" \
  "$(sed -n -e 's/.*importar --revisar.*/revisa/p' -e 's/^respaldar$/respalda/p' -e 's/.* stop api.*/detiene/p' -e 's/.*SIN-MARCA.*/borra/p' -e 's/.*usuario.js importar$/cuentas/p' -e 's/.*seed.js$/pacientes/p' -e 's/^humo .*/humo/p' <<<"$LLAMADAS" | tr '\n' ' ')" \
  "revisa respalda detiene borra cuentas pacientes humo "
trae "el humo entra por DEMO_URL con coordinación" "$LLAMADAS" "humo https://demo.ejemplo.org coordinacion"
no_trae "la contraseña no sale en la salida" "$SALIDA" "$CLAVE_FICTICIA"
no_trae "ni en los argumentos de lo que llama" "$LLAMADAS" "$CLAVE_FICTICIA"
[[ ! -e "$S/.candado-operacion" ]] && ok "suelta el candado" || falla "dejó el candado puesto"

echo "Si falla a la mitad"
prepara "${DEMO_BIEN[@]}"; touch "$ESTADO/borrado-falla"; corre
igual "el borrado falla: sale con 2, porque pudo borrar una parte" "$CODIGO" 2
[[ -f "$ESTADO/api" ]] && ok "vuelve a levantar la API" || falla "la API quedó detenida"
trae "dice en qué paso quedó" "$SALIDA" "se quedó en el paso «3/5 vaciar la base», con el borrado ya empezado"
prepara "${DEMO_BIEN[@]}"; touch "$ESTADO/seed-falla"; corre
igual "falla tras vaciar: sale con 2" "$CODIGO" 2
trae "avisa que quedó vacía o a medias" "$SALIDA" "se quedó en el paso «4/5 cuentas y pacientes ficticias», con el borrado ya empezado: la demostración quedó vacía o a medias"
igual "la base quedó marcada: la siguiente corrida la reconoce" "$(head -1 "$LLAVES")" demo:marca
[[ ! -e "$S/.candado-operacion" ]] && ok "suelta el candado" || falla "dejó el candado puesto"
prepara "${DEMO_BIEN[@]}"; touch "$ESTADO/no-vuelve"; corre
igual "la API no vuelve tras vaciar: sale con 2" "$CODIGO" 2
trae "avisa que no hay servicio" "$SALIDA" "SIN SERVICIO"

if command -v valkey-server >/dev/null && command -v valkey-cli >/dev/null; then
  echo "El borrado, contra un Valkey de verdad"
  PUERTO_V=$((21000 + $$ % 20000)); mkdir "$T/valkey"
  valkey-server --port "$PUERTO_V" --bind 127.0.0.1 --dir "$T/valkey" --save '' > "$T/valkey/log" 2>&1 & VALKEY_PID=$!
  vk() { valkey-cli -p "$PUERTO_V" "$@"; }
  for _ in $(seq 50); do vk PING >/dev/null 2>&1 && break; sleep 0.1; done
  llenar() { vk FLUSHALL >/dev/null; vk MSET usuario:enfermera x visita:1 x migracion:1 x epoca x >/dev/null; vk SADD pacientes p1 p2 >/dev/null; }
  llenar; prepara "${DEMO_BIEN[@]}"; corre "VALKEY_REAL=valkey-cli -p $PUERTO_V"
  igual "con datos y sin la marca: sale con 1" "$CODIGO" 1
  trae "dice por qué" "$SALIDA" "no trae la marca de demostración. No se borró nada"
  igual "no borra ni una llave" "$(vk DBSIZE)" 5
  llenar; vk SET demo:marca x >/dev/null; for i in $(seq 2500); do echo "SET estudio:$i x"; done | vk >/dev/null
  prepara "${DEMO_BIEN[@]}"; corre "VALKEY_REAL=valkey-cli -p $PUERTO_V"
  igual "con la marca: reinicia" "$CODIGO" 0
  igual "y no queda ni una llave de antes" "$(vk DBSIZE)" 0
  vk MSET migracion:1 x epoca x >/dev/null; prepara "${DEMO_BIEN[@]}"; corre "VALKEY_REAL=valkey-cli -p $PUERTO_V"
  igual "una base recién instalada, sin marca y sin datos: reinicia" "$CODIGO" 0
  kill "$VALKEY_PID"; wait "$VALKEY_PID" 2>/dev/null || true; VALKEY_PID=
else
  echo "  SIN COMPROBAR: no hay valkey-server en esta máquina. Arriba el doble de docker hace de Valkey, así que"
  echo "  la orden de borrado de verdad, y que vuelva a exigir la marca, no se probó. EXIGE_VALKEY=1 lo vuelve un error."
  [[ -z "${EXIGE_VALKEY:-}" ]] || falla "falta valkey-server y EXIGE_VALKEY está puesto"
fi
[[ -z "${SIN_DOCKER:-}" ]] || { echo "Todo bien (sin la parte de Docker)."; exit 0; }

# --- Con Docker ---------------------------------------------------------------------------------
# Una copia del repo hace de servidor: así el script lee un .env de verdad y no se toca el de esta carpeta.
mkdir "$T/copia"; git ls-files -co --exclude-standard -z | tar --null -T - -cf - | tar -xf - -C "$T/copia"
cd "$T/copia"
export COMPOSE_PROJECT_NAME="${PROYECTO:-expediente-rosa-demo-$$}"
export ORGANIZACION=ejemplo VALKEY_CONTRASENA=$(openssl rand -hex 24) CLAVE_DATOS=$(openssl rand -base64 32) VERSION=prueba-demo-$$ PUERTO_API=${PUERTO_API:-$((20000 + $$ % 20000))}
export RESPALDO_DIR="$T/respaldos" RESPALDO_CONSERVAR=2 RESPALDO_S3= RESPALDO_LLAVE_PUBLICA=
URL=http://127.0.0.1:$PUERTO_API/api
dc() { docker compose -f compose.prod.yml "$@"; }
limpiar() { dc --profile respaldo down -v --remove-orphans >/dev/null 2>&1 || true; docker rmi "expediente-rosa-api:$VERSION" >/dev/null 2>&1 || true; cd /; limpiar_juguete; }
trap limpiar EXIT
falla() { echo "  MAL  $1"; tail -30 "$T/salida" 2>/dev/null; dc logs --tail 20; exit 1; }
codigo() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@" || true; }
valkey() { dc exec -T valkey sh -c 'REDISCLI_AUTH=$VALKEY_CONTRASENA valkey-cli --user api "$@"' _ "$@" 2>&1 | tr -d '\r'; }
usuario() { dc exec -T api node dist/usuario.js "$@" 2>&1 | tr -d '\r'; }
entra() { codigo -X POST -H 'content-type: application/json' -d "{\"usuario\":\"$1\",\"contrasena\":\"$2\"}" "$URL/sesion"; }
token() { curl -s -X POST -H 'content-type: application/json' -d "{\"usuario\":\"$1\",\"contrasena\":\"$2\"}" "$URL/sesion" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p'; }
alta() { codigo -X POST -H "authorization: Bearer $1" -H 'content-type: application/json' "$URL/sync" -d "$(printf '{"dispositivo":"prueba","eventos":[{"llave":"alta-de-prueba-%s","tipo":"alta","paciente":{"id":"7f1a1c52-3c0e-4a55-9d0b-%012d","folio":"T-%s","nombre":"Zoraida","apellidoPaterno":"Prueba%s","edad":50,"comunidad":"Tuxpan","consentimiento":"2026-12-23","creadaPor":"x","creada":"2026-12-23"}}]}' "$2" "$2" "$2" "$2")"; }
# en_env <líneas…>: el .env del servidor. Sin líneas, lo quita.
en_env() { rm -f .env; [[ $# == 0 ]] || (umask 077; printf '%s\n' "$@" > .env); }
reiniciar() { scripts/demo-prod-reset.sh >"$T/salida" 2>&1; }
# Todas las llaves, y desde cuándo corren los contenedores: si el script borró, escribió o reinició algo, cambia.
estado() { valkey EVAL "local c,t='0',{} repeat local r=redis.call('SCAN',c,'COUNT',1000) c=r[1] for _,k in ipairs(r[2]) do t[#t+1]=k end until c=='0' table.sort(t) return t" 0
  docker inspect --format '{{.State.StartedAt}}' "$(dc ps -q valkey)" "$(dc ps -q api)"; }
rechaza() { local que=$1 porque=$2 antes; antes=$(estado)
  if reiniciar; then falla "corrió: $que"; fi
  grep -q "$porque" "$T/salida" || falla "$que: falló por otra razón"
  [[ "$(estado)" == "$antes" ]] && ok "$que: se niega y no toca nada" || falla "$que: cambió la base o reinició algo"; }
HUMO_ID=4855b0f0-0000-4000-8000-00000000f1c7
esperadas() { { node -e 'for (const p of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).pacientes) console.log(p.id)' "$1"; echo "$HUMO_ID"; } | sort; }

docker build -q -t expediente-rosa-age:1.4.0 despliegue/age >/dev/null
dc build -q api
dc up -d --wait --wait-timeout 120 >/dev/null 2>&1 || falla "los servicios no quedaron sanos"

# Las contraseñas viven fuera del repo y no cambian entre una corrida y otra.
(umask 077; cat > "$T/cuentas.txt" <<FIN
# login rol contraseña [Nombre completo]
enfermera enfermeria $(openssl rand -hex 8) Rocío Hernández (ficticia)
medico medico $(openssl rand -hex 8)
coordinacion coordinacion $(openssl rand -hex 8) Ana López (ficticia)
patologia patologia $(openssl rand -hex 8)
FIN
)
clave() { awk -v l="$1" '$1==l{print $3}' "$T/cuentas.txt"; }

echo "Con Docker: una base que no es de demostración"
CLAVE=$(usuario alta persona coordinacion "Persona de verdad" | sed 's/.*vez: //')
TOKEN=$(token persona "$CLAVE")
igual "guarda un alta" "$(alta "$TOKEN" 1)" 200
# El entorno dice DEMO=1 en todos estos casos: no cuenta, solo cuenta el archivo.
export DEMO=1 DEMO_CUENTAS="$T/cuentas.txt"
en_env;                                        rechaza "sin .env y con DEMO=1 heredado" "falta .env"
en_env DEMO=0 "DEMO_CUENTAS=$T/cuentas.txt";    rechaza "DEMO=0 en .env y DEMO=1 heredado" "no trae la línea DEMO=1"
en_env '#DEMO=1' "DEMO_CUENTAS=$T/cuentas.txt"; rechaza "#DEMO=1 en .env y DEMO=1 heredado" "no trae la línea DEMO=1"
en_env DEMO=1;                                 rechaza "DEMO_CUENTAS solo heredado" "DEMO_CUENTAS, en .env"
unset DEMO DEMO_CUENTAS
cp "$T/cuentas.txt" ./cuentas-de-prueba.local
en_env DEMO=1 "DEMO_CUENTAS=$PWD/cuentas-de-prueba.local"; rechaza "con las contraseñas dentro del repo" "fuera del repo"
grep -v coordinacion "$T/cuentas.txt" > "$T/sin-coordinacion.txt"
en_env DEMO=1 "DEMO_CUENTAS=$T/sin-coordinacion.txt";      rechaza "sin cuenta de coordinación" "necesita una cuenta de coordinacion"
en_env DEMO=1 "DEMO_CUENTAS=$T/cuentas.txt"
rechaza "con DEMO=1 y una cuenta que no es de la demostración" "cuentas que no están en el archivo"
# Una clínica de verdad que llamó a sus cuentas igual que las de la demostración.
usuario baja persona >/dev/null
usuario alta enfermera enfermeria "Enfermera de verdad" >/dev/null; usuario alta medico medico "Médico de verdad" >/dev/null
usuario alta coordinacion coordinacion "Coordinadora de verdad" >/dev/null; usuario alta patologia patologia "Patóloga de verdad" >/dev/null
rechaza "con las mismas cuentas que la demostración, pero de verdad" "no trae la marca"
valkey SET demo:marca x >/dev/null
rechaza "y aunque trajera la marca: las contraseñas no son las del archivo" "no tiene el rol o la contraseña"
igual "la paciente de antes sigue ahí" "$(valkey SISMEMBER pacientes 7f1a1c52-3c0e-4a55-9d0b-000000000001)" 1

echo "Servidor de demostración recién instalado"
dc down -v >/dev/null 2>&1; dc up -d --wait --wait-timeout 120 >/dev/null 2>&1 || falla "los servicios no quedaron sanos"
reiniciar || falla "no reinició la demostración"
igual "deja la marca de demostración" "$(valkey EXISTS demo:marca)" 1
igual "quedan las pacientes del seed y la del humo, ni una más" "$(valkey SMEMBERS pacientes | sort)" "$(esperadas seed/pacientes.json)"
igual "la sesión de antes ya no vale" "$(codigo -H "authorization: Bearer $TOKEN" "$URL/sesion")" 401
for c in enfermera medico coordinacion patologia; do igual "$c entra con su contraseña" "$(entra "$c" "$(clave "$c")")" 200; done
igual "sin respaldo configurado, no respalda" "$(ls "$RESPALDO_DIR" 2>/dev/null | wc -l | tr -d ' ')" 0
[[ "$(cat "$T/salida")" != *"$(clave coordinacion)"* ]] && ok "la salida no trae contraseñas" || falla "la salida trae una contraseña"

echo "Otra vez, como en cron, con respaldo y con el entorno diciendo otra cosa"
export DEMO=0
export RESPALDO_LLAVE_PUBLICA=$(docker run --rm --entrypoint /age-keygen expediente-rosa-age:1.4.0 2>/dev/null | sed -n 's/^# public key: //p')
igual "alguien deja una paciente de más" "$(alta "$(token enfermera "$(clave enfermera)")" 2)" 200
EPOCA=$(valkey GET epoca)
reiniciar || falla "no reinició por segunda vez"
igual "vuelve a quedar igual" "$(valkey SMEMBERS pacientes | sort)" "$(esperadas seed/pacientes.json)"
for c in enfermera medico coordinacion patologia; do igual "$c entra con la misma contraseña" "$(entra "$c" "$(clave "$c")")" 200; done
igual "antes de borrar hizo un respaldo cifrado" "$(ls "$RESPALDO_DIR" | grep -c '\.rdb\.age$')" 1
[[ "$(valkey GET epoca)" != "$EPOCA" ]] && ok "la época es otra: los teléfonos ven que la base cambió" || falla "la época no cambió"

echo "Con otro seed"
export RESPALDO_LLAVE_PUBLICA=
en_env DEMO=1 "DEMO_CUENTAS=$T/cuentas.txt" DEMO_SEED=seed/demo-minimo.json
reiniciar || falla "no reinició con DEMO_SEED"
igual "carga el archivo de DEMO_SEED" "$(valkey SMEMBERS pacientes | sort)" "$(esperadas seed/demo-minimo.json)"
echo "Todo bien."
