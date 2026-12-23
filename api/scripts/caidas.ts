// Prueba de caídas de /api/sync: levanta la API en un proceso aparte, la mata con
// kill -9 a mitad de los envíos y reintenta como el teléfono (mismo lote, mismas llaves,
// hasta que aplicados + repetidos == n). Al final compara Valkey contra lo que se mandó.
//
// Uso:  VALKEY_URL_CAIDAS=redis://127.0.0.1:6379/6 pnpm caidas
//       pnpm caidas --caidas 80 --semilla 7 --api /ruta/a/otra/version/src/index.ts
//
// Borra la base que se le indique: solo acepta la DB 6. Solo mata el proceso que levantó.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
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

  // --- Lo que capturó un teléfono sin señal
  const esperado: Esperado = { altas: [], estudios: [], visitas: [], corregidas: [], chocan: [], pares: [], llaves: [] };
  let seq = 0;
  const id = (t: string) => `${t}-${semilla}-${String(++seq).padStart(6, '0')}`;
  const silaba = () => 'bcdfglmnprst'[Math.floor(r() * 12)] + 'aeiou'[Math.floor(r() * 5)];
  const palabra = () => silaba() + silaba() + silaba() + silaba();
  const ev = (tipo: string, cuerpo: Record<string, unknown>): Evento => { const llave = id('llave'); esperado.llaves.push(llave); return { llave, tipo, ...cuerpo }; };
  const loteNuevo = () => {
    const eventos: Evento[] = [];
    while (eventos.length < eventosPorLote) {
      // Dos altas de la misma señora: tienen que quedar en la cola de duplicados.
      const persona = { nombre: palabra(), apellidoPaterno: palabra(), apellidoMaterno: palabra(), nacimiento: `19${40 + Math.floor(r() * 50)}-0${1 + Math.floor(r() * 9)}-1${Math.floor(r() * 10)}` };
      const [a, b] = [id('paciente'), id('paciente')];
      const alta = (pid: string) => ev('alta', { paciente: { id: pid, folio: pid, ...persona, comunidad: COMUNIDAD, consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-1', creada: '2026-11-21T10:00:00Z' } });
      eventos.push(alta(a));
      esperado.altas.push(a, b);
      esperado.pares.push([a, b]);
      const visitaId = id('visita');
      eventos.push(ev('visita', { visita: { id: visitaId, pacienteId: a, fecha: '2026-11-21T09:00:00-06:00', comunidad: COMUNIDAD, registradaPor: 'enf-1' } }));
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

  // --- Contar
  const res: Resultado = { caidas: hechas, lotes, eventos: esperado.llaves.length, segundos: 0, perdidos: 0, duplicados: 0, anormalesSinSeguimiento: 0, paresFueraDeLaCola: 0, sinBitacora: 0, bitacoraRepetida: 0, tableroMal: 0 };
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
  for (const k of await db.keys(`jornada:${COMUNIDAD.toLowerCase()}:*`)) for (const c of Object.keys(tablero) as (keyof typeof tablero)[]) tablero[c] += Number(await db.hget(k, c) ?? 0);
  res.tableroMal = Math.abs(tablero.altas - esperado.altas.length) + Math.abs(tablero.estudios - esperado.estudios.length) + Math.abs(tablero.duplicados - await db.zcard('duplicados'));
  await db.flushdb();
  await db.quit();
  res.segundos = Math.round((performance.now() - inicio) / 100) / 10;
  return res;
}

/** Los conteos que tienen que quedar en cero. */
export const fallas = ({ caidas: _c, lotes: _l, eventos: _e, segundos: _s, ...f }: Resultado) => f;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? undefined : process.argv[i + 1]; };
  const semilla = Number(arg('semilla') ?? 1);
  const res = await correrCaidas({ url: process.env.VALKEY_URL_CAIDAS ?? 'redis://localhost:6379/6', caidas: Number(arg('caidas') ?? 50), semilla, entrada: arg('api') && resolve(arg('api')!) });
  console.log(JSON.stringify({ semilla, ...res }, null, 2));
  process.exit(Object.values(fallas(res)).some((n) => n > 0) ? 1 : 0);
}
