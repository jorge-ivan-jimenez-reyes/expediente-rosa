#!/usr/bin/env bash
# Prueba scripts/vigilar.sh contra una copia aparte: callado cuando todo está bien, una línea
# por cada cosa que se rompe, y nunca «bien» cuando algo no se pudo revisar.
# No toca un despliegue existente: usa su propio proyecto, puerto y secretos.
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d)
export COMPOSE_PROJECT_NAME="expediente-rosa-vigilar-$$" COMPOSE_ENV_FILES=/dev/null
export ORGANIZACION=ejemplo VALKEY_CONTRASENA=$(openssl rand -hex 24) CLAVE_DATOS=$(openssl rand -base64 32) VERSION=prueba-vigilar-$$ PUERTO_API=${PUERTO_API:-$((20000 + $$ % 20000))}
export VIGILAR_ESTADO="$T/estado" DIR_DATOS="$T" RESPALDO_DIR="$T/respaldos" RESPALDO_LLAVE_PUBLICA= VIGILAR_AVISO_CMD= VIGILAR_MEMORIA_PCT= VIGILAR_REPETIR_HORAS= VIGILAR_LIMITE_SEGUNDOS=
dc() { docker compose -f compose.prod.yml "$@"; }
limpiar() { suelto; dc down -v --remove-orphans >/dev/null 2>&1 || true; docker rmi "expediente-rosa-api:$VERSION" >/dev/null 2>&1 || true; rm -rf "$T"; }
# El proceso suelto del caso «huerfano» se apaga por su número, que deja anotado.
suelto() { [[ ! -s "$T/huerfano.pid" ]] || kill -9 "$(cat "$T/huerfano.pid")" 2>/dev/null || true; rm -f "$T/huerfano.pid"; }
trap limpiar EXIT
ok() { echo "  ok   $1"; }
falla() { echo "  MAL  $1"; echo "--- vigilar.sh terminó en ${CODIGO:-?} y dijo:"; echo "${SALIDA:-}"; dc logs --tail 20; exit 1; }
valkey() { dc exec -T valkey sh -c 'REDISCLI_AUTH=$VALKEY_CONTRASENA valkey-cli --user api "$@"' _ "$@" 2>&1 | tr -d '\r'; }
hace() { perl -MPOSIX -e 'print strftime("%Y%m%d%H%M", localtime(time - $ARGV[0] * 60))' "$1"; } # minutos, para touch -t

# Programas de mentira, solo para vigilar.sh. Sin FALSO se portan como los de verdad, menos df:
# el disco real de quien corre la prueba no debe decidir el resultado.
mkdir "$T/bin" "$T/respaldos"
cat > "$T/bin/df" <<FIN
#!/bin/sh
case "\$FALSO" in df-dormido) exec sleep 60 ;; df-vacio) exit 0 ;; df-error) exit 1 ;; df-raro) echo "Filesystem Capacity"; echo "/dev/prueba -" ; exit 0 ;; esac
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/prueba 100 0 0 \${DF_OCUPADO:-40}% /"
FIN
cat > "$T/bin/curl" <<FIN
#!/bin/sh
case "\$FALSO" in curl-dormido) exec sleep 60 ;; curl-vacio) exit 0 ;; curl-error) exit 7 ;; curl-sin-valkey) echo '{"ok":true,"valkey":false}'; exit 0 ;; esac
exec "$(command -v curl)" "\$@"
FIN
cat > "$T/bin/docker" <<FIN
#!/bin/sh
case "\$FALSO:\$*" in
  config-vacio:*"config --environment") exit 0 ;;
  config-error:*"config --environment") exit 1 ;;
  info-vacio:*" INFO") exit 0 ;;
  info-error:*" INFO") echo "Error response from daemon"; exit 1 ;;
  sin-tope:*" INFO") "$(command -v docker)" "\$@" | sed 's/^maxmemory:.*/maxmemory:0/' ;;
  memoria-llena:*" INFO") "$(command -v docker)" "\$@" | sed 's/^used_memory:.*/used_memory:500000000/' ;;
  memoria-alta:*" INFO") "$(command -v docker)" "\$@" | sed 's/^used_memory:.*/used_memory:420000000/' ;;
  docker-dormido:*" exec "*) exec sleep 60 ;;
  huerfano:*" INFO") perl -MPOSIX -e 'POSIX::setsid(); \$SIG{TERM} = "IGNORE"; sleep 40' & echo \$! > "$T/huerfano.pid"; sleep 60 ;;
  config-dormido:*"config --environment") exec sleep 60 ;;
  slowlog-vacio:*SLOWLOG*) exit 0 ;;
  slowlog-error:*SLOWLOG*) echo "error: the reply was empty"; echo "empty" >&2; exit 1 ;;
  slowlog-raro:*SLOWLOG*) echo "the list is empty"; exit 0 ;;
  slowlog-cortado:*SLOWLOG*) printf '1) 1) (integer) 99999\n   2) (integer) 1798570000\n'; exit 0 ;;
  *) exec "$(command -v docker)" "\$@" ;;
esac
FIN
# Con FALSO_HORA, la hora que ve vigilar.sh es esa.
cat > "$T/bin/date" <<FIN
#!/bin/sh
[ -n "\$FALSO_HORA" ] && [ "\$1" = +%s ] && { echo "\$FALSO_HORA"; exit 0; }
exec "$(command -v date)" "\$@"
FIN
printf '#!/bin/sh\nprintf "%%s\\n" "$2" > "$1"\n' > "$T/bin/avisar"
AVISAR="VIGILAR_AVISO_CMD=$T/bin/avisar $T/aviso"
llego() { [[ "$(cat "$T/aviso" 2>/dev/null)" == *"$1"* ]]; }
chmod +x "$T/bin"/*

# vigilar [VARIABLE=valor...]: deja lo que dijo en SALIDA y cómo terminó en CODIGO.
vigilar() { CODIGO=0; SALIDA=$(env PATH="$T/bin:$PATH" "$@" scripts/vigilar.sh 2>&1) || CODIGO=$?; }
# Cada caso empieza sin avisos pendientes, salvo en «No repetir», que prueba justo eso.
olvidar() { rm -f "$T/estado/avisados"; }
callado() { local que=$1; shift; olvidar; vigilar "$@"; [[ $CODIGO == 0 && -z "$SALIDA" ]] && ok "$que" || falla "$que: debía callar y terminar en 0"; }
# avisa QUÉ LÍNEAS PATRÓN [VARIABLE=valor...]
dice() { local que=$1 lineas=$2 patron=$3
  [[ $CODIGO != 0 ]] || falla "$que: terminó en 0"
  [[ "$(wc -l <<<"$SALIDA" | tr -d ' ')" == "$lineas" ]] || falla "$que: esperaba $lineas líneas"
  grep -Eq "$patron" <<<"$SALIDA" && ok "$que" || falla "$que: no dice «${patron}»"; }
avisa() { local que=$1 lineas=$2 patron=$3; shift 3; olvidar; vigilar "$@"; dice "$que" "$lineas" "$patron"; }
# Un comando que tarda: cuenta en Lua. El nombre ficticio va de argumento para ver que no se filtra.
lento() { valkey EVAL "local i=0 while i<tonumber(ARGV[1]) do i=i+1 end return i" 0 "$1" Zoraida >/dev/null; }
marca() { cat "$T/estado/slowlog"; }

dc build -q api
dc up -d --wait --wait-timeout 120 >/dev/null 2>&1 || falla "los servicios no quedaron sanos"

echo "Todo bien"
vigilar # la primera corrida solo toma la marca: el arranque pudo dejar algún comando lento
callado "no dice nada y termina en 0"
[[ ! -e "$T/estado/candado" ]] && ok "suelta el candado al terminar" || falla "dejó el candado puesto"

echo "Comandos lentos"
lento 1000
callado "uno rápido no cuenta"
lento 30000000; lento 30000000
avisa "dos de más de 50 ms son una sola línea" 1 "más de 50 ms desde la última revisión: 2; el más lento, EVAL, [0-9]+ ms"
[[ "$SALIDA" != *Zoraida* && "$SALIDA" != *30000000* ]] && ok "el aviso no lleva los argumentos del comando" || falla "el aviso filtra argumentos"
callado "lo ya avisado no se repite, y no deja nada por resolver"
lento 30000000
olvidar; vigilar VIGILAR_AVISO_CMD=false
dice "si el aviso de un comando lento falla, lo dice" 2 "el aviso no salió"
avisa "y no lo da por avisado: sale en la corrida siguiente" 1 "más de 50 ms desde la última revisión: 1;"
callado "una vez que salió, ya no"

echo "Memoria, disco y respaldo"
avisa "memoria por encima del tope" 1 "Valkey usa 78 % de su memoria" FALSO=memoria-alta
callado "con un tope más alto, la misma memoria no avisa" FALSO=memoria-alta VIGILAR_MEMORIA_PCT=80
avisa "Valkey sin tope de memoria" 1 "no tiene tope de memoria" FALSO=sin-tope
avisa "menos de 15 % de disco libre" 1 "queda 14 % libre" DF_OCUPADO=86
callado "con 15 % libre todavía no" DF_OCUPADO=85
RESPALDO=$T/respaldos/expediente-rosa-20261201T030000Z.rdb.age
callado "sin llave pública no hay respaldos que revisar" 
avisa "una carpeta de respaldos vacía" 1 "no hay ningún respaldo" RESPALDO_LLAVE_PUBLICA=age1prueba
if [[ ! -e respaldos ]]; then
  avisa "sin RESPALDO_DIR revisa respaldos/, como respaldar.sh" 1 "no hay ningún respaldo en respaldos$" RESPALDO_LLAVE_PUBLICA=age1prueba RESPALDO_DIR=
else echo "  --   sin RESPALDO_DIR revisa respaldos/: omitido, esta copia ya tiene esa carpeta"; fi
: > "$RESPALDO"
avisa "un respaldo de 0 bytes no cuenta" 1 "no hay ningún respaldo" RESPALDO_LLAVE_PUBLICA=age1prueba
echo cifrado > "$RESPALDO"
callado "un respaldo recién hecho" RESPALDO_LLAVE_PUBLICA=age1prueba
touch -t "$(hace $((25 * 60)))" "$RESPALDO"
callado "uno de hace 25 horas" RESPALDO_LLAVE_PUBLICA=age1prueba
touch -t "$(hace $((27 * 60)))" "$RESPALDO"
avisa "uno de hace 27 horas" 1 "más de 26 horas: expediente-rosa-20261201T030000Z.rdb.age" RESPALDO_LLAVE_PUBLICA=age1prueba

echo "Ajustes que no sirven"
for malo in 80% 750 0 abc; do
  avisa "VIGILAR_MEMORIA_PCT=$malo" 1 "VIGILAR_MEMORIA_PCT tiene que ser un número de 1 a 100" VIGILAR_MEMORIA_PCT=$malo
done
avisa "con el tope inválido se revisa con 75" 2 "Valkey usa 78 %" FALSO=memoria-alta VIGILAR_MEMORIA_PCT=750
avisa "VIGILAR_REPETIR_HORAS=0" 1 "VIGILAR_REPETIR_HORAS tiene que ser" VIGILAR_REPETIR_HORAS=0
avisa "VIGILAR_REPETIR_HORAS=2h" 1 "VIGILAR_REPETIR_HORAS tiene que ser" VIGILAR_REPETIR_HORAS=2h

echo "Lo que no se pudo revisar es un problema"
for f in curl-vacio curl-error curl-sin-valkey; do avisa "$f" 1 "la API no responde ok" FALSO=$f; done
for f in df-vacio df-error df-raro; do avisa "$f" 1 "no se pudo leer el disco" FALSO=$f; done
for f in info-vacio info-error; do avisa "$f" 1 "Valkey no responde" FALSO=$f; done
MARCA=$(marca)
for f in slowlog-vacio slowlog-error slowlog-raro slowlog-cortado; do
  avisa "$f" 1 "no se pudo leer el SLOWLOG" FALSO=$f
  [[ "$(marca)" == "$MARCA" ]] || falla "$f: movió la marca de lo ya avisado"
done
ok "ninguna lectura fallida mueve la marca de los comandos lentos"
for f in config-vacio config-error; do
  olvidar; vigilar FALSO=$f
  [[ $CODIGO != 0 && "$SALIDA" == *"no se pudo leer la configuración"* ]] && ok "$f" || falla "$f"
done

echo "Nada espera sin límite"
INICIO=$SECONDS
avisa "docker colgado" 2 "sin respuesta en 2 s: docker$" FALSO=docker-dormido VIGILAR_LIMITE_SEGUNDOS=2
grep -q "Valkey no responde" <<<"$SALIDA" || falla "docker colgado: no dice que Valkey no responde"
avisa "curl colgado" 2 "sin respuesta en 2 s: curl$" FALSO=curl-dormido VIGILAR_LIMITE_SEGUNDOS=2
avisa "df colgado" 2 "sin respuesta en 2 s: df$" FALSO=df-dormido VIGILAR_LIMITE_SEGUNDOS=2
((SECONDS - INICIO < 45)) && ok "las tres corridas colgadas terminaron en $((SECONDS - INICIO)) s" || falla "tardaron $((SECONDS - INICIO)) s"
INICIO=$SECONDS
avisa "un proceso suelto que retiene la salida" 2 "sin respuesta en 2 s: docker$" FALSO=huerfano VIGILAR_LIMITE_SEGUNDOS=2
((SECONDS - INICIO < 20)) && ok "no alarga la espera: $((SECONDS - INICIO)) s" || falla "esperó al proceso suelto: $((SECONDS - INICIO)) s"
suelto
INICIO=$SECONDS; olvidar; rm -f "$T/aviso"; vigilar FALSO=config-dormido "$AVISAR"
[[ $CODIGO != 0 && "$SALIDA" == *"docker no contestó en 20 s"* ]] && ((SECONDS - INICIO < 40)) && ok "docker colgado desde la configuración: lo dice a los 20 s" || falla "configuración colgada, $((SECONDS - INICIO)) s"
llego "docker no contestó en 20 s" && ok "y lo manda por VIGILAR_AVISO_CMD" || falla "configuración colgada: no avisó por VIGILAR_AVISO_CMD"
printf '#!/bin/sh\nexec sleep 300\n' > "$T/bin/mudo"; chmod +x "$T/bin/mudo"
INICIO=$SECONDS
avisa "un VIGILAR_AVISO_CMD colgado se corta" 2 "el aviso no salió" DF_OCUPADO=90 VIGILAR_AVISO_CMD="$T/bin/mudo"
((SECONDS - INICIO < 90)) || falla "el aviso colgado tardó $((SECONDS - INICIO)) s"
avisa "VIGILAR_LIMITE_SEGUNDOS=0" 1 "VIGILAR_LIMITE_SEGUNDOS tiene que ser" VIGILAR_LIMITE_SEGUNDOS=0
avisa "VIGILAR_LIMITE_SEGUNDOS=300: una corrida se encimaría con la siguiente" 1 "VIGILAR_LIMITE_SEGUNDOS tiene que ser un número de 1 a 60" VIGILAR_LIMITE_SEGUNDOS=300
mkdir "$T/sin"; for c in bash dirname basename; do ln -s "$(command -v $c)" "$T/sin/$c"; done
CODIGO=0; SALIDA=$(env PATH="$T/sin" scripts/vigilar.sh 2>&1) || CODIGO=$?
[[ $CODIGO != 0 && "$SALIDA" == *"falta el comando timeout"* ]] && ok "sin timeout no revisa nada y lo dice" || falla "sin timeout"
[[ ! -e "$T/estado/vencidos" && ! -e "$T/estado/candado" ]] && ok "no deja el candado ni la lista de vencidos" || falla "dejó: $(ls "$T/estado")"

echo "Una corrida a la vez"
mkdir "$T/estado/candado"
olvidar; vigilar
[[ $CODIGO != 0 && "$SALIDA" == *"otra corrida"* ]] && ok "con el candado puesto no corre y lo dice" || falla "corrió con el candado puesto"
[[ -d "$T/estado/candado" ]] && ok "no quita el candado ajeno" || falla "quitó el candado de la otra corrida"
touch -t "$(hace 11)" "$T/estado/candado"; mkdir "$T/estado/candado.retiro"
olvidar; vigilar
[[ $CODIGO != 0 && "$SALIDA" == *"otra corrida"* && -d "$T/estado/candado" ]] && ok "si otra corrida ya lo está retirando, no se mete" || falla "retiró el candado sin tener el de retiro"
rmdir "$T/estado/candado.retiro"
callado "un candado de hace 11 minutos es de una corrida muerta"
[[ -z "$(ls "$T/estado" | grep -v -x -e slowlog -e avisados || true)" ]] && ok "no deja archivos a medias" || falla "dejó: $(ls "$T/estado")"

echo "Lo que empeora se avisa sin esperar"
olvidar
vigilar DF_OCUPADO=90; dice "10 % libre" 1 "queda 10 % libre"
vigilar DF_OCUPADO=92; [[ $CODIGO != 0 && -z "$SALIDA" ]] && ok "8 % libre: mismo nivel, calla" || falla "repitió sin cambiar de nivel"
vigilar DF_OCUPADO=99; dice "1 % libre: avisa de inmediato" 1 "queda 1 % libre"
vigilar DF_OCUPADO=99; [[ $CODIGO != 0 && -z "$SALIDA" ]] && ok "y luego calla" || falla "repitió el nivel alto"
vigilar FALSO=df-vacio; dice "si después ni se puede leer, también" 1 "no se pudo leer el disco"
vigilar DF_OCUPADO=90; [[ $CODIGO != 0 && -z "$SALIDA" ]] && ok "al mejorar sin arreglarse, calla" || falla "avisó al mejorar"
vigilar DF_OCUPADO=99; dice "si vuelve a empeorar, avisa" 1 "queda 1 % libre"
olvidar
vigilar FALSO=df-error; dice "un disco que no se pudo leer" 1 "no se pudo leer el disco"
vigilar DF_OCUPADO=99; dice "no calla que después le queda 1 % libre" 1 "queda 1 % libre"
vigilar FALSO=df-error; dice "si vuelve a no poder leerse, lo dice sin dar el disco por arreglado" 1 "no se pudo leer el disco"
vigilar
[[ $CODIGO == 0 && "$(grep -c '^resuelto: ' <<<"$SALIDA")" == 2 ]] && ok "al arreglarse, cierra los dos" || falla "no cerró el disco ilegible y el lleno"
olvidar
vigilar FALSO=memoria-alta; dice "memoria en 78 %" 1 "Valkey usa 78 %"
vigilar FALSO=memoria-llena; dice "memoria en 93 %: avisa de inmediato" 1 "Valkey usa 93 %"

echo "No repetir"
olvidar
vigilar DF_OCUPADO=90 RESPALDO_LLAVE_PUBLICA=age1prueba "$AVISAR"
dice "la primera vez, una línea por problema" 2 "queda 10 % libre"
[[ "$(cat "$T/aviso")" == "$SALIDA" ]] && ok "VIGILAR_AVISO_CMD recibe el mismo texto" || falla "el aviso no llegó igual: $(cat "$T/aviso" 2>&1)"
rm "$T/aviso"
vigilar DF_OCUPADO=91 RESPALDO_LLAVE_PUBLICA=age1prueba "$AVISAR"
[[ $CODIGO != 0 && -z "$SALIDA" && ! -e "$T/aviso" ]] && ok "a los 15 minutos calla, pero no termina en 0" || falla "repitió el aviso o terminó en 0"
vigilar DF_OCUPADO=91 RESPALDO_LLAVE_PUBLICA=age1prueba FALSO=sin-tope "$AVISAR"
dice "un problema nuevo se avisa solo" 1 "no tiene tope de memoria"
atrasar() { awk -v s="$1" '{ $2 -= s; print }' "$T/estado/avisados" > "$T/a" && mv "$T/a" "$T/estado/avisados"; }
atrasar $((23 * 3600))
vigilar DF_OCUPADO=91 RESPALDO_LLAVE_PUBLICA=age1prueba FALSO=sin-tope
[[ $CODIGO != 0 && -z "$SALIDA" ]] && ok "a las 23 horas sigue callado" || falla "repitió antes de 24 horas"
vigilar DF_OCUPADO=91 RESPALDO_LLAVE_PUBLICA=age1prueba FALSO=sin-tope VIGILAR_REPETIR_HORAS=22
dice "con VIGILAR_REPETIR_HORAS=22 ya repite" 3 "queda 9 % libre"
atrasar $((25 * 3600))
vigilar DF_OCUPADO=91 RESPALDO_LLAVE_PUBLICA=age1prueba FALSO=sin-tope
dice "pasadas 24 horas repite los tres" 3 "queda 9 % libre"
rm -f "$T/aviso"
vigilar DF_OCUPADO=91 "$AVISAR"
[[ "$(grep -c '^resuelto: ' <<<"$SALIDA")" == 2 ]] || falla "no avisó de los dos resueltos"
[[ $CODIGO != 0 && "$(wc -l <<<"$SALIDA" | tr -d ' ')" == 2 && "$(cat "$T/aviso")" == "$SALIDA" ]] && ok "lo que se arregla se avisa una vez, y sigue en error por el disco" || falla "resueltos mal avisados"
vigilar
[[ $CODIGO == 0 && "$SALIDA" == "resuelto: al disco de $T le queda 9 % libre; avisa bajo 15 %" ]] && ok "al arreglarse lo último, lo dice y termina en 0" || falla "no cerró bien"
vigilar
[[ $CODIGO == 0 && -z "$SALIDA" ]] && ok "y después calla" || falla "repitió el resuelto"
vigilar DF_OCUPADO=95 VIGILAR_AVISO_CMD=false
dice "si el aviso falla, lo dice" 2 "el aviso no salió"
vigilar DF_OCUPADO=95
dice "y lo intenta de nuevo en la corrida siguiente" 1 "queda 5 % libre"

echo "Si no puede ni empezar, también avisa, sin callar y sin inundar"
olvidar; vigilar; rm -f "$T/aviso"; mkdir "$T/estado/candado"
vigilar DF_OCUPADO=99 "$AVISAR"
[[ $CODIGO != 0 && "$SALIDA" == *"otra corrida"* ]] && llego "otra corrida" && ok "con el candado puesto avisa por VIGILAR_AVISO_CMD" || falla "candado puesto: no avisó por VIGILAR_AVISO_CMD"
rm -f "$T/aviso"; vigilar DF_OCUPADO=99 "$AVISAR"
[[ $CODIGO != 0 && "$SALIDA" == *"otra corrida"* && ! -e "$T/aviso" ]] && ok "a los 15 minutos lo dice y termina en error, pero no repite el aviso" || falla "candado puesto: repitió el aviso o calló"
echo $(($(date +%s) - 25 * 3600)) > "$T/estado/falla-candado"
vigilar "$AVISAR"; llego "otra corrida" && ok "pasadas 24 horas lo repite" || falla "candado puesto: no repitió a las 25 horas"
rm -f "$T/aviso" "$T/estado/falla-candado"; vigilar VIGILAR_AVISO_CMD=false
[[ $CODIGO != 0 && "$SALIDA" == *"el aviso no salió"* ]] || falla "candado puesto: no dijo que el aviso falló"
vigilar "$AVISAR"; llego "otra corrida" && ok "si ese aviso falla, lo intenta de nuevo en la corrida siguiente" || falla "candado puesto: dio por avisado un aviso que falló"
rmdir "$T/estado/candado"; rm -f "$T/aviso"
callado "al soltarse el candado, calla"
[[ -z "$(ls "$T/estado" | grep -v -x -e slowlog -e avisados || true)" ]] && ok "y no deja marcas de la falla" || falla "dejó: $(ls "$T/estado")"
mkdir "$T/estado/candado"; vigilar "$AVISAR"; rmdir "$T/estado/candado"
llego "otra corrida" && ok "una falla nueva se avisa de inmediato" || falla "candado puesto de nuevo: no avisó"
# Sin dónde anotar que ya avisó (disco lleno): una vez por hora, en la corrida del primer cuarto.
: > "$T/archivo"; rm -f "$T/aviso"; SALIERON=
for cuarto in 0 1 2 3 4 5; do
  vigilar DF_OCUPADO=99 VIGILAR_ESTADO="$T/archivo/estado" FALSO_HORA=$((1800000000 + cuarto * 900)) "$AVISAR"
  [[ $CODIGO != 0 && "$SALIDA" == *"no se pudo crear"* ]] || falla "estado que no se puede crear, cuarto $cuarto: no lo dijo"
  ! llego "no se pudo crear" || SALIERON+="$cuarto "; rm -f "$T/aviso"
done
[[ "$SALIERON" == "0 4 " ]] && ok "sin poder escribir el estado avisa una vez por hora, no cada 15 minutos" || falla "estado que no se puede crear: avisó en los cuartos «$SALIERON», esperaba «0 4 »"
if [[ $(id -u) != 0 ]]; then
  chmod 555 "$T/estado"; SALIERON=
  for cuarto in 1 2 4; do
    vigilar DF_OCUPADO=99 FALSO_HORA=$((1800000000 + cuarto * 900)) "$AVISAR"
    [[ $CODIGO != 0 && "$SALIDA" == *"no se puede escribir"* ]] || { chmod 755 "$T/estado"; falla "estado sin escritura, cuarto $cuarto: no lo dijo"; }
    ! llego "no se puede escribir" || SALIERON+="$cuarto "; rm -f "$T/aviso"
  done
  chmod 755 "$T/estado"
  [[ "$SALIERON" == "4 " ]] && ok "con el disco al 99 % y el estado sin escritura, lo mismo" || falla "estado sin escritura: avisó en los cuartos «$SALIERON», esperaba «4 »"
else echo "  --   estado sin escritura por permisos: omitido, root escribe igual"; fi
callado "con el estado de vuelta, calla"

echo "Servicios caídos"
dc stop api >/dev/null 2>&1
avisa "sin la API" 1 "la API no responde ok"
dc stop valkey >/dev/null 2>&1
avisa "sin la API ni Valkey" 2 "Valkey no responde"
dc up -d --wait --wait-timeout 120 >/dev/null 2>&1 || falla "los servicios no volvieron"
vigilar
callado "de vuelta, calla"
lento 30000000
avisa "tras reiniciar Valkey la cuenta de lentos empieza de nuevo" 1 "más de 50 ms desde la última revisión: 1;"

echo "Todo bien."
