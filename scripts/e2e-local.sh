#!/usr/bin/env bash
# Pruebas de punta a punta del panel: levanta la API con datos ficticios y corre Playwright contra ella.
# Es lo mismo que corre .github/workflows/e2e.yml. Necesita un Valkey ya arriba (VALKEY_URL) y las dependencias
# instaladas en api/ y e2e/. No usa Docker.
#
#   scripts/e2e-local.sh                       # todo
#   scripts/e2e-local.sh --project=celular     # lo que siga se le pasa a Playwright
#
# ORGANIZACION   la organización de la demo, la misma de scripts/demo-reset.sh; es obligatoria
# VALKEY_URL     base a usar; por omisión redis://localhost:6379/0
# E2E_BORRAR=1   borra esa base antes de sembrar. Sin esto, si la base ya tiene datos el script se detiene.
# E2E_PUERTO     puerto de la API de pruebas; por omisión 8787
# E2E_COMPILADA=1  corre la API compilada (api/dist, hay que correr antes «pnpm build»); si no, con tsx
set -euo pipefail
cd "$(dirname "$0")/.."
RAIZ=$PWD

: "${ORGANIZACION:?Falta ORGANIZACION: la de la demo, la misma que usa scripts/demo-reset.sh}"
export ORGANIZACION
export VALKEY_URL="${VALKEY_URL:-redis://localhost:6379/0}"
PUERTO="${E2E_PUERTO:-8787}"
BASE="http://localhost:$PUERTO"
REGISTRO="${E2E_REGISTRO:-$RAIZ/e2e/registro/api.log}"
mkdir -p "$(dirname "$REGISTRO")"

[ -d api/node_modules ] || { echo "Falta instalar la API: (cd api && pnpm install)" >&2; exit 1; }
[ -d e2e/node_modules ] || { echo "Faltan las pruebas: (cd e2e && pnpm install && pnpm exec playwright install chromium)" >&2; exit 1; }
if curl -fsS -o /dev/null "$BASE/api/salud" 2>/dev/null; then
  echo "Ya hay una API en $BASE. Deténla o usa otro puerto con E2E_PUERTO." >&2; exit 1
fi

# Solo datos ficticios: la base se usa vacía. Se borra únicamente si se pide.
cd "$RAIZ/api"
node --input-type=module -e '
  import Valkey from "iovalkey";
  const v = new Valkey(process.env.VALKEY_URL, { lazyConnect: true, maxRetriesPerRequest: 1, retryStrategy: () => null });
  try { await v.connect(); } catch (e) { console.error(`No hay Valkey en ${process.env.VALKEY_URL}: ${e.message}`); process.exit(1); }
  const llaves = await v.dbsize();
  if (llaves && process.env.E2E_BORRAR !== "1") { console.error(`La base ${process.env.VALKEY_URL} tiene ${llaves} llaves. Usa una vacía o corre con E2E_BORRAR=1 para borrarla.`); process.exit(1); }
  if (llaves) await v.flushdb();
  await v.quit();
'

if [ "${E2E_COMPILADA:-}" = "1" ]; then
  [ -f dist/index.js ] || { echo "Falta compilar la API: (cd api && pnpm build)" >&2; exit 1; }
  API=(node dist/index.js); USUARIO=(node dist/usuario.js); SEED=(node dist/seed.js)
else
  API=(node_modules/.bin/tsx src/index.ts); USUARIO=(node_modules/.bin/tsx scripts/usuario.ts); SEED=(node_modules/.bin/tsx scripts/seed.ts)
fi

# La organización de la demo, sin modelo: el asistente contesta con las cifras de la base.
PORT="$PUERTO" ASISTENTE_MODELO=0 "${API[@]}" >"$REGISTRO" 2>&1 &
API_PID=$!
# Al salir se detiene solo el proceso que este script inició.
trap 'kill "$API_PID" 2>/dev/null || true; wait "$API_PID" 2>/dev/null || true' EXIT

for _ in $(seq 1 60); do
  curl -fsS -o /dev/null "$BASE/api/salud" 2>/dev/null && break
  kill -0 "$API_PID" 2>/dev/null || { echo "La API no arrancó:" >&2; cat "$REGISTRO" >&2; exit 1; }
  sleep 0.5
done
curl -fsS -o /dev/null "$BASE/api/salud" || { echo "La API no contestó en 30 s:" >&2; cat "$REGISTRO" >&2; exit 1; }

"${USUARIO[@]}" demo
SEED_ARCHIVO="$RAIZ/seed/demo-minimo.json" API_URL="$BASE/api" "${SEED[@]}"

cd "$RAIZ/e2e"
estado=0
E2E_URL="$BASE" pnpm exec playwright test "$@" || estado=$?
if [ "$estado" -ne 0 ]; then
  echo "--- últimas líneas de la API ($REGISTRO) ---" >&2
  tail -n 40 "$REGISTRO" >&2 || true
fi
exit "$estado"
