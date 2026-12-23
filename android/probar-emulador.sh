#!/bin/sh
# Pruebas en un emulador o teléfono conectado: captura en modo avión, muerte del proceso, vuelve la señal y
# llegó una sola vez a la API. Solo con datos ficticios y una API de pruebas.
#
#   API=http://10.0.2.2:8787/api USUARIO=enfermera CONTRASENA=… android/probar-emulador.sh
#
# 10.0.2.2 es la computadora vista desde el emulador. Sin API de verdad: ./gradlew :nucleo:servidorFalso
# (API=http://10.0.2.2:8815/api USUARIO=enfermeria-1 CONTRASENA=x).
set -eu
cd "$(dirname "$0")"
: "${API:?Falta API}" "${USUARIO:?Falta USUARIO}" "${CONTRASENA:?Falta CONTRASENA}"
adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
app=org.expedienterosa.app.desarrollo
marca="Prueba$(date +%s)"

avion() { "$adb" shell cmd connectivity airplane-mode "$1"; sleep 3; }
trap 'avion disable' EXIT

paso() {
  # `am instrument` termina bien aunque falle la prueba: se lee lo que dijo. «OK (1 test)» no cuenta si se omitió.
  salida=$("$adb" shell am instrument -w -r -e class "expedienterosa.app.$1" -e marca "$marca" \
    -e usuario "$USUARIO" -e contrasena "$CONTRASENA" "$app.test/androidx.test.runner.AndroidJUnitRunner")
  if ! echo "$salida" | grep -q '^OK (' || echo "$salida" | grep -q 'INSTRUMENTATION_STATUS_CODE: -[34]'; then
    echo "$salida"; echo "FALLÓ $1"; exit 1
  fi
  echo "bien  $1"
}

./gradlew :app:assembleDebug :app:assembleDebugAndroidTest "-Prosa.api=$API"
"$adb" uninstall "$app" >/dev/null 2>&1 || true
"$adb" install -r app/build/outputs/apk/debug/app-debug.apk
"$adb" install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk

avion disable
paso TelefonoRealTest
paso CaminoRealTest#paso1_entrarConSenal
avion enable
paso CaminoRealTest#paso2_capturarEnModoAvion

# La app abierta sin señal, y muere de golpe: sin aviso y sin guardar nada más.
"$adb" shell am start -W -n "$app/expedienterosa.app.PantallaPrincipal" >/dev/null
"$adb" shell run-as "$app" kill -9 "$("$adb" shell pidof "$app")"
avion disable
"$adb" shell am start -W -n "$app/expedienterosa.app.PantallaPrincipal" >/dev/null
sleep 15
paso CaminoRealTest#paso3_llegoUnaSolaVez
echo "Todo bien: $marca llegó una sola vez."
