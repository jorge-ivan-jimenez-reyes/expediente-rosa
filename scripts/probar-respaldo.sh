#!/usr/bin/env bash
# Ida y vuelta del respaldo: siembra, respalda, destruye el volumen, restaura en un Valkey vacío
# y compara la huella de todo el contenido. También comprueba que un mal respaldo no toca nada y que
# restaurar no revive sesiones, bajas ni contraseñas viejas.
# No toca un despliegue existente: usa su propio proyecto, volúmenes, puerto y secretos.
#   LLAVES=200000 scripts/probar-respaldo.sh   # para medir con más datos
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d)
export COMPOSE_PROJECT_NAME="expediente-rosa-respaldo-$$" COMPOSE_ENV_FILES=/dev/null
export ORGANIZACION=ejemplo VALKEY_CONTRASENA=$(openssl rand -hex 24) CLAVE_DATOS=$(openssl rand -base64 32) VERSION=prueba-respaldo-$$ PUERTO_API=${PUERTO_API:-$((20000 + $$ % 20000))}
export RESPALDO_DIR="$T/respaldos" RESPALDO_CONSERVAR=2 RESPALDO_S3=
LLAVES=${LLAVES:-5000}
URL=http://127.0.0.1:$PUERTO_API/api
dc() { docker compose -f compose.prod.yml "$@"; }
ESCRITOR=
limpiar() { [[ -z "$ESCRITOR" ]] || kill "$ESCRITOR" 2>/dev/null || true; dc --profile respaldo down -v --remove-orphans >/dev/null 2>&1 || true; docker rmi "expediente-rosa-api:$VERSION" >/dev/null 2>&1 || true; rm -rf "$T"; }
trap limpiar EXIT
ok() { echo "  ok   $1"; }
falla() { echo "  MAL  $1"; tail -20 "$T/salida" 2>/dev/null; dc logs --tail 20; exit 1; }
igual() { [[ "$2" == "$3" ]] && ok "$1" || falla "$1: esperaba «$3», llegó «$2»"; }
codigo() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@" || true; }
valkey() { dc exec -T valkey sh -c 'REDISCLI_AUTH=$VALKEY_CONTRASENA valkey-cli --user api "$@"' _ "$@" 2>&1 | tr -d '\r'; }
ahora() { perl -MTime::HiRes=time -e 'printf "%.1f", time'; }
desde() { perl -MTime::HiRes=time -e 'printf "%.1f", time - $ARGV[0]' "$1"; }

# Huella de TODO: cada llave con su tipo, su contenido en bytes y la fecha exacta en que vence.
# No usa DUMP: el mismo contenido puede serializarse distinto antes y después de cargarlo.
# `huella expedientes` deja fuera lo que restaurar cambia a propósito: sesiones, dispositivos, la época
# y, de cada cuenta, si está suspendida y su generación. También las cuatro llaves de las sumas del resumen:
# no son datos, la API las rehace desde los expedientes en cada arranque, y restaurar la arranca. Que
# quedaron bien se comprueba aparte, más abajo, contra el cálculo que recorre a todas.
# También deja fuera, por su nombre exacto, `migracion:bitacora-paciente-v1`: es el cursor del índice de la
# bitácora, no un dato. Dice hasta qué renglón llegó el índice en el último arranque de la API y cada
# arranque lo adelanta al último renglón, así que al restaurar y arrancar cambia aunque la base sea la
# misma. El índice mismo (`bitacora:paciente:*`) y la bitácora (`eventos`) sí entran en la huella.
huella() { dc exec -T -e SOLO="${1:-}" api node --input-type=module - <<'JS'
import { createHash } from 'node:crypto';
import Valkey from 'iovalkey';
const v = new Valkey(process.env.VALKEY_URL);
const hex = (x) => Array.isArray(x) ? x.map(hex) : Buffer.isBuffer(x) ? x.toString('hex') : x;
const pares = (a) => a.flatMap((_, i) => (i % 2 ? [] : [[a[i], a[i + 1]]])).sort((x, y) => (x[0] < y[0] ? -1 : 1));
const leer = {
  string: async (k) => hex(await v.getBuffer(k)),
  hash: async (k) => pares(hex(await v.callBuffer('HGETALL', k))),
  set: async (k) => hex(await v.smembersBuffer(k)).sort(),
  zset: async (k) => hex(await v.zrangeBuffer(k, 0, -1, 'WITHSCORES')),
  list: async (k) => hex(await v.lrangeBuffer(k, 0, -1)),
  stream: async (k) => [hex(await v.xrangeBuffer(k, '-', '+')), hex(await v.callBuffer('XINFO', 'STREAM', k)).slice(6), hex(await v.callBuffer('XINFO', 'GROUPS', k))],
};
const llaves = [];
let cursor = '0';
do { const [c, l] = await v.scanBuffer(cursor, 'COUNT', 1000); cursor = String(c); llaves.push(...l); } while (cursor !== '0');
const expedientes = process.env.SOLO === 'expedientes';
const unicas = [...new Set(llaves.filter((k) => !expedientes || !/^(sesion:|dispositivo:|epoca$|resumen:(aporte|lugares|sucias|reloj)$|migracion:bitacora-paciente-v1$)/.test(k.toString())).map((k) => k.toString('hex')))].sort();
const deRestaurar = ['suspendida', 'generacion'].map((x) => Buffer.from(x).toString('hex'));
const h = createHash('sha256');
for (let i = 0; i < unicas.length; i += 500) {
  const lote = await Promise.all(unicas.slice(i, i + 500).map(async (n) => {
    const k = Buffer.from(n, 'hex'); const tipo = await v.type(k);
    if (!leer[tipo]) throw new Error(`tipo sin cubrir: ${tipo}`);
    let valor = await leer[tipo](k);
    if (expedientes && k.toString().startsWith('usuario:')) valor = valor.filter(([campo]) => !deRestaurar.includes(campo));
    return JSON.stringify([n, tipo, valor, await v.call('PEXPIRETIME', k)]);
  }));
  for (const l of lote) h.update(l + '\n');
}
console.log(unicas.length, h.digest('hex'));
await v.quit();
JS
}

docker build -q -t expediente-rosa-age:1.4.0 despliegue/age >/dev/null
dc build -q api
llave() { docker run --rm --entrypoint /age-keygen expediente-rosa-age:1.4.0 2>/dev/null > "$1"; }
(umask 077; llave "$T/llave"; llave "$T/otra-llave")
publica() { sed -n 's/^# public key: //p' "$1"; }
export RESPALDO_LLAVE_PUBLICA=$(publica "$T/llave")
cifrar() { docker run --rm -i expediente-rosa-age:1.4.0 -r "$RESPALDO_LLAVE_PUBLICA"; }
sumar() { (cd "$(dirname "$1")" && printf '%s  %s\n' "$(openssl dgst -sha256 -r < "$(basename "$1")" | cut -d' ' -f1)" "$(basename "$1")" > "$(basename "$1").sha256"); }
respaldar() { scripts/respaldar.sh >"$T/salida" 2>&1; }
restaurar() { scripts/restaurar.sh --llave "$T/llave" "$@" >"$T/salida" 2>&1; }
con_otra_clave() { CLAVE_DATOS=$(openssl rand -base64 32) restaurar --reemplazar "$1"; }
ultimo() { ls "$RESPALDO_DIR"/*.rdb.age | tail -1; }

echo "Sembrar"
dc up -d --wait --wait-timeout 120 >/dev/null 2>&1 || falla "los servicios no quedaron sanos"
if respaldar || ! grep -q "está vacía" "$T/salida"; then falla "respaldó una base vacía"; else ok "una base vacía no se respalda"; fi
usuario() { dc exec -T api node dist/usuario.js "$@" 2>&1 | tr -d '\r'; }
# Imprime la contraseña. Una cuenta nueva no ve pacientes hasta que se le asignan comunidades: aquí, todas.
cuenta() { usuario alta "$1" "$2" "Cuenta $1" | sed 's/.*vez: //'; [[ "$2" == coordinacion ]] || usuario comunidades "$1" --todas >/dev/null; }
entra() { codigo -X POST -H 'content-type: application/json' -d "{\"usuario\":\"$1\",\"contrasena\":\"$2\"}" "$URL/sesion"; }
token() { curl -s -X POST -H 'content-type: application/json' -d "{\"usuario\":\"$1\",\"contrasena\":\"$2\"}" "$URL/sesion" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p'; }
sirve() { codigo -H "authorization: Bearer $1" "$URL/sesion"; }
CLAVE=$(cuenta prueba enfermeria)
TOKEN=$(token prueba "$CLAVE")
CON=(-H "authorization: Bearer $TOKEN" -H 'content-type: application/json')
uuid() { printf '7f1a1c52-3c0e-4a55-9d0b-%012d' "$1"; }
alta() { codigo -X POST "${CON[@]}" "$URL/sync" -d "$(printf '{"dispositivo":"prueba","eventos":[{"llave":"alta-de-prueba-%s","tipo":"alta","paciente":{"id":"%s","folio":"T-%s","nombre":"Zoraida","apellidoPaterno":"Prueba%s","edad":50,"comunidad":"Tuxpan","consentimiento":"2026-12-23","creadaPor":"x","creada":"2026-12-23"}}]}' "$1" "$(uuid "$1")" "$1" "$1")"; }
igual "guarda un alta" "$(alta 1)" 200
# Relleno con todos los tipos, bytes que no son texto, vencimientos y un grupo de lectura.
valkey EVAL "for i=1,tonumber(ARGV[1]) do redis.call('HSET','relleno:'..i,'nombre','Ficticia '..i,'binario',string.char(0,255,10,13,i%256),'texto',string.rep('x',200)) end
for i=1,600 do redis.call('SADD','r:conjunto','m'..i) redis.call('ZADD','r:orden',i/7,'m'..i) redis.call('RPUSH','r:lista',i) redis.call('XADD','r:bitacora','*','n',i) end
redis.call('XGROUP','CREATE','r:bitacora','lector','0') redis.call('SET','r:vence','x','EX',86400)
return 'sembrado'" 0 "$LLAVES" >/dev/null

echo "Respaldo con la API escribiendo"
( N=1; while :; do N=$((N + 1)); [[ "$(alta $N)" == 200 ]] && echo $N >> "$T/confirmadas" || echo $N >> "$T/rechazadas"; valkey EVAL "redis.call('INCR','r:par-a') redis.call('INCR','r:par-b')" 0 >/dev/null; done ) &
ESCRITOR=$!
until [[ -s "$T/confirmadas" ]]; do sleep 0.2; done
ANTES=$(tail -1 "$T/confirmadas"); INICIO=$(ahora)
respaldar || falla "el respaldo falló"
DURACION=$(desde "$INICIO"); DESPUES=$(tail -1 "$T/confirmadas"); EN_VIVO=$(ultimo)
kill $ESCRITOR; wait $ESCRITOR 2>/dev/null || true; ESCRITOR=
[[ ! -e "$T/rechazadas" ]] && (( DESPUES > ANTES )) && ok "la API confirmó $((DESPUES - ANTES)) altas mientras tanto y no rechazó ninguna" || falla "la API dejó de confirmar altas durante el respaldo"
head -c 21 "$EN_VIVO" | grep -q age-encryption.org && ok "queda cifrado" || falla "no está cifrado"
igual "ni la carpeta ni el archivo los lee otra cuenta" "$(ls -ld "$RESPALDO_DIR" "$EN_VIVO" | cut -c5-10 | sort -u)" "------"
for c in "GET r:vence" "SET x y" "FLUSHALL" "CONFIG GET dir"; do
  [[ "$(dc exec -T valkey sh -c 'REDISCLI_AUTH=$(cat /run/valkey/respaldo) valkey-cli --user respaldo "$@"' _ $c 2>&1)" == *NOPERM* ]] && ok "la cuenta respaldo no puede: $c" || falla "la cuenta respaldo puede: $c"
done

echo "Ida y vuelta"
# Los contadores de intentos de entrada vencen en minutos: sin quitarlos, la huella cambiaría sola.
sin_contadores() { valkey EVAL "for _,k in ipairs(redis.call('KEYS','limite:*')) do redis.call('DEL',k) end" 0 >/dev/null; }
sin_contadores
CLAVE_BAJA=$(cuenta despedida coordinacion); TOKEN_BAJA=$(token despedida "$CLAVE_BAJA")
CLAVE_VIEJA=$(cuenta cambia medico); TOKEN_CERRADO=$(token cambia "$CLAVE_VIEJA")
igual "las tres sesiones sirven antes del respaldo" "$(sirve "$TOKEN")$(sirve "$TOKEN_BAJA")$(sirve "$TOKEN_CERRADO")" 200200200
valkey SET epoca epoca-del-respaldo >/dev/null
ORIGINAL=$(huella expedientes)
respaldar || falla "el respaldo falló"
BUENO=$(ultimo)
# Lo que pasa después del respaldo y restaurar no debe deshacer: una baja, un cambio de contraseña y una salida.
usuario baja despedida >/dev/null; cuenta cambia medico >/dev/null
igual "salir cierra la sesión" "$(codigo -X DELETE "${CON[@]}" "$URL/sesion")$(sirve "$TOKEN")" 200401
CON=(-H "authorization: Bearer $(token prueba "$CLAVE")" -H 'content-type: application/json')
alta 900000 >/dev/null # posterior al respaldo: no debe aparecer
[[ "$(huella expedientes)" != "$ORIGINAL" ]] && ok "la huella nota un alta de más" || falla "la huella no distingue contenidos"
dc down -v >/dev/null 2>&1
INICIO=$(ahora)
restaurar "$BUENO" || falla "no restauró en una base vacía"
RTO=$(desde "$INICIO")
igual "la API responde" "$(codigo "$URL/salud")" 200
igual "el contenido es idéntico, llave por llave" "$(huella expedientes)" "$ORIGINAL"

echo "Restaurar no revive accesos"
igual "ningún token de antes sirve" "$(sirve "$TOKEN")$(sirve "$TOKEN_BAJA")$(sirve "$TOKEN_CERRADO")" 401401401
igual "nadie entra: ni la dada de baja, ni con la contraseña vieja, ni con la buena" "$(entra despedida "$CLAVE_BAJA")$(entra cambia "$CLAVE_VIEJA")$(entra prueba "$CLAVE")" 401401401
igual "no queda ninguna sesión ni aparato conocido" "$(valkey EVAL "local n=0 for _,k in ipairs(redis.call('SCAN',0,'COUNT',10000000)[2]) do if k:find('^sesion:') or k:find('^dispositivo:') then n=n+1 end end return n" 0)" 0
[[ "$(valkey GET epoca)" =~ ^[0-9a-f]{32}$ ]] && ok "la época es otra" || falla "la época no cambió: $(valkey GET epoca)"
igual "la lista muestra las tres suspendidas" "$(usuario lista | grep -c SUSPENDIDA)" 3
usuario reactivar --todas >/dev/null || true
igual "sin ver la lista no se reactivan todas" "$(usuario lista | grep -c SUSPENDIDA)" 3
CLAVE_ANTES=$CLAVE
usuario baja despedida >/dev/null; CLAVE=$(usuario reactivar prueba | sed 's/.*vez: //')
igual "reactivada, entra con la contraseña nueva; con la del respaldo no, ni las otras" "$(entra prueba "$CLAVE")$(entra prueba "$CLAVE_ANTES")$(entra cambia "$CLAVE_VIEJA")$(entra despedida "$CLAVE_BAJA")" 200401401401
igual "su token de antes sigue sin servir" "$(sirve "$TOKEN")" 401
usuario reactivar --todas "$(usuario lista | sed -n 's/.*--todas //p')" >/dev/null
igual "con el código de la lista se reactivan las que quedan" "$(usuario lista | grep -c SUSPENDIDA || true)" 0
CON=(-H "authorization: Bearer $(token prueba "$CLAVE")" -H 'content-type: application/json')
# Las sumas del resumen no viajan en la huella: recién rehechas, tienen que dar lo que da recorrer a todas.
# El resumen solo lo ve coordinación, y la cuenta «prueba» es de enfermería: se pide con una cuenta de coordinación
# dada de alta aquí, después de restaurar, que es cuando su contraseña y su sesión sirven.
TOKEN_COORD=$(token coordina "$(cuenta coordina coordinacion)")
[[ -n "$TOKEN_COORD" ]] && ok "una cuenta de coordinación nueva entra" || falla "la cuenta de coordinación no pudo entrar"
resumen() { curl -s --max-time 30 -H "authorization: Bearer $TOKEN_COORD" "$URL/resumen$1" | sed 's/"corte":"[^"]*",//'; }
RAPIDO=$(resumen ""); COMPLETO=$(resumen "?completo=1")
for r in "$RAPIDO" "$COMPLETO"; do [[ "$r" == '{'*'"personasUnicas":'* ]] || falla "el resumen no contestó cifras, contestó: «${r}»"; done
[[ "$COMPLETO" == *'"personasUnicas":'[1-9]* ]] && ok "el resumen cuenta a las restauradas" || falla "el resumen salió vacío: $COMPLETO"
igual "el resumen rápido da lo mismo que el completo" "$RAPIDO" "$COMPLETO"

echo "Lo restaurado queda en disco"
curl -s "${CON[@]}" "$URL/pacientes/$(uuid 1)" | grep -q '"consentimiento":"2026-12-23"' && ok "el consentimiento se descifra" || falla "el consentimiento no se lee"
LEIDO=$(huella) # leer renovó la sesión
dc restart valkey >/dev/null 2>&1; dc up -d --wait >/dev/null 2>&1
igual "sigue ahí tras reiniciar Valkey" "$(huella)" "$LEIDO"

echo "Un mal respaldo no toca nada"
estado() { huella; docker inspect --format '{{.State.StartedAt}}' "$(dc ps -q valkey)" "$(dc ps -q api)"; dc exec -T valkey ls -A /data; }
sin_contadores # los dejaron las entradas rechazadas de arriba
ESTADO=$(estado)
rechaza() { local que=$1 porque=$2; shift 2
  if "$@"; then falla "aceptó: $que"; fi
  grep -q "$porque" "$T/salida" || falla "$que: falló por otra razón"
  [[ "$(estado)" == "$ESTADO" ]] && ok "$que" || { diff <(echo "$ESTADO") <(estado) >> "$T/salida"; falla "$que: cambió la base o reinició algo"; }; }
M="$T/malos"; mkdir "$M"; TAMANO=$(wc -c < "$BUENO" | tr -d " ")
rechaza "base con datos, sin --reemplazar" "ya tiene datos" restaurar "$BUENO"
cp "$BUENO" "$M/sin-huella"
rechaza "sin su .sha256" "falta .*sha256" restaurar --reemplazar "$M/sin-huella"
cp "$BUENO" "$M/danado"; sumar "$M/danado"; printf 'XXXX' | dd of="$M/danado" bs=1 seek=$((TAMANO / 2)) conv=notrunc 2>/dev/null
rechaza "archivo dañado" "no coincide" restaurar --reemplazar "$M/danado"
sumar "$M/danado"
rechaza "dañado, con la huella recalculada" "no se pudo descifrar" restaurar --reemplazar "$M/danado"
head -c $((TAMANO * 2 / 3)) "$BUENO" > "$M/cortado"; sumar "$M/cortado"
rechaza "incompleto, con la huella recalculada" "no se pudo descifrar" restaurar --reemplazar "$M/cortado"
rechaza "otra llave de respaldo" "no se pudo descifrar" restaurar --llave "$T/otra-llave" --reemplazar "$BUENO"
docker run --rm -i --user "$(id -u)" -v "$T/llave:/llave:ro" expediente-rosa-age:1.4.0 -d -i /llave < "$BUENO" > "$M/claro"; head -c $((TAMANO / 2)) "$M/claro" | cifrar > "$M/por-dentro"; sumar "$M/por-dentro"
rechaza "bien cifrado pero incompleto por dentro" "Valkey no pudo cargar" restaurar --reemplazar "$M/por-dentro"
rechaza "otra CLAVE_DATOS" "CLAVE_DATOS no es la" con_otra_clave "$BUENO"
# Uno de antes de que la base recordara su llave, con lo cifrado solo dentro de las notas de los estudios.
docker run --rm -i --entrypoint sh valkey/valkey:8.1-alpine -c 'cd /tmp && cat > dump.rdb && valkey-server --port 0 --unixsocket /tmp/s --save "" --daemonize yes --logfile log >/dev/null
  until valkey-cli -s s ping 2>/dev/null | grep -q PONG; do sleep 0.2; done
  valkey-cli -s s eval "local en=0 for _,k in ipairs(redis.call([[KEYS]],[[*]])) do local t=redis.call([[TYPE]],k).ok
    if k==[[migracion:llave]] or k:match([[^conflicto:]]) or k:match([[^consentimiento:]]) then redis.call([[DEL]],k)
    elseif t==[[hash]] then local h=redis.call([[HGETALL]],k) for i=1,#h,2 do if h[i+1]:sub(1,7)==[[enc:v1:]] then
      if en==0 then redis.call([[RPUSH]],k..[[:estudios]],[[{\"id\":\"viejo\",\"nota\":\"]]..h[i+1]..[[\"}]]) en=1 end
      redis.call([[HSET]],k,h[i],[[en claro]]) end end end end return en" 0 >&2
  valkey-cli -s s save >/dev/null && cat dump.rdb' < "$M/claro" > "$M/viejo" 2> "$T/notas" || falla "no se pudo armar el respaldo viejo"
grep -qx 1 "$T/notas" || falla "el respaldo viejo no trae notas cifradas: $(cat "$T/notas")"
cifrar < "$M/viejo" > "$M/viejo.age"; sumar "$M/viejo.age"
rechaza "otra CLAVE_DATOS, en un respaldo viejo" "CLAVE_DATOS no es la" con_otra_clave "$M/viejo.age"

echo "Reemplazar, con el respaldo hecho mientras la API escribía"
restaurar --reemplazar "$EN_VIVO" || falla "no reemplazó"
igual "también al reemplazar se cierran las sesiones" "$(codigo "${CON[@]}" "$URL/sesion")" 401
igual "la foto no parte una transacción" "$(valkey GET r:par-a)" "$(valkey GET r:par-b)"
FALTAN=0; for n in $(awk -v a="$ANTES" '$1 <= a' "$T/confirmadas"); do [[ "$(valkey EXISTS "paciente:$(uuid "$n")")" == 1 ]] || FALTAN=$((FALTAN + 1)); done
igual "está todo lo confirmado antes de empezar" "$FALTAN" 0
[[ "$(dc exec -T valkey ls /data)" == *anterior-* ]] && ok "la base anterior queda aparte" || falla "se perdió la base anterior"

echo "Retención y copia a S3 (con un aws de mentira)"
mkdir "$T/bin" "$T/s3"; export S3_FALSO="$T/s3"
printf '#!/bin/sh\n[ "$1 $2 $3" = "s3 cp --only-show-errors" ] && [ "$5" = s3://cubeta/respaldos/ ] && cp "$4" "$S3_FALSO/"\n' > "$T/bin/aws"; chmod +x "$T/bin/aws"
PATH="$T/bin:$PATH" RESPALDO_S3=s3://cubeta/respaldos/ respaldar || falla "el respaldo con copia falló"
igual "conserva los 2 más recientes, con sus huellas" "$(ls "$RESPALDO_DIR" | wc -l | tr -d ' ')" 4
[[ ! -e "$EN_VIVO" && -e "$BUENO" ]] && ok "borra el más viejo" || falla "borró el que no era"
igual "suben el respaldo y su huella" "$(ls "$T/s3")" "$(cd "$RESPALDO_DIR" && ls "$(basename "$(ultimo)")"*)"
printf '#!/bin/sh\nexit 1\n' > "$T/bin/aws"
if PATH="$T/bin:$PATH" RESPALDO_S3=s3://cubeta/respaldos/ respaldar || ! grep -q "no subió" "$T/salida"; then falla "calló que la copia no subió"; else ok "si la copia no sube, termina en error"; fi
if RESPALDO_LLAVE_PUBLICA=$(publica "$T/llave" | cut -c1-40) respaldar || ! grep -q "no se pudo copiar o cifrar" "$T/salida"; then falla "respaldó con una llave inválida"; else ok "con una llave inválida termina en error"; fi
[[ -z "$(ls -A "$RESPALDO_DIR" | grep parcial)" ]] && ok "no deja archivos a medias" || falla "dejó un archivo a medias"

echo "Medido con $(cut -d' ' -f1 <<<"$ORIGINAL") llaves y $TAMANO bytes cifrados:"
echo "  respaldar ${DURACION} s, restaurar hasta que la API responde ${RTO} s, prueba completa ${SECONDS} s"
echo "Todo bien."
