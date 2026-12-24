// Cuánto tarda y cuánta memoria pide cada ruta que usa una persona, sola y con teléfonos subiendo lotes a la vez,
// sobre la base que dejó `pnpm carga:generar`. También cuánto detiene a los demás el script más lento de Valkey y
// cuánta memoria pide Valkey al reescribir su AOF con los teléfonos encima.
//
//   VALKEY_URL=redis://127.0.0.1:6418 pnpm carga:medir --contenedor NOMBRE [--memoria 512] [--telefonos 20] [--solo]
//        [--rutas resumen,buscar] [--segundos 12] [--api otra/src/index.ts] [--json archivo]
//
// La API corre como en producción: empaquetada, en la imagen del Dockerfile y en un contenedor con `--memoria` MB en
// total, sin swap. Así el límite cuenta todo lo del proceso, no solo lo que administra JavaScript, y quien la mata es el
// sistema. NOMBRE es el contenedor del Valkey de VALKEY_URL; se comprueba que sea él y que la base sea de prueba.
//
// Solo cuentan las respuestas buenas. Las demás se anotan aparte, y si alguna es un error el comando sale con 1.
// Con la máquina ocupada una latencia no dice nada: por eso cada corrida anota la carga y `espera` (cuánto más de lo
// debido tarda un cálculo fijo: 1 es una máquina libre). Escribe en la base: pares, conflictos y resultados se resuelven.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Valkey from 'iovalkey';
import { contenedorDe, crearCuentas, docker, dormir, esperar, exigirDePrueba, opcion, Telefono, vistoEnLista, type Contenedor, type Credenciales, type Ev } from './banco';
import { fabrica } from './generar';

const AQUI = dirname(fileURLToPath(import.meta.url)), API_DIR = resolve(AQUI, '..');
const PUERTO = Number(process.env.PORT ?? 8818), API = `http://127.0.0.1:${PUERTO}/api`;
const MEMORIA = Number(opcion('memoria') ?? 512), SEGUNDOS = Number(opcion('segundos') ?? 12); // lo más que se le dedica a cada ruta
const IMAGEN = /^FROM (node:\S+) AS base/m.exec(readFileSync(resolve(AQUI, '../../Dockerfile'), 'utf8'))![1];
const MB = 1048576;

const cuantil = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(xs.length * q) - 1)];
const r1 = (n: number) => Math.round(n * 10) / 10;
/** Con pocas muestras el p95 es la más lenta, y hay que decirlo así. */
const alto = (xs: number[], q: number) => (xs.length * (1 - q) >= 1 ? String(r1(cuantil(xs, q))) : `máx ${r1(Math.max(...xs))}`);

/** Reloj contra procesador en un cálculo fijo: 1 = nadie estorba; 3 = se tardó el triple por esperar turno. */
function espera() {
  const t0 = performance.now(), c0 = process.cpuUsage();
  let x = 0; for (let i = 0; i < 3e8; i++) x = (x + i) | 0;
  const { user, system } = process.cpuUsage(c0);
  return r1((performance.now() - t0) / ((user + system) / 1000) + (x & 0));
}

/** Va leyendo, sin volver a entrar al contenedor cada vez, cuánta memoria usa: `anon` es lo que no se puede soltar. */
function vigilar(id: string, extra = '') {
  const maximos: Record<string, number> = {};
  const p = spawn('docker', ['exec', id, 'sh', '-c', `while :; do grep -E '^(anon|file) ' /sys/fs/cgroup/memory.stat; echo total $(cat /sys/fs/cgroup/memory.current); ${extra} sleep 0.3; done`], { stdio: ['ignore', 'pipe', 'ignore'] });
  let resto = '';
  p.stdout.on('data', (d) => { const xs = (resto + d).split('\n'); resto = xs.pop()!; for (const x of xs) { const [k, v] = x.split(' '); if (Number(v) > 0) maximos[k] = Math.max(maximos[k] ?? 0, Number(v)); } });
  p.on('error', () => {});
  return { maximos, parar: () => { p.kill(); return Object.fromEntries(Object.entries(maximos).map(([k, v]) => [k, Math.round(v / MB)])) as Record<string, number>; } };
}

type Fila = { ruta: string; n: number; p50?: number; p95?: string; p99?: string; cpuApi?: number; cpuValkey?: number; kb?: number; rssMB?: number; fallas: Record<string, number>; murio?: string };
type Peticion = [rol: keyof Credenciales, metodo: string, ruta: string, cuerpo?: unknown];
type Ruta = { nombre: string; pide: (i: number) => Peticion | undefined };

async function medir(db: Valkey, valkey: Contenedor, clave: string, carpeta: string) {
  const cuentas = await crearCuentas(db), tokens = {} as Record<keyof Credenciales, string>;
  const informe = { memoriaMB: MEMORIA, pacientes: await db.scard('pacientes'), arranque: {} as Record<string, number>, corridas: [] as { titulo: string; carga: number[]; espera: number; filas: Fila[]; memoriaApi?: object; telefonos?: object; aof?: object; lentos?: object[] }[], problemas: [] as string[], muertes: 0 };

  // --- La API
  execFileSync(resolve(API_DIR, 'node_modules/.bin/esbuild'), [resolve(opcion('api') ?? join(API_DIR, 'src/index.ts')), '--bundle', '--platform=node', '--format=esm', '--target=node24', '--packages=external', `--outfile=${join(carpeta, 'index.js')}`, '--log-level=error']);
  let api = '';
  const estado = () => { try { const [corre, oom, salida] = docker('inspect', '--format', '{{.State.Running}} {{.State.OOMKilled}} {{.State.ExitCode}}', api).split(' '); return { corre: corre === 'true', oom: oom === 'true', salida }; } catch { return { corre: false, oom: false, salida: '?' }; } };
  const log = () => { try { return execFileSync('sh', ['-c', 'docker logs --tail 40 "$0" 2>&1', api], { encoding: 'utf8' }); } catch { return ''; } };
  const quitar = () => { if (api) docker('rm', '-f', '-v', api); api = ''; };
  async function levantar() {
    quitar();
    const t0 = performance.now();
    api = docker('run', '-d', '--pull', 'never', '--name', `${valkey.nombre}-api`, '--network', valkey.red, '--memory', `${MEMORIA}m`, '--memory-swap', `${MEMORIA}m`, '-p', `127.0.0.1:${PUERTO}:8787`,
      '-v', `${carpeta}:/app/api/dist:ro`, '-v', `${API_DIR}/node_modules:/app/api/node_modules:ro`, '-v', `${API_DIR}/package.json:/app/api/package.json:ro`, '-v', `${resolve(API_DIR, '../panel')}:/app/panel:ro`, '-w', '/app/api',
      '-e', 'NODE_ENV=development', '-e', 'PORT=8787', '-e', `VALKEY_URL=redis://${valkey.ip}:${valkey.puerto}/${db.options.db ?? 0}`, '-e', `CLAVE_DATOS=${clave}`, '-e', 'ORGANIZACION=ejemplo', IMAGEN, 'node', 'dist/index.js');
    let atiende = 0;
    await esperar('la API no terminó de arrancar', async () => {
      if (!estado().corre) return true;
      // 503: todavía comprueba la llave. Sin token, 401 ya es que atiende.
      if (!atiende && (await fetch(`${API}/sesion`)).status === 401) atiende = performance.now() - t0;
      return atiende && /\[busqueda\] motor/.test(execFileSync('sh', ['-c', 'docker logs "$0" 2>&1', api], { encoding: 'utf8' }));
    }, 900_000, 100);
    if (!estado().corre) throw new Error(`la API no arrancó (${JSON.stringify(estado())}):\n${log().slice(-1500)}`);
    return { atiendeMs: Math.round(atiende), listaMs: Math.round(performance.now() - t0) };
  }
  const adentro = (sh: string) => docker('exec', api, 'sh', '-c', sh);
  /** Milisegundos de procesador que lleva el contenedor de la API. */
  const cpuApi = () => Number(/usage_usec (\d+)/.exec(adentro('cat /sys/fs/cgroup/cpu.stat'))![1]) / 1000;
  const cpuValkey = async () => { const t = await db.info('cpu'); return (Number(/used_cpu_user:([\d.]+)/.exec(t)![1]) + Number(/used_cpu_sys:([\d.]+)/.exec(t)![1])) * 1000; };
  async function pedir(rol: keyof Credenciales, metodo: string, ruta: string, cuerpo?: unknown) {
    const x = await fetch(API + ruta, { method: metodo, headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[rol]}` }, body: cuerpo ? JSON.stringify(cuerpo) : undefined, signal: AbortSignal.timeout(180_000) });
    return { status: x.status, texto: await x.text() };
  }
  async function entrar() {
    for (const [rol, cuenta] of Object.entries(cuentas)) {
      const x = await fetch(`${API}/sesion`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuenta) });
      if (!x.ok) throw new Error(`no se pudo entrar (${x.status})`);
      tokens[rol as keyof Credenciales] = (await x.json() as { token: string }).token;
    }
  }
  /** Si la mató la memoria u otra cosa, la vuelve a levantar. Los teléfonos y las rutas comparten el mismo intento. */
  let reviviendo: Promise<string> | null = null;
  const revivir = () => (reviviendo ??= (async () => {
    await dormir(300);
    if (estado().corre) return '';
    const { oom, salida } = estado(), por = oom || /heap out of memory/.test(log()) ? `se quedó sin memoria (${MEMORIA} MB)` : `salió con ${salida}: ${log().slice(-300)}`;
    informe.muertes++;
    await levantar(); await entrar();
    return por;
  })().finally(() => { reviviendo = null; }));

  async function rutas(): Promise<Ruta[]> {
    const f = fabrica(Date.now() & 0xffff, 1), ids = await db.srandmember('pacientes', 400) as string[];
    const comunidades: [string, number][] = [];
    for (let c = '0', n = 0; n === 0 || c !== '0'; n++) {
      const [sigue, ks] = await db.scan(c, 'MATCH', 'pacientes:comunidad:*', 'COUNT', 1000);
      c = sigue;
      for (const k of ks) comunidades.push([k.slice('pacientes:comunidad:'.length), await db.scard(k)]);
    }
    comunidades.sort((a, b) => b[1] - a[1]);
    const [grande, media] = [comunidades[0], comunidades[comunidades.length >> 1]].map(([c]) => encodeURIComponent(c));
    // Cada ficha en un solo par: si no, unir el primero dejaría inválido al segundo.
    const vistas = new Set<string>(), pares: [string, string][] = [];
    for (const k of await db.zrandmember('duplicados', 400) as unknown as string[]) { const [a, b] = await db.hmget(k, 'a', 'b') as string[]; if (!vistas.has(a) && !vistas.has(b)) { pares.push([a, b]); vistas.add(a).add(b); } }
    const porUnir = pares.slice(0, Math.min(60, pares.length >> 2)), porSeparar = pares.slice(porUnir.length, 2 * porUnir.length); // lo demás, para la corrida con teléfonos y los desastres
    // Lo que se escribe sale de lo que enseña cada lista, como en el panel.
    const lista = async (rol: keyof Credenciales, ruta: string) => { const x = await pedir(rol, 'GET', ruta); if (x.status !== 200) throw new Error(`${ruta} contestó ${x.status}`); return JSON.parse(x.texto) as any[]; };
    const quiere = (n: string) => !opcion('rutas') || opcion('rutas')!.split(',').some((q) => n.includes(q));
    const [conflictos, porAtender, porAvisar] = [
      quiere('POST /conflictos/:id/resolver') ? (await lista('coordinacion', '/conflictos')).filter((c, i, xs) => c.pacienteId && xs.findIndex((x) => x.pacienteId === c.pacienteId) === i && !vistas.has(c.pacienteId)) : [],
      quiere('POST /seguimiento/:id/atendido') ? await lista('medico', '/seguimiento') : [], quiere('POST /estudios/:id/avisado') ? await lista('enfermeria', '/seguimiento') : [],
    ];
    const porLeer = await db.zrandmember('patologia:pendientes', 80) as unknown as string[], deQuien = porLeer.length ? await db.hmget('estudios:paciente', ...porLeer) : [], nombres = Array.from({ length: 60 }, () => f.persona() as Record<string, string>);
    const mitad = <T>(xs: T[]) => xs.slice(0, Math.ceil(xs.length / 2)); // la otra mitad es para la siguiente corrida
    const [cs, as, vs, ls] = [mitad(conflictos), mitad(porAtender), mitad(porAvisar), mitad(porLeer.map((id, i) => ({ id, pacienteId: deQuien[i] })))];
    const fija = (nombre: string, ...p: Peticion): Ruta => ({ nombre, pide: () => p }), una = <T>(nombre: string, xs: T[], p: (x: T) => Peticion): Ruta => ({ nombre, pide: (i) => (i < xs.length ? p(xs[i]) : undefined) });
    return [
      fija('GET /sesion', 'coordinacion', 'GET', '/sesion'),
      { nombre: 'GET /pacientes/:id', pide: (i: number): Peticion => ['medico', 'GET', `/pacientes/${ids[i % ids.length]}`] },
      { nombre: 'GET /buscar (Hernández)', pide: (i: number): Peticion => ['enfermeria', 'GET', `/buscar?${new URLSearchParams({ nombre: ['María', 'Rosa', 'Juana'][i % 3], apellidoPaterno: 'Hernández', apellidoMaterno: ['García', 'López'][i % 2], edad: '52' })}`] },
      { nombre: 'GET /buscar', pide: (i: number): Peticion => ['enfermeria', 'GET', `/buscar?${new URLSearchParams({ ...nombres[i % nombres.length], edad: '47' })}`] },
      fija(`GET /pacientes?comunidad (${comunidades[0][1]})`, 'enfermeria', 'GET', `/pacientes?comunidad=${grande}`),
      fija(`GET /pacientes?comunidad (${comunidades[comunidades.length >> 1][1]})`, 'enfermeria', 'GET', `/pacientes?comunidad=${media}`),
      fija('GET /decisiones desde cero', 'enfermeria', 'GET', '/decisiones'),
      fija('GET /jornadas', 'enfermeria', 'GET', '/jornadas'),
      fija('GET /jornada/:comunidad', 'enfermeria', 'GET', `/jornada/${media}`),
      fija('GET /seguimiento (enfermería)', 'enfermeria', 'GET', '/seguimiento'),
      fija('GET /seguimiento (médico)', 'medico', 'GET', '/seguimiento'),
      fija('GET /seguimiento/incompletos', 'medico', 'GET', '/seguimiento/incompletos'),
      una('POST /seguimiento/:id/atendido', as, (x) => ['medico', 'POST', `/seguimiento/${x.estudioId}/atendido`, vistoEnLista(x)]),
      fija('GET /patologia', 'patologia', 'GET', '/patologia'),
      una('POST /estudios/:id/interpretacion', ls, (x) => ['patologia', 'POST', `/estudios/${x.id}/interpretacion`, { pacienteId: x.pacienteId, resultado: 'normal', clasificacion: 'Negativa' }]),
      una('POST /estudios/:id/avisado', vs, (x) => ['enfermeria', 'POST', `/estudios/${x.estudioId}/avisado`, { pacienteId: x.paciente.id }]),
      fija('GET /resumen', 'coordinacion', 'GET', '/resumen'),
      fija('GET /resumen?comunidad', 'coordinacion', 'GET', `/resumen?comunidad=${media}`),
      fija('GET /estadisticas', 'coordinacion', 'GET', '/estadisticas'),
      fija('GET /duplicados', 'coordinacion', 'GET', '/duplicados'),
      una('POST /duplicados/resolver unir', porUnir, ([a, b]) => ['coordinacion', 'POST', '/duplicados/resolver', { a, b, decision: 'unir' }]),
      una('POST /duplicados/resolver separar', porSeparar, ([a, b]) => ['coordinacion', 'POST', '/duplicados/resolver', { a, b, decision: 'separar' }]),
      fija('GET /conflictos', 'coordinacion', 'GET', '/conflictos'),
      una('POST /conflictos/:id/resolver', cs, (x) => ['coordinacion', 'POST', `/conflictos/${x.id}/resolver`, { decision: 'aceptar', visto: { pacienteId: x.pacienteId, version: x.versionActual } }]),
      fija('GET /bitacora', 'coordinacion', 'GET', '/bitacora?limite=200'),
      { nombre: 'GET /bitacora?pacienteId', pide: (i: number): Peticion => ['coordinacion', 'GET', `/bitacora?limite=200&pacienteId=${ids[i % ids.length]}`] },
      { nombre: 'GET /pacientes/:id/consentimientos', pide: (i: number): Peticion => ['coordinacion', 'GET', `/pacientes/${ids[i % ids.length]}/consentimientos`] },
      fija('POST /asistente', 'coordinacion', 'POST', '/asistente', { pregunta: '¿Qué pacientes tienen seguimiento vencido?' }),
    ].filter((x) => quiere(x.nombre));
  }

  async function medirRutas(titulo: string, segundos: number, veces = 60) {
    const corrida: (typeof informe.corridas)[number] = { titulo, carga: loadavg().map(r1), espera: espera(), filas: [] };
    informe.corridas.push(corrida);
    console.log(`\n${titulo} · API en ${MEMORIA} MB · carga ${corrida.carga.join(' ')} en ${cpus().length} núcleos · espera ${corrida.espera}`);
    console.log(['ruta'.padEnd(38), 'n', 'p50', 'p95', 'p99', 'cpu API', 'cpu Valkey', 'KB', 'RSS máx MB'].join('\t'));
    for (const ruta of await rutas()) {
      const ms: number[] = [], fallas: Record<string, number> = {}, falla = (k: string) => { fallas[k] = (fallas[k] ?? 0) + 1; };
      let bytes = 0, intentos = 0, murio = '';
      const muertes = informe.muertes;
      adentro('echo 5 > /proc/1/clear_refs'); // el máximo de memoria del proceso empieza de nuevo
      const [a0, v0] = [cpuApi(), await cpuValkey()], fin = performance.now() + segundos * 1000;
      for (let i = 0; i < veces && (i < 3 || performance.now() < fin) && !murio; i++) {
        const p = ruta.pide(i);
        if (!p) break;
        const t = performance.now(), x = await pedir(...p).catch(() => null);
        intentos++;
        if (x?.status === 200) { ms.push(performance.now() - t); bytes = Math.max(bytes, x.texto.length); } else falla(x ? String(x.status) : 'sin respuesta');
        if (x && x.status !== 200) informe.problemas.push(`${titulo}: ${ruta.nombre} contestó ${x.status} ${x.texto.slice(0, 160)}`);
        if (!x) murio = await revivir();
      }
      const fila: Fila = { ruta: ruta.nombre, n: ms.length, fallas, ...(murio ? { murio } : {}) };
      if (intentos && informe.muertes === muertes) { // si murió, el procesador y la memoria son de otro proceso
        fila.cpuApi = r1((cpuApi() - a0) / intentos); fila.cpuValkey = r1((await cpuValkey() - v0) / intentos);
        fila.rssMB = Math.round(Number(/VmHWM:\s+(\d+)/.exec(adentro('cat /proc/1/status'))![1]) / 1024);
      }
      if (ms.length) Object.assign(fila, { p50: r1(cuantil(ms, 0.5)), p95: alto(ms, 0.95), p99: alto(ms, 0.99), kb: Math.round(bytes / 1024) });
      corrida.filas.push(fila);
      console.log([ruta.nombre.padEnd(38), fila.n, fila.p50 ?? '—', fila.p95 ?? '—', fila.p99 ?? '—', fila.cpuApi ?? '—', fila.cpuValkey ?? '—', fila.kb ?? '—', fila.rssMB ?? '—'].join('\t')
        + (intentos ? '' : '\tsin datos en esta base') + (Object.keys(fallas).length ? `\tFALLAS ${JSON.stringify(fallas)}` : '') + (murio ? `\tLA API MURIÓ: ${murio}` : ''));
    }
    return corrida;
  }

  /** Cada teléfono captura una jornada nueva y no para. Lo que no entró se queda en su cola y se vuelve a mandar. */
  function telefonos(cuantos: number) {
    let sigue = true; const ms: number[] = [], t0 = performance.now();
    const tels = Array.from({ length: cuantos }, (_, i) => new Telefono(`tel-${i}`, async (metodo, ruta, cuerpo) => {
      const x = await pedir('medico', metodo, ruta, cuerpo).catch(() => null);
      let datos = null; try { datos = JSON.parse(x!.texto); } catch { /* un 500 contesta con texto */ }
      return { status: x?.status ?? 0, datos };
    }, false));
    const trabajo = Promise.all(tels.map(async (tel, t) => {
      const f = fabrica((Date.now() & 0xfffffff) + t * 7919, 1), en = f.COMUNIDADES[t % f.COMUNIDADES.length];
      while (sigue) {
        while (tel.cola.length < 200) { const p = f.ficha(1, undefined, en); tel.cola.push(f.ev('alta', { paciente: p }), ...f.visita(p, f.FIN, 1, true) as Ev[]); }
        const t1 = performance.now(), x = await tel.subir(200);
        if (x) ms.push(performance.now() - t1); else await dormir(500);
      }
    }));
    trabajo.catch(() => {});
    return async () => {
      sigue = false; await trabajo;
      const s = (performance.now() - t0) / 1000, suma = (k: keyof Telefono['cuenta']) => tels.reduce((n, t) => n + t.cuenta[k], 0);
      const res = { lotes: ms.length, aplicados: suma('aplicado'), porSegundo: r1(suma('aplicado') / s), repetidos: suma('repetido'), conflictos: suma('conflicto'), rechazados: suma('rechazado'), lotesSinRespuesta: suma('sinRespuesta'), ...(ms.length ? { loteP50: Math.round(cuantil(ms, 0.5)), loteP95: alto(ms, 0.95) } : {}) };
      informe.problemas.push(...[...new Set(tels.flatMap((t) => t.definitivos))].map((x) => `teléfonos: rechazo definitivo ${x}`));
      if (!res.aplicados) informe.problemas.push('teléfonos: no se aplicó ningún evento');
      console.log(`teléfonos: ${JSON.stringify(res)}`);
      return res;
    };
  }

  // Valkey atiende uno a la vez: lo que tarde un comando lo esperan todos. SLOWLOG dice cuánto tardó cada uno.
  const NOMBRE_SCRIPT: Record<string, string> = { 9: 'unir', 6: 'evento', 2: 'cerrar o forzar' };
  async function lentos() {
    const filas = await db.call('SLOWLOG', 'GET', '10000') as [number, number, number, string[]][];
    const por = new Map<string, number[]>();
    for (const [, , us, a] of filas) {
      const c = a[0].toLowerCase();
      if (/slowlog|info|config/.test(c)) continue;
      const llave = (a[3] ?? '').replace(/[0-9a-f]{8}-.*/, '…');
      const quien = c.startsWith('eval') ? `script ${a[2] === '5' ? (llave.startsWith('distintas') ? 'separar' : 'pares') : NOMBRE_SCRIPT[a[2]] ?? llave}` : `${c} ${(a[1] ?? '').replace(/[0-9a-f]{8}-.*/, '…').replace(/(comunidad|ap|am):.*/, '$1:…')}`;
      por.set(quien, [...(por.get(quien) ?? []), us / 1000]);
    }
    const res = [...por].sort((a, b) => Math.max(...b[1]) - Math.max(...a[1])).slice(0, 14).map(([que, xs]) => ({ que, veces: xs.length, p50: r1(cuantil(xs, 0.5)), max: r1(Math.max(...xs)) }));
    console.log('\nLo que más detuvo a Valkey (ms), de lo que pasó de 1 ms');
    for (const x of res) console.log([x.que.padEnd(38), x.veces, `p50 ${x.p50}`, `máx ${x.max}`].join('\t'));
    return res;
  }
  /** Reescribir el AOF hace una copia del proceso: cada página que cambia mientras tanto se duplica. */
  async function reescribirAof() {
    if ((await db.config('GET', 'appendonly') as string[])[1] !== 'yes') return { sinAof: true };
    const antes = Number(/^used_memory_rss:(\d+)/m.exec(await db.info('memory'))![1]), t0 = performance.now(), ojo = vigilar(valkey.id, "echo disco $(($(du -sk /data | cut -f1) * 1024));");
    const enCurso = async () => /aof_rewrite_in_progress:1|aof_rewrite_scheduled:1/.test(await db.info('persistence'));
    try {
      await esperar('había otra reescritura del AOF', async () => !(await enCurso()), 300_000);
      await dormir(1000);
      await db.call('BGREWRITEAOF');
      await esperar('no terminó de reescribir el AOF', async () => !(await enCurso()), 900_000, 200);
      await dormir(700);
    } finally { ojo.parar(); }
    const m = ojo.parar(), info = await db.info('persistence');
    if (!/aof_last_bgrewrite_status:ok/.test(info)) informe.problemas.push('la reescritura del AOF falló');
    return { segundos: r1((performance.now() - t0) / 1000), rssAntesMB: Math.round(antes / MB), procesosMaxMB: m.anon, conCacheMaxMB: m.total, discoMaxMB: m.disco, copiadoMB: Math.round(Number(/aof_last_cow_size:(\d+)/.exec(info)?.[1] ?? 0) / MB) };
  }

  const lentoAntes = await db.config('GET', 'slowlog-*') as string[];
  try {
    informe.arranque = await levantar();
    console.log(`arranque: contesta en ${informe.arranque.atiendeMs} ms, lista en ${informe.arranque.listaMs} ms · ${informe.pacientes} pacientes, ${await db.dbsize()} llaves`);
    await entrar();
    await db.config('SET', 'slowlog-log-slower-than', '1000'); await db.config('SET', 'slowlog-max-len', '10000'); await db.call('SLOWLOG', 'RESET');
    const sola = await medirRutas('Sola', SEGUNDOS);
    sola.lentos = await lentos();
    if (!process.argv.includes('--solo')) {
      await db.call('SLOWLOG', 'RESET');
      const n = Number(opcion('telefonos') ?? 20), parar = telefonos(n);
      let corrida: Awaited<ReturnType<typeof medirRutas>> | undefined;
      try {
        await dormir(1000);
        corrida = await medirRutas(`Con ${n} teléfonos subiendo`, SEGUNDOS, 40);
        if (!estado().corre) await revivir();
        corrida.aof = await reescribirAof();
        console.log(`reescribir el AOF con ${n} teléfonos: ${JSON.stringify(corrida.aof)}`);
      } finally { const t = await parar(); if (corrida) corrida.telefonos = t; }
      corrida.lentos = await lentos();
    }
    if (informe.muertes) informe.problemas.push(`la API murió ${informe.muertes} vez o veces con ${MEMORIA} MB`);
  } finally {
    quitar();
    for (let i = 0; i < lentoAntes.length; i += 2) await db.config('SET', lentoAntes[i], lentoAntes[i + 1]);
  }
  return informe;
}

const url = process.env.VALKEY_URL, nombre = opcion('contenedor');
if (!url || !nombre) { console.error('Uso: VALKEY_URL=… pnpm carga:medir --contenedor NOMBRE'); process.exit(2); }
const db = new Valkey(url), carpeta = mkdtempSync(join(tmpdir(), 'rosa-medir-'));
let salida = 1;
try {
  const { clave } = await exigirDePrueba(db, { lista: true }), informe = await medir(db, await contenedorDe(db, nombre), clave, carpeta);
  if (opcion('json')) writeFileSync(opcion('json')!, JSON.stringify(informe, null, 2));
  for (const p of [...new Set(informe.problemas)].slice(0, 20)) console.log(`PROBLEMA ${p}`);
  salida = informe.problemas.length ? 1 : 0;
} catch (e) { console.error(`NO TERMINÓ: ${(e as Error).message}`); } finally { rmSync(carpeta, { recursive: true }); db.disconnect(); }
process.exit(salida);
