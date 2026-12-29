#!/usr/bin/env bash
# Deja la demo en su punto de partida: borra lo del ensayo, recarga las pacientes ficticias,
# programa las 3 jornadas y (con --app) reinstala la app limpia en el simulador.
#   scripts/demo-reset.sh          # solo servidor
#   scripts/demo-reset.sh --app    # servidor + app del simulador
# Solo para desarrollo. Un servidor de demostración con compose.prod.yml usa scripts/demo-prod-reset.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
export ORGANIZACION=${ORGANIZACION:-eira} # la demo es con sus comunidades
API=${API_URL:-http://localhost:8787/api}
SIM=${SIM:-F7DE1147-312D-4C65-9299-567C648FB7A9}

echo "1/5 Valkey: borrando datos del ensayo"
docker compose exec -T valkey valkey-cli FLUSHDB >/dev/null

echo "2/5 API: reiniciando"
if [[ -n "$(docker compose ps -q --status running api)" ]]; then
  docker compose up -d api >/dev/null && docker compose restart api >/dev/null
else
  # Fuera de Docker la API necesita Valkey en localhost: docker-compose.dev.yml.
  pkill -f "tsx src/index.ts" 2>/dev/null || true
  sleep 1
  # Sin heredar stdin/stdout del script: si no, el script se queda esperando a la API.
  (cd api && PORT=8787 nohup npx tsx src/index.ts </dev/null >/tmp/rosa-api.log 2>&1 & disown) </dev/null >/dev/null 2>&1
fi
for _ in $(seq 1 40); do curl -sf "$API/salud" >/dev/null && break; sleep 0.5; done
curl -sf "$API/salud" >/dev/null || { echo "La API no respondió; revisa /tmp/rosa-api.log"; exit 1; }

echo "3/5 Cuentas de la demo (contraseña demo-rosa-2026) y pacientes ficticias"
if [[ -n "$(docker compose ps -q --status running api)" ]]; then
  docker compose exec -T api pnpm -s usuario demo >/dev/null # Valkey solo se ve desde el contenedor
else
  (cd api && npx tsx scripts/usuario.ts demo >/dev/null)
fi
# Por defecto, el ejemplo mínimo de la demo (Eulalia 2025 + Petra 2026). Con SEED=completo, las 40 pacientes.
if [[ "${SEED:-minimo}" == "completo" ]]; then
  (cd api && API_URL="$API" npx tsx scripts/seed.ts >/dev/null)
else
  (cd api && SEED_ARCHIVO=../seed/demo-minimo.json API_URL="$API" npx tsx scripts/seed.ts >/dev/null)
fi

echo "4/5 Jornadas: ninguna (San Martín Peras se programa en vivo en el panel)"

if [[ "${1:-}" == "--app" ]]; then
  echo "5/5 Simulador: reinstalando la app limpia"
  APP=ios/build/dd-esqueleto/Build/Products/Debug-iphonesimulator/ExpedienteRosa.app
  xcrun simctl terminate "$SIM" com.wearefaber.expedienterosa 2>/dev/null || true
  xcrun simctl uninstall "$SIM" com.wearefaber.expedienterosa 2>/dev/null || true
  xcrun simctl install "$SIM" "$APP"
  xcrun simctl addmedia "$SIM" docs/hojas-ejemplo/*.jpg
else
  echo "5/5 (app sin tocar; usa --app para reinstalarla)"
fi

TOKEN=$(curl -sf -X POST -H 'content-type: application/json' -d '{"usuario":"coordinacion","contrasena":"demo-rosa-2026"}' "$API/sesion" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")
curl -s -H "authorization: Bearer $TOKEN" "$API/resumen" | python3 -c "import json,sys;d=json.load(sys.stdin);print('Listo:',d['personasUnicas'],'personas,',d['estudios']['total'],'estudios,',d['pendientesPatologia'],'papanicolaous en laboratorio')"
curl -s -H "authorization: Bearer $TOKEN" "$API/jornadas" | python3 -c "import json,sys;[print('  jornada',j['fecha'],j['comunidad'],'·',j['pacientesPrevias'],'pacientes') for j in json.load(sys.stdin)]"
