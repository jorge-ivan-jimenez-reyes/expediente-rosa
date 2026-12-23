// Prueba de caídas de /api/sync: levanta la API en un proceso aparte, la mata con
// kill -9 a mitad de los envíos y reintenta como el teléfono (mismo lote, mismas llaves,
// hasta que aplicados + repetidos == n). Al final compara Valkey contra lo que se mandó.
//
// Uso:  VALKEY_URL_CAIDAS=redis://127.0.0.1:6379/6 pnpm caidas
//       pnpm caidas --caidas 80 --semilla 7 --api /ruta/a/otra/version/src/index.ts
//
// Borra la base que se le indique: solo acepta la DB 6. Solo mata el proceso que levantó.
//
//       VALKEY_URL=… pnpm caidas --llena --contenedor NOMBRE [--caidas 20]
//   Los desastres sobre la base que llenó carga:generar, sin borrarla: kill -9 a la API y a Valkey, respuestas
//   cortadas a la mitad, memoria llena, y un respaldo restaurado aparte. Mata y vuelve a prender ese contenedor.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { connect, createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Valkey from 'iovalkey';
import { descifrar } from '../src/cifrado';
import { crearUsuario } from '../src/sesion';

const AQUI = dirname(fileURLToPath(import.meta.url));
const COMUNIDAD = 'Caidas';

// Azar con semilla (mulberry32): los datos y los momentos de caída se repiten.
function azar(semilla: number) {
  let s = semilla >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const puertoLibre = () => new Promise<number>((ok) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); });
});

type Evento = { llave: string; tipo: string } & Record<string, unknown>;
type Esperado = { altas: string[]; estudios: { id: string; pacienteId: string; anormal: boolean; laboratorio: boolean }[]; visitas: { id: string; pacienteId: string }[]; corregidas: string[]; chocan: string[]; pares: [string, string][]; llaves: string[] };

export type Resultado = {
  caidas: number; lotes: number; eventos: number; segundos: number;
  perdidos: number; duplicados: number; anormalesSinSeguimiento: number; paresFueraDeLaCola: number;
  sinBitacora: number; bitacoraRepetida: number; tableroMal: number;
};

/** Lo que capturó un teléfono sin señal, y lo que tiene que quedar. `marca` va en todos sus ids. */
function capturar(r: () => number, marca: string, comunidad: string, eventosPorLote: number) {
  const esperado: Esperado = { altas: [], estudios: [], visitas: [], corregidas: [], chocan: [], pares: [], llaves: [] };
  let seq = 0;
  const id = (t: string) => `${t}-${marca}-${String(++seq).padStart(6, '0')}`;
  const silaba = () => 'bcdfglmnprst'[Math.floor(r() * 12)] + 'aeiou'[Math.floor(r() * 5)];
  const palabra = () => silaba() + silaba() + silaba() + silaba();
  const ev = (tipo: string, cuerpo: Record<string, unknown>): Evento => { const llave = id('llave'); esperado.llaves.push(llave); return { llave, tipo, ...cuerpo }; };
  const loteNuevo = () => {
    const eventos: Evento[] = [];
    while (eventos.length < eventosPorLote) {
      // Dos altas de la misma señora: tienen que quedar en la cola de duplicados.
      const persona = { nombre: palabra(), apellidoPaterno: palabra(), apellidoMaterno: palabra(), nacimiento: `19${40 + Math.floor(r() * 50)}-0${1 + Math.floor(r() * 9)}-1${Math.floor(r() * 10)}` };
      const [a, b] = [id('paciente'), id('paciente')];
      const alta = (pid: string) => ev('alta', { paciente: { id: pid, folio: pid, ...persona, comunidad, consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-1', creada: '2026-11-21T10:00:00Z' } });
      eventos.push(alta(a));
      esperado.altas.push(a, b);
      esperado.pares.push([a, b]);
      const visitaId = id('visita');
      eventos.push(ev('visita', { visita: { id: visitaId, pacienteId: a, fecha: '2026-11-21T09:00:00-06:00', comunidad, registradaPor: 'enf-1' } }));
      esperado.visitas.push({ id: visitaId, pacienteId: a });
      for (const [tipo, clasificacion] of [['mastografia', 'BI-RADS 4'], ['mastografia', 'BI-RADS 1'], ['papanicolaou', undefined]] as const) {
        const e = { id: id('estudio'), pacienteId: a, tipo, fecha: '2026-11-21', resultado: 'pendiente', registradoPor: 'med-1', visitaId, ...(clasificacion ? { clasificacion } : {}) };
        eventos.push(ev('estudio', { estudio: e }));
        esperado.estudios.push({ id: e.id, pacienteId: a, anormal: clasificacion === 'BI-RADS 4', laboratorio: tipo === 'papanicolaou' });
        // El mismo estudio con otra nota: uno se guarda y el otro queda completo en un conflicto.
        if (clasificacion === 'BI-RADS 1') { eventos.push(ev('estudio', { estudio: { ...e, nota: `otra ${e.id}` } })); esperado.chocan.push(e.id); }
      }
      // Dos correcciones desde la misma versión: la primera se aplica, la segunda choca.
      for (const autor of ['enf-1', 'enf-2']) eventos.push(ev('actualizacion', { actualizacion: { pacienteId: a, campos: { municipio: `M ${autor}` }, versionBase: 1, autor } }));
      esperado.corregidas.push(a);
      eventos.push(alta(b));
    }
    return eventos;
  };
  return { esperado, loteNuevo };
}

type Conteo = Omit<Resultado, 'caidas' | 'lotes' | 'eventos' | 'segundos'>;
async function contar(db: Valkey, esperado: Esperado, comunidad: string, marca: string): Promise<Conteo> {
  const res: Conteo = { perdidos: 0, duplicados: 0, anormalesSinSeguimiento: 0, paresFueraDeLaCola: 0, sinBitacora: 0, bitacoraRepetida: 0, tableroMal: 0 };
  const seguimiento = new Set(await db.zrange('seguimiento', 0, -1)), laboratorio = new Set(await db.zrange('patologia:pendientes', 0, -1));
  for (const pid of esperado.altas) if (!(await db.hexists(`paciente:${pid}`, 'id')) || !(await db.sismember('pacientes', pid))) res.perdidos++;
  for (const e of esperado.estudios) {
    const veces = (await db.lrange(`paciente:${e.pacienteId}:estudios`, 0, -1)).filter((s) => JSON.parse(s).id === e.id).length;
    if (!veces) res.perdidos++;
    else {
      if (veces > 1) res.duplicados++;
      if (e.anormal && (!seguimiento.has(e.id) || !(await db.exists(`seguimiento:estudio:${e.id}`)))) res.anormalesSinSeguimiento++;
      if (e.laboratorio && !laboratorio.has(e.id)) res.perdidos++;
    }
  }
  for (const v of esperado.visitas) if (!(await db.exists(`visita:${v.id}`)) || (await db.zscore(`paciente:${v.pacienteId}:visitas`, v.id)) == null) res.perdidos++;
  const choques = new Map<string, number>();
  const propuestos = new Map<string, number>();
  for (const c of await db.zrange('conflictos', 0, -1)) {
    const { tipo, entidad = '', propuesto = '' } = await db.hgetall(`conflicto:${c}`);
    if (tipo === 'estudio') { if (JSON.parse(descifrar(propuesto)).nota === `otra ${entidad}`) propuestos.set(entidad, (propuestos.get(entidad) ?? 0) + 1); continue; }
    const p = (await db.hget(`conflicto:${c}`, 'pacienteId'))!; choques.set(p, (choques.get(p) ?? 0) + 1);
  }
  for (const e of esperado.chocan) { const n = propuestos.get(e) ?? 0; if (n < 1) res.perdidos++; if (n > 1) res.duplicados++; }
  for (const pid of esperado.corregidas) {
    const version = Number(await db.hget(`paciente:${pid}`, 'version') ?? 0), n = choques.get(pid) ?? 0;
    if (version < 2) res.perdidos++;
    if (n < 1) res.perdidos++;
    if (version > 2 || n > 1) res.duplicados++;
  }
  for (const [a, b] of esperado.pares) if ((await db.zscore('duplicados', `duplicado:${[a, b].sort().join('|')}`)) == null) res.paresFueraDeLaCola++;
  const enBitacora = new Map<string, number>();
  for (const [, c] of (await db.xrange('eventos', '-', '+')) as [string, string[]][]) { const l = c[c.indexOf('llave') + 1]; enBitacora.set(l, (enBitacora.get(l) ?? 0) + 1); }
  for (const l of esperado.llaves) { const n = enBitacora.get(l) ?? 0; if (!n) res.sinBitacora++; else if (n > 1) res.bitacoraRepetida++; }
  const tablero = { altas: 0, estudios: 0, duplicados: 0 };
  for (const k of await db.keys(`jornada:${comunidad.toLowerCase()}:*`)) for (const c of Object.keys(tablero) as (keyof typeof tablero)[]) tablero[c] += Number(await db.hget(k, c) ?? 0);
  res.tableroMal = Math.abs(tablero.altas - esperado.altas.length) + Math.abs(tablero.estudios - esperado.estudios.length) + Math.abs(tablero.duplicados - (await db.zrange('duplicados', 0, -1)).filter((k) => k.includes(`-${marca}-`)).length);
  return res;
}

export async function correrCaidas(o: { url: string; caidas?: number; semilla?: number; entrada?: string; eventosPorLote?: number }): Promise<Resultado> {
  if (!/^rediss?:\/\/[^/?#]+\/6$/.test(o.url)) throw new Error('La prueba de caídas borra su base: usa la DB 6 (…/6).');
  const { caidas = 50, semilla = 1, entrada = resolve(AQUI, '../src/index.ts'), eventosPorLote = 100 } = o;
  const r = azar(semilla);
  const inicio = performance.now();
  const db = new Valkey(o.url);
  await db.flushdb();
  const cuenta = { usuario: 'caidas', contrasena: randomUUID() };
  await crearUsuario(db, { login: cuenta.usuario, rol: 'coordinacion', nombre: 'Prueba de caídas', contrasena: cuenta.contrasena });
  const puerto = await puertoLibre();
  const base = `http://127.0.0.1:${puerto}/api`;

  // --- La API, en su propio proceso
  let api: ChildProcess;
  const levantar = async () => {
    api = spawn(process.execPath, ['--import', 'tsx', entrada], {
      cwd: resolve(AQUI, '..'), stdio: 'ignore',
      env: { ...process.env, NODE_ENV: 'development', PORT: String(puerto), VALKEY_URL: o.url, ASISTENTE_BIN: '/no-existe' },
    });
    for (let i = 0; i < 400; i++) {
      if (api.exitCode !== null) throw new Error(`la API no arrancó (código ${api.exitCode})`);
      if (await fetch(`${base}/salud`).then((x) => x.ok, () => false)) return;
      await new Promise((ok) => setTimeout(ok, 25));
    }
    throw new Error('la API no respondió en 10 s');
  };
  const matar = () => new Promise<void>((ok) => { if (api.exitCode !== null || api.signalCode) return ok(); api.once('exit', () => ok()); process.kill(api.pid!, 'SIGKILL'); });

  const { esperado, loteNuevo } = capturar(r, `${semilla}`, COMUNIDAD, eventosPorLote);

  // --- Enviar y matar
  let hechas = 0, lotes = 0, duracion = 150, sinCuenta = false;
  await levantar();
  const sesion = await fetch(`${base}/sesion`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuenta) });
  if (!sesion.ok) { await matar(); throw new Error(`no se pudo entrar (${sesion.status})`); }
  const { token } = await sesion.json() as { token: string };
  try {
    while (hechas < caidas) {
      const eventos = loteNuevo();
      const cuerpo = JSON.stringify({ dispositivo: 'tel-caidas', eventos });
      lotes++;
      for (let intento = 0; ; intento++) {
        const t0 = performance.now();
        let llego = false;
        const envio = fetch(`${base}/sync`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: cuerpo })
          .then(async (x) => { if (x.status === 401) sinCuenta = true; const j = x.ok ? await x.json() as { aplicados: number; repetidos: number } : null; llego = true; return j; }, () => null);
        // Uno de cada cuatro intentos se deja vivir, para medir cuánto tarda un lote.
        if (hechas < caidas && r() < 0.75) {
          await new Promise((ok) => setTimeout(ok, r() * duracion));
          if (!llego) hechas++;
          await matar();
          await levantar();
        }
        const j = await envio;
        if (sinCuenta) throw new Error('la cuenta de la prueba desapareció: ¿otra prueba está usando la DB 6?');
        if (j && j.aplicados + j.repetidos === eventos.length) {
          if (!intento) duracion = Math.max(20, performance.now() - t0);
          break; // el teléfono borra su cola
        }
      }
    }
  } finally { await matar(); }

  const res: Resultado = { caidas: hechas, lotes, eventos: esperado.llaves.length, segundos: 0, ...await contar(db, esperado, COMUNIDAD, `${semilla}`) };
  await db.flushdb();
  await db.quit();
  res.segundos = Math.round((performance.now() - inicio) / 100) / 10;
  return res;
}

// --- Con la base llena ---------------------------------------------------------
const dormir = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const docker = (...a: string[]) => execFileSync('docker', a, { encoding: 'utf8', maxBuffer: 1 << 28 }).trim();

/** Deja pasar todo entre el teléfono y la API, y a veces corta cuando ya viene la respuesta: el lote quedó y nadie lo supo. */
async function redMala(destino: number, r: () => number) {
  let cortes = 0, mala = true;
  const s = createServer((cliente) => {
    const api = connect(destino, '127.0.0.1'), cortar = mala && r() < 0.3;
    cliente.on('error', () => api.destroy()).on('close', () => api.destroy());
    api.on('error', () => cliente.destroy()).on('close', () => cliente.destroy());
    cliente.pipe(api);
    api.on('data', (d) => { if (!cortar) { cliente.write(d); return; } cortes++; cliente.write(d.subarray(0, 40)); setTimeout(() => cliente.destroy(), 5); });
  });
  const puerto = await puertoLibre();
  await new Promise<void>((ok) => s.listen(puerto, '127.0.0.1', ok));
  return { puerto, cortes: () => cortes, arreglar: () => { mala = false; }, cerrar: () => s.close() };
}

export async function correrLlena(o: { url: string; contenedor: string; caidas?: number; semilla?: number; entrada?: string }) {
  const { url, contenedor, caidas = 20, semilla = Date.now() % 1e6, entrada = resolve(AQUI, '../src/index.ts') } = o;
  const { CLAVE_CARGA, CONTRASENA_CARGA } = await import('./generar');
  process.env.CLAVE_DATOS = CLAVE_CARGA;
  const db = new Valkey(url, { maxRetriesPerRequest: null });
  db.on('error', () => {}); // lo matamos a propósito
  // Mata un Valkey: solo el de una base que llenó carga:generar.
  if (!(await db.exists('usuario:carga-coord'))) throw new Error('esta base no la llenó carga:generar');
  const r = azar(semilla), puerto = await puertoLibre(), modo = (await db.config('GET', 'appendfsync') as string[])[1];
  let api: ChildProcess, salida = '';
  const levantar = async (base = url) => {
    salida = '';
    api = spawn(process.execPath, ['--max-old-space-size=256', '--import', 'tsx', entrada], {
      cwd: resolve(AQUI, '..'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_ENV: 'development', PORT: String(puerto), VALKEY_URL: base, ORGANIZACION: 'ejemplo', ASISTENTE_BIN: '/no-existe', NODE_OPTIONS: '' },
    });
    for (const x of [api.stdout!, api.stderr!]) x.on('data', (d) => { salida = (salida + d).slice(-4000); });
    for (let i = 0; i < 1200; i++) {
      if (await fetch(`http://127.0.0.1:${puerto}/api/salud`).then((x) => x.ok, () => false)) return;
      if (api.exitCode !== null) throw new Error(`la API no arrancó:\n${salida}`);
      await dormir(50);
    }
    throw new Error(`la API no respondió en 60 s:\n${salida}`);
  };
  const matar = () => new Promise<void>((ok) => { if (api.exitCode !== null || api.signalCode) return ok(); api.once('exit', () => ok()); process.kill(api.pid!, 'SIGKILL'); });
  let token = '';
  const entrar = async () => { token = (await (await fetch(`http://127.0.0.1:${puerto}/api/sesion`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'carga-coord', contrasena: CONTRASENA_CARGA }) })).json() as { token: string }).token; };
  const pedir = async (p: number, ruta: string, cuerpo: string) => {
    const x = await fetch(`http://127.0.0.1:${p}/api${ruta}`, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close', authorization: `Bearer ${token}` }, body: cuerpo, signal: AbortSignal.timeout(60_000) }).catch(() => null);
    const texto = await x?.text().catch(() => undefined); // cortada a la mitad: como si no hubiera contestado
    let datos: { aplicados: number; repetidos: number } | null = null;
    try { datos = JSON.parse(texto!); } catch { /* un 500 contesta con texto */ }
    return { status: texto === undefined || (x!.ok && !datos) ? 0 : x!.status, datos };
  };
  const guardado = (x: Awaited<ReturnType<typeof pedir>>, n: number) => x.status === 200 && x.datos!.aplicados + x.datos!.repetidos === n;
  const mandar = async (p: number, eventos: Evento[]) => { while (!guardado(await pedir(p, '/sync', JSON.stringify({ dispositivo: 'tel-llena', eventos })), eventos.length)) await dormir(200); };
  const informe: Record<string, unknown> = { semilla, appendfsync: modo, pacientes: await db.scard('pacientes') };

  await levantar(); await entrar();
  const red = await redMala(puerto, r);
  try {
    // 1. Caídas de la API y de Valkey, por turnos, mientras entran lotes, uniones y resolución de conflictos.
    let sigue = true, lotes = 0;
    const telefonos = Array.from({ length: 4 }, (_, t) => ({ marca: `${semilla}${t}`, ...capturar(azar(semilla + t), `${semilla}${t}`, `Llena ${semilla}`, 100) }));
    const pares = (await db.zrandmember('duplicados', 40) as unknown as string[]), fotoPar = async (k: string) => {
      const [a, b] = await db.hmget(k, 'a', 'b') as string[], est = async (id: string) => (await db.lrange(`paciente:${id}:estudios`, 0, -1)).map((x) => JSON.parse(x).id as string);
      return { k, a, b, de: { a: await est(a), b: await est(b) } };
    };
    const uniones = await Promise.all(pares.map(fotoPar)), hechas = new Set<string>();
    const conflictos = await db.zrandmember('conflictos', 40) as unknown as string[], resueltos = new Set<string>();
    const trabajo = Promise.all([
      ...telefonos.map(async (t) => { while (sigue) { await mandar(red.puerto, t.loteNuevo()); lotes++; } }),
      (async () => { for (const u of uniones) { for (;;) { const { status } = await pedir(red.puerto, '/duplicados/resolver', JSON.stringify({ a: u.a, b: u.b, decision: 'unir' })); if (status === 200 || (status >= 400 && status < 500)) { if (status === 200) hechas.add(u.k); break; } await dormir(200); } if (!sigue) break; } })(),
      (async () => { for (const id of conflictos) { for (;;) { const { status } = await pedir(red.puerto, `/conflictos/${id}/resolver`, JSON.stringify({ decision: 'rechazar' })); if (status === 200 || (status >= 400 && status < 500)) { resueltos.add(id); break; } await dormir(200); } if (!sigue) break; } })(),
    ]);
    const deValkey: number[] = [];
    for (let i = 0; i < caidas; i++) {
      await dormir(200 + r() * 1500);
      if (i % 2) {
        docker('kill', '-s', 'KILL', contenedor); docker('start', contenedor);
        const t0 = performance.now(); while (await db.call('PING').then((x) => x !== 'PONG', () => true)) await dormir(20);
        deValkey.push(Math.round(performance.now() - t0));
      }
      if (!(i % 2) || api!.exitCode !== null) { await matar(); await levantar(); }
    }
    sigue = false; red.arreglar(); await trabajo;
    const cuentas: Record<string, number> = {};
    for (const t of telefonos) for (const [k, n] of Object.entries(await contar(db, { ...t.esperado, llaves: t.esperado.llaves }, `Llena ${semilla}`, t.marca))) if (k !== 'tableroMal') cuentas[k] = (cuentas[k] ?? 0) + n;
    let unionesAMedias = 0;
    for (const u of uniones) {
      const [unida, enCola, a, b] = [await db.hget(`paciente:${u.b}`, 'fusionadaEn') === u.a, await db.zscore('duplicados', u.k) !== null, (await fotoPar(u.k)).k && (await db.lrange(`paciente:${u.a}:estudios`, 0, -1)).map((x) => JSON.parse(x).id), (await db.lrange(`paciente:${u.b}:estudios`, 0, -1)).map((x) => JSON.parse(x).id)];
      const junta = [...u.de.a, ...u.de.b].sort().join(), completa = unida && !enCola && (a as string[]).slice().sort().join() === junta && !b.length;
      if (hechas.has(u.k) ? !completa : unida && !completa) unionesAMedias++;
    }
    let conflictosVivos = 0; for (const id of resueltos) if (await db.zscore('conflictos', id) !== null) conflictosVivos++;
    informe.caidas = { api: Math.ceil(caidas / 2), valkey: deValkey.length, cortesDeRed: red.cortes(), lotes, eventos: telefonos.reduce((n, t) => n + t.esperado.llaves.length, 0), uniones: hechas.size, conflictos: resueltos.size, valkeyVuelveMs: deValkey, malas: { ...cuentas, unionesAMedias, conflictosVivos } };

    // 2. Memoria llena: se rechaza sin guardar nada a medias, se puede leer, y al haber lugar entra todo una vez.
    const tope = (await db.config('GET', 'maxmemory') as string[])[1], lleno = capturar(azar(semilla + 9), `${semilla}9`, `Memoria ${semilla}`, 100);
    await db.config('SET', 'maxmemory', String(Number(/used_memory:(\d+)/.exec(await db.info('memory'))![1]) - 1024));
    const lote = lleno.loteNuevo(), cola = await db.xlen('eventos');
    const rechazo = await pedir(puerto, '/sync', JSON.stringify({ dispositivo: 'tel-llena', eventos: lote }));
    const lectura = (await fetch(`http://127.0.0.1:${puerto}/api/estadisticas`, { headers: { authorization: `Bearer ${token}` } })).status;
    const quedo = { estado: rechazo.status, confirmados: rechazo.datos?.aplicados ?? 0, renglones: await db.xlen('eventos') - cola, lectura };
    await db.config('SET', 'maxmemory', tope);
    await mandar(puerto, lote);
    informe.memoriaLlena = { ...quedo, malas: await contar(db, lleno.esperado, `Memoria ${semilla}`, `${semilla}9`) };

    // 3. Respaldo con la API recibiendo; se restaura aparte y el teléfono reenvía lo que el respaldo no tenía.
    const antes = capturar(azar(semilla + 7), `${semilla}7`, `Respaldo ${semilla}`, 100), despues = capturar(azar(semilla + 8), `${semilla}8`, `Respaldo ${semilla}b`, 100), nuevos: Evento[][] = [];
    for (let i = 0; i < 3; i++) await mandar(puerto, antes.loteNuevo());
    let t0 = performance.now();
    docker('exec', contenedor, 'sh', '-c', 'mkdir -p /data/restaurada && valkey-cli --rdb /data/restaurada/dump.rdb >/dev/null');
    const respaldoS = (performance.now() - t0) / 1000, mb = Number(docker('exec', contenedor, 'stat', '-c', '%s', '/data/restaurada/dump.rdb')) / 1048576;
    for (let i = 0; i < 3; i++) { nuevos.push(despues.loteNuevo()); await mandar(puerto, nuevos[i]); }
    await matar();
    const otroPuerto = await puertoLibre(), otra = `${contenedor}-restaurada`, imagen = docker('inspect', contenedor, '--format', '{{.Config.Image}}');
    t0 = performance.now();
    docker('run', '-d', '--rm', '--name', otra, '--volumes-from', contenedor, '-p', `127.0.0.1:${otroPuerto}:6379`, imagen, 'valkey-server', '--dir', '/data/restaurada', '--save', '', '--appendonly', 'no');
    try {
      const copia = new Valkey(`redis://127.0.0.1:${otroPuerto}`, { maxRetriesPerRequest: null }); copia.on('error', () => {});
      while (await copia.call('PING').then((x) => x !== 'PONG', () => true)) await dormir(50);
      await levantar(copia.options.port ? `redis://127.0.0.1:${otroPuerto}` : '');
      const restaurarS = (performance.now() - t0) / 1000, faltaban = (await contar(copia, despues.esperado, `Respaldo ${semilla}b`, `${semilla}8`)).perdidos;
      await copia.set('epoca', randomUUID()); await entrar();
      for (const x of nuevos) await mandar(puerto, x);
      informe.respaldo = { segundos: +respaldoS.toFixed(1), mb: Math.round(mb), restaurarYArrancarS: +restaurarS.toFixed(1), faltabanAlRestaurar: faltaban, malasDeAntes: await contar(copia, antes.esperado, `Respaldo ${semilla}`, `${semilla}7`), malasDeDespues: await contar(copia, despues.esperado, `Respaldo ${semilla}b`, `${semilla}8`) };
      copia.disconnect();
    } finally { docker('stop', '-t', '1', otra); docker('exec', contenedor, 'rm', '-r', '/data/restaurada'); }
  } finally { red.cerrar(); await matar(); db.disconnect(); }
  return informe;
}

/** Los conteos que tienen que quedar en cero. */
export const fallas = ({ caidas: _c, lotes: _l, eventos: _e, segundos: _s, ...f }: Resultado) => f;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? undefined : process.argv[i + 1]; };
  if (process.argv.includes('--llena')) {
    if (!process.env.VALKEY_URL || !arg('contenedor')) { console.error('Uso: VALKEY_URL=… pnpm caidas --llena --contenedor NOMBRE'); process.exit(2); }
    const x = await correrLlena({ url: process.env.VALKEY_URL, contenedor: arg('contenedor')!, caidas: Number(arg('caidas') ?? 20), semilla: arg('semilla') ? Number(arg('semilla')) : undefined, entrada: arg('api') && resolve(arg('api')!) });
    console.log(JSON.stringify(x, null, 2));
    process.exit(/"(perdidos|duplicados|anormalesSinSeguimiento|paresFueraDeLaCola|sinBitacora|bitacoraRepetida|unionesAMedias|conflictosVivos)": [1-9]/.test(JSON.stringify(x, null, 2)) ? 1 : 0);
  }
  const semilla = Number(arg('semilla') ?? 1);
  const res = await correrCaidas({ url: process.env.VALKEY_URL_CAIDAS ?? 'redis://localhost:6379/6', caidas: Number(arg('caidas') ?? 50), semilla, entrada: arg('api') && resolve(arg('api')!) });
  console.log(JSON.stringify({ semilla, ...res }, null, 2));
  process.exit(Object.values(fallas(res)).some((n) => n > 0) ? 1 : 0);
}
