#!/usr/bin/env bash
# Uso: caidas.sh MODO FRENO SEMILLA CAIDAS [NOMBRE_DEL_CAMBIO TEXTO REEMPLAZO]
# Valkey propio con 2,000 pacientes inventadas; con FRENO=lento, su disco escribe a 2 MB/s. Corre desde api/.
set -uo pipefail
modo=$1 freno=$2 semilla=$3 caidas=$4 cambio=${5:-ninguno} api=()
imagen=$(sed -nE 's/.*image: (valkey\/valkey:[^ ]+).*/\1/p' ../compose.prod.yml | head -1)
if [ "$cambio" != ninguno ]; then
  mkdir -p src-mutado && cp src/*.ts src-mutado/
  A="$6" B="$7" python3 -c "
import os; p='src-mutado/index.ts'; s=open(p).read(); a=os.environ['A']; assert a in s, 'ya no está: '+a
open(p,'w').write(s.replace(a, os.environ['B'], 1))" || exit 3
  api=(--api src-mutado/index.ts)
fi
docker rm -fv rosa-ci >/dev/null 2>&1
sudo systemctl start lento.slice
sudo systemctl set-property --runtime lento.slice IOWriteBandwidthMax="/ infinity" IOWriteIOPSMax="/ infinity"
docker run -d --name rosa-ci --cgroup-parent lento.slice -p 127.0.0.1:6441:6379 "$imagen" valkey-server \
  --appendonly yes --appendfsync "$modo" --maxmemory 1024mb --maxmemory-policy noeviction >/dev/null || exit 3
until docker exec rosa-ci valkey-cli ping 2>/dev/null | grep -q PONG; do sleep 0.3; done
export VALKEY_URL=redis://127.0.0.1:6441
npx tsx scripts/generar.ts --pacientes 2000 >gen.txt 2>&1 || { tail -5 gen.txt; exit 3; }
if [ "$freno" = lento ]; then
  sudo systemctl set-property --runtime lento.slice IOWriteBandwidthMax="/ 2M" IOWriteIOPSMax="/ 100"
  echo "freno: $(cat /sys/fs/cgroup/lento.slice/io.max)"
fi
timeout 900 npx tsx scripts/caidas.ts --llena --contenedor rosa-ci --caidas "$caidas" --semilla "$semilla" "${api[@]}" >r.json 2>r.err
salida=$?
MODO="$modo" FRENO="$freno" SEM="$semilla" CAMBIO="$cambio" SALIDA=$salida python3 - <<'P'
import json,os
e=os.environ; print(f"== {e['MODO']} {e['FRENO']} semilla {e['SEM']} cambio: {e['CAMBIO']} · salida {e['SALIDA']}")
try:
    d=json.load(open('r.json')); c=d['caidas']
    print('  ', {k:c[k] for k in ('api','valkey','eventos','uniones')}, 'malas:', {k:v for k,v in c['malas'].items() if v} or 'ninguna')
    print('  ', len(d['problemas']), 'problemas'); print('\n'.join('     '+x[:260] for x in d['problemas'][:40]))
except Exception: print('   NO TERMINÓ:', open('r.err').read()[-500:])
P
exit $salida
