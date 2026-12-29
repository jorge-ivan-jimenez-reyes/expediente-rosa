#!/usr/bin/env bash
# Archiva la app de iPhone y la sube a App Store Connect (TestFlight).
#
#   ASC_KEY_ID=ABC123 ASC_ISSUER_ID=uuid ASC_KEY_PATH=~/llaves/AuthKey_ABC123.p8 \
#   EQUIPO=XXXXXXXXXX API_URL_PUBLICA=https://servidor/api scripts/ios-testflight.sh
#
# Variables:
#   ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH  llave de API de App Store Connect (rol App Manager o Admin).
#                                            El .p8 vive fuera del repo; git ignora *.p8.
#   API_URL_PUBLICA   servidor de la app que se entrega, con https. Si no se da, vale lo de ios/Config/Local.xcconfig.
#   EQUIPO            Team ID del Apple Developer Program. Si no se da, vale DEVELOPMENT_TEAM de ios/project.yml.
#   NUMERO_BUILD      número de build; por omisión la fecha y hora (AAAAMMDDhhmm), que siempre sube.
#   SOLO_EXPORTAR=1   deja el .ipa en ios/build-testflight/ipa y no lo sube.
#
# Requiere Xcode, xcodegen y que el bundle id esté registrado en ese equipo con una app creada en App Store Connect.
set -euo pipefail

raiz="$(cd "$(dirname "$0")/.." && pwd)"
ios="$raiz/ios"
salida="$ios/build-testflight"
archivo="$salida/ExpedienteRosa.xcarchive"

falta=()
for v in ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_PATH; do [ -n "${!v:-}" ] || falta+=("$v"); done
if [ ${#falta[@]} -gt 0 ]; then echo "Faltan variables: ${falta[*]}" >&2; exit 2; fi
ASC_KEY_PATH="${ASC_KEY_PATH/#\~/$HOME}"
[ -f "$ASC_KEY_PATH" ] || { echo "No existe la llave: $ASC_KEY_PATH" >&2; exit 2; }
command -v xcodegen >/dev/null || { echo "Falta xcodegen (brew install xcodegen)." >&2; exit 2; }

numero="${NUMERO_BUILD:-$(date +%Y%m%d%H%M)}"
ajustes=("CURRENT_PROJECT_VERSION=$numero")
[ -n "${API_URL_PUBLICA:-}" ] && ajustes+=("API_URL_PUBLICA=$API_URL_PUBLICA")
[ -n "${EQUIPO:-}" ] && ajustes+=("DEVELOPMENT_TEAM=$EQUIPO")
llave=(-allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY_PATH"
       -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")

cd "$ios"
xcodegen generate
rm -rf "$archivo" "$salida/ipa"
mkdir -p "$salida"

echo "== Archive, build $numero"
xcodebuild archive -project ExpedienteRosa.xcodeproj -scheme ExpedienteRosa -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$archivo" "${llave[@]}" "${ajustes[@]}"

opciones="$salida/ExportOptions.plist"
cp "$ios/ExportOptions.plist" "$opciones"
[ -n "${EQUIPO:-}" ] && /usr/libexec/PlistBuddy -c "Add :teamID string $EQUIPO" "$opciones"
[ "${SOLO_EXPORTAR:-}" = "1" ] && /usr/libexec/PlistBuddy -c "Set :destination export" "$opciones"

echo "== Export${SOLO_EXPORTAR:+ sin subir}"
xcodebuild -exportArchive -archivePath "$archivo" -exportOptionsPlist "$opciones" -exportPath "$salida/ipa" "${llave[@]}"

if [ "${SOLO_EXPORTAR:-}" = "1" ]; then echo "Listo: $salida/ipa"
else echo "Subido el build $numero. App Store Connect tarda unos minutos en procesarlo antes de mostrarlo en TestFlight."
fi
