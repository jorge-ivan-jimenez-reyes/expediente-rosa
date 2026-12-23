// Cuánto tarda cada ruta que usa una persona, sola y con teléfonos subiendo lotes a la vez, sobre la base
// que dejó `pnpm carga:generar`. También cuánto detiene a los demás el script más lento de Valkey.
//
//   VALKEY_URL=redis://127.0.0.1:6418 pnpm carga:medir [--telefonos 20] [--solo] [--rutas resumen,buscar] [--memoria 256] [--segundos 12] [--api otra/src/index.ts]
//
// Con la máquina ocupada una latencia no dice nada. Por eso cada corrida anota la carga y `espera` (cuánto más
// de lo debido tarda un cálculo fijo: 1 es una máquina libre), y cada ruta, el procesador que gastó, que no
// depende de los vecinos. Escribe en la base: pares, conflictos y resultados se van resolviendo.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { cpus, loadavg } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as dormir } from 'node:timers/promises';
import Valkey from 'iovalkey';
import { CLAVE_CARGA, CONTRASENA_CARGA, CUENTAS, fabrica, type Ev } from './generar';

const AQUI = dirname(fileURLToPath(import.meta.url));
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? undefined : process.argv[i + 1]; };
const URL_BASE = process.env.VALKEY_URL, PUERTO = Number(process.env.PORT ?? 8818), API = `http://127.0.0.1:${PUERTO}/api`;
if (!URL_BASE) { console.error('Falta VALKEY_URL: la base que llenó `pnpm carga:generar`.'); process.exit(2); }
const HEAP = Number(arg('memoria') ?? 256); // MB de Node: lo que le toca en un contenedor de 512
const SEGUNDOS = Number(arg('segundos') ?? 12); // lo más que se le dedica a cada ruta
const db = new Valkey(URL_BASE);

const cuantil = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(xs.length * q) - 1)];
const r1 = (n: number) => Math.round(n * 10) / 10;

/** Reloj contra procesador en un cálculo fijo: 1 = nadie estorba; 3 = se tardó el triple por esperar turno. */
function espera() {
  const t0 = performance.now(), c0 = process.cpuUsage();
  let x = 0; for (let i = 0; i < 3e8; i++) x = (x + i) | 0;
  const { user, system } = process.cpuUsage(c0);
  return r1((performance.now() - t0) / ((user + system) / 1000) + (x & 0));
}

// --- La API en su propio proceso, con la memoria que tendría en el contenedor de 512 MB
let api: ChildProcess, salida = '';
async function levantar() {
  const t0 = performance.now();
  salida = '';
  api = spawn(process.execPath, [`--max-old-space-size=${HEAP}`, '--import', 'tsx', arg('api') ? resolve(arg('api')!) : resolve(AQUI, '../src/index.ts')], {
    cwd: resolve(AQUI, '..'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'development', PORT: String(PUERTO), CLAVE_DATOS: CLAVE_CARGA, ORGANIZACION: 'ejemplo', ASISTENTE_BIN: '/no-existe', NODE_OPTIONS: '' },
  });
  for (const s of [api.stdout!, api.stderr!]) s.on('data', (d) => { salida = (salida + d).slice(-20000); });
  let atiende = 0;
  while (!/\[busqueda\] motor/.test(salida)) {
    if (api.exitCode !== null || /\[preparar\]/.test(salida)) throw new Error(`la API no arrancó:\n${salida.slice(-1500)}`);
    if (!atiende && await fetch(`${API}/salud`).then((x) => x.ok, () => false)) atiende = performance.now() - t0;
    await dormir(50);
  }
  return { atiendeMs: Math.round(atiende || performance.now() - t0), listaMs: Math.round(performance.now() - t0) };
}
/** Milisegundos de procesador que lleva la API. */
function cpuApi() {
  const partes = execFileSync('ps', ['-o', 'time=', '-p', String(api.pid)]).toString().trim().split(':').map(Number);
  return partes.reduce((n, x) => n * 60 + x, 0) * 1000;
}
const cpuValkey = async () => { const t = await db.info('cpu'); return (Number(/used_cpu_user:([\d.]+)/.exec(t)![1]) + Number(/used_cpu_sys:([\d.]+)/.exec(t)![1])) * 1000; };

const tokens: Record<string, string> = {};
async function pedir(rol: string, metodo: string, ruta: string, cuerpo?: unknown) {
  const x = await fetch(API + ruta, { method: metodo, headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[rol]}` }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  return { status: x.status, texto: await x.text() };
}

type Peticion = [rol: string, metodo: string, ruta: string, cuerpo?: unknown];
type Ruta = { nombre: string; pide: (i: number) => Peticion | undefined };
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
  const pares = await Promise.all((await db.zrandmember('duplicados', 120) as unknown as string[]).map((k) => db.hmget(k, 'a', 'b')));
  const conflictos = await db.zrandmember('conflictos', 60) as unknown as string[];
  const porLeer = await db.zrandmember('patologia:pendientes', 80) as unknown as string[], porAtender = await db.zrandmember('seguimiento', 80) as unknown as string[];
  const nombres = Array.from({ length: 60 }, () => f.persona() as Record<string, string>);
  const lista = (nombre: string, ...p: Peticion): Ruta => ({ nombre, pide: () => p });
  return [
    lista('GET /sesion', 'coordinacion', 'GET', '/sesion'),
    { nombre: 'GET /pacientes/:id', pide: (i) => ['medico', 'GET', `/pacientes/${ids[i % ids.length]}`] },
    { nombre: 'GET /buscar (Hernández)', pide: (i) => ['enfermeria', 'GET', `/buscar?${new URLSearchParams({ nombre: ['María', 'Rosa', 'Juana'][i % 3], apellidoPaterno: 'Hernández', apellidoMaterno: ['García', 'López'][i % 2], edad: '52' })}`] },
    { nombre: 'GET /buscar', pide: (i) => ['enfermeria', 'GET', `/buscar?${new URLSearchParams({ ...nombres[i % nombres.length], edad: '47' })}`] },
    lista(`GET /pacientes?comunidad (${comunidades[0][1]})`, 'enfermeria', 'GET', `/pacientes?comunidad=${grande}`),
    lista(`GET /pacientes?comunidad (${comunidades[comunidades.length >> 1][1]})`, 'enfermeria', 'GET', `/pacientes?comunidad=${media}`),
    lista('GET /pacientes (todas)', 'coordinacion', 'GET', '/pacientes'),
    lista('GET /decisiones desde cero', 'enfermeria', 'GET', '/decisiones'),
    lista('GET /jornadas', 'enfermeria', 'GET', '/jornadas'),
    lista('GET /jornada/:comunidad', 'enfermeria', 'GET', `/jornada/${media}`),
    lista('GET /seguimiento (enfermería)', 'enfermeria', 'GET', '/seguimiento'),
    lista('GET /seguimiento (médico)', 'medico', 'GET', '/seguimiento'),
    lista('GET /seguimiento/incompletos', 'medico', 'GET', '/seguimiento/incompletos'),
    { nombre: 'POST /seguimiento/:id/atendido', pide: (i) => porAtender[i] ? ['medico', 'POST', `/seguimiento/${porAtender[i]}/atendido`, {}] : undefined },
    lista('GET /patologia', 'patologia', 'GET', '/patologia'),
    { nombre: 'POST /estudios/:id/interpretacion', pide: (i) => porLeer[i] ? ['patologia', 'POST', `/estudios/${porLeer[i]}/interpretacion`, { resultado: 'normal', clasificacion: 'Negativa' }] : undefined },
    { nombre: 'POST /estudios/:id/avisado', pide: (i) => porLeer[i] ? ['enfermeria', 'POST', `/estudios/${porLeer[i]}/avisado`, {}] : undefined },
    lista('GET /resumen', 'coordinacion', 'GET', '/resumen'),
    lista('GET /resumen?comunidad', 'coordinacion', 'GET', `/resumen?comunidad=${media}`),
    lista('GET /estadisticas', 'coordinacion', 'GET', '/estadisticas'),
    lista('GET /duplicados', 'coordinacion', 'GET', '/duplicados'),
    { nombre: 'POST /duplicados/resolver unir', pide: (i) => pares[i] && i < 60 ? ['coordinacion', 'POST', '/duplicados/resolver', { a: pares[i][0], b: pares[i][1], decision: 'unir' }] : undefined },
    { nombre: 'POST /duplicados/resolver separar', pide: (i) => pares[i + 60] ? ['coordinacion', 'POST', '/duplicados/resolver', { a: pares[i + 60][0], b: pares[i + 60][1], decision: 'separar' }] : undefined },
    lista('GET /conflictos', 'coordinacion', 'GET', '/conflictos'),
    { nombre: 'POST /conflictos/:id/resolver', pide: (i) => conflictos[i] ? ['coordinacion', 'POST', `/conflictos/${conflictos[i]}/resolver`, { decision: 'aceptar' }] : undefined },
    lista('GET /bitacora', 'coordinacion', 'GET', '/bitacora?limite=200'),
    { nombre: 'GET /bitacora?pacienteId', pide: (i) => ['coordinacion', 'GET', `/bitacora?limite=200&pacienteId=${ids[i % ids.length]}`] },
    { nombre: 'GET /pacientes/:id/consentimientos', pide: (i) => ['coordinacion', 'GET', `/pacientes/${ids[i % ids.length]}/consentimientos`] },
    lista('POST /asistente', 'coordinacion', 'POST', '/asistente', { pregunta: '¿Qué pacientes tienen seguimiento vencido?' }),
  ].filter((x) => !arg('rutas') || arg('rutas')!.split(',').some((q) => x.nombre.includes(q)));
}

async function medirRutas(titulo: string, segundos: number, veces = 60) {
  console.log(`\n${titulo} · carga ${loadavg().map(r1).join(' ')} en ${cpus().length} núcleos · espera ${espera()}`);
  console.log(['ruta'.padEnd(38), 'n', 'p50', 'p95', 'p99', 'cpu API', 'cpu Valkey', 'KB'].join('\t'));
  for (const ruta of await rutas()) {
    const ms: number[] = [], malas = new Set<number>(); let bytes = 0;
    const fin = performance.now() + segundos * 1000, [a0, v0] = [cpuApi(), await cpuValkey()];
    for (let i = 0; i < veces && (i < 3 || performance.now() < fin); i++) {
      const p = ruta.pide(i);
      if (!p) break;
      const t = performance.now();
      const x = await pedir(...p).catch(() => ({ status: 0, texto: '' }));
      ms.push(performance.now() - t); bytes = Math.max(bytes, x.texto.length);
      if (x.status >= 400 || !x.status) malas.add(x.status);
      if (api.exitCode !== null || api.signalCode) { console.log(`${ruta.nombre}: LA API MURIÓ. ${/heap out of memory/.test(salida) ? `Se quedó sin memoria (${HEAP} MB).` : salida.slice(-300)}`); await levantar(); await entrar(); break; }
    }
    if (!ms.length) { console.log(`${ruta.nombre.padEnd(38)}\tsin datos`); continue; }
    const n = ms.length, a = (cpuApi() - a0) / n, v = (await cpuValkey() - v0) / n;
    console.log([ruta.nombre.padEnd(38), n, ...[0.5, 0.95, 0.99].map((q) => r1(cuantil(ms, q))), r1(a), r1(v), Math.round(bytes / 1024)].join('\t') + (malas.size ? `\terrores ${[...malas]}` : ''));
  }
}

async function entrar() {
  for (const c of CUENTAS) {
    const x = await fetch(`${API}/sesion`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: c.login, contrasena: CONTRASENA_CARGA }) });
    if (!x.ok) throw new Error(`no se pudo entrar (${x.status}): ¿esta base la llenó carga:generar?`);
    tokens[c.rol] = (await x.json() as { token: string }).token;
  }
}

/** Cada teléfono sube, sin parar, lotes de 200 eventos de una jornada nueva. */
function telefonos(cuantos: number) {
  let sigue = true; const ms: number[] = []; let eventos = 0, fallas = 0;
  const trabajo = Promise.all(Array.from({ length: cuantos }, async (_, t) => {
    const f = fabrica((Date.now() & 0xfffffff) + t * 7919, 1), en = f.COMUNIDADES[t % f.COMUNIDADES.length];
    while (sigue) {
      const lote: Ev[] = [];
      while (lote.length < 200) { const p = f.ficha(1, undefined, en); lote.push(f.ev('alta', { paciente: p }), ...f.visita(p, f.FIN, 1, true)); }
      const t0 = performance.now(), x = await pedir('medico', 'POST', '/sync', { protocolo: 1, dispositivo: `tel-${t}`, eventos: lote.slice(0, 200) }).catch(() => ({ status: 0 }));
      if (x.status === 200) { ms.push(performance.now() - t0); eventos += 200; } else { fallas++; await dormir(500); }
    }
  }));
  return async () => {
    sigue = false; await trabajo;
    console.log(`teléfonos: ${ms.length} lotes de 200 (${eventos} eventos, ${fallas} sin contestar) · lote p50 ${Math.round(cuantil(ms, 0.5) ?? 0)} ms, p95 ${Math.round(cuantil(ms, 0.95) ?? 0)} ms`);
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
  console.log('\nLo que más detuvo a Valkey (ms), de lo que pasó de 1 ms');
  for (const [q, xs] of [...por].sort((a, b) => Math.max(...b[1]) - Math.max(...a[1])).slice(0, 14)) console.log([q.padEnd(38), xs.length, `p50 ${r1(cuantil(xs, 0.5))}`, `máx ${r1(Math.max(...xs))}`].join('\t'));
}

const arranque = await levantar();
console.log(`arranque: contesta en ${arranque.atiendeMs} ms, lista en ${arranque.listaMs} ms · ${await db.scard('pacientes')} pacientes, ${await db.dbsize()} llaves`);
try {
  await entrar();
  await db.config('SET', 'slowlog-log-slower-than', '1000'); await db.config('SET', 'slowlog-max-len', '10000'); await db.call('SLOWLOG', 'RESET');
  await medirRutas('Sola', SEGUNDOS);
  await lentos();
  if (!process.argv.includes('--solo')) {
    await db.call('SLOWLOG', 'RESET');
    const n = Number(arg('telefonos') ?? 20), parar = telefonos(n);
    await dormir(1000);
    await medirRutas(`Con ${n} teléfonos subiendo`, SEGUNDOS, 40);
    await parar();
    await lentos();
  }
} finally { if (api! && api.exitCode === null) { api.kill('SIGTERM'); } await db.quit(); }
