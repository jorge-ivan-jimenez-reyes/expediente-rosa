// PROCESOS=2: dos trabajadores de la API contra el mismo Valkey, con teléfonos que suben a la vez sobre la misma ficha.
//
//   pnpm e2e        (necesita `valkey-server` en el PATH, o VALKEY_SERVER=/ruta/al/binario)
//
// Levanta su propio valkey-server en un puerto libre y la API como proceso aparte, igual que
// sync-multiplataforma.e2e.ts. Todo va por HTTP; a Valkey solo se le pregunta para contar lo que quedó.
// Solo datos ficticios.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Valkey from 'iovalkey';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asignarComunidades, crearUsuario } from '../src/sesion';

const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLAVE = 'una-contrasena-larga-e2e';
const COMUNIDAD = 'Comunidad Ficticia Procesos';
const TELEFONOS = 24, PROPIOS = 5;

const puertoLibre = () => new Promise<number>((ok, mal) => {
  const s = createServer().once('error', mal).listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); });
});
const esperar = async (que: () => Promise<boolean> | boolean, cuanto = 20_000) => {
  const fin = Date.now() + cuanto;
  while (Date.now() < fin) { if (await Promise.resolve().then(que).catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`no pasó a tiempo\n${registro}`);
};
const terminar = (p?: ChildProcess, senal: NodeJS.Signals = 'SIGTERM') => new Promise<number | null>((ok) => {
  if (!p || p.exitCode !== null || p.signalCode !== null) return ok(p?.exitCode ?? null);
  p.once('exit', (codigo) => ok(codigo));
  p.kill(senal);
  setTimeout(() => p.kill('SIGKILL'), 12_000).unref();
});
/** Los trabajadores: los hijos del proceso principal que corren la API (tsx deja además un hijo suyo, que compila). */
const hijosDe = (pid: number) => { try { return execFileSync('pgrep', ['-P', String(pid), '-f', 'src/index.ts'], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number); } catch { return []; } };
const vivo = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const veces = (texto: string, que: string) => texto.split(que).length - 1;

let carpeta: string, procesoValkey: ChildProcess, api: ChildProcess, valkey: Valkey, base: string, token = '', tokenCoord = '';
let registro = '';

const pedir = (ruta: string, cuerpo?: object, t = token) => fetch(`${base}${ruta}`, {
  method: cuerpo ? 'POST' : 'GET',
  headers: { authorization: `Bearer ${t}`, ...(cuerpo ? { 'content-type': 'application/json' } : {}) },
  body: cuerpo ? JSON.stringify(cuerpo) : undefined,
});
async function entrar(usuario: string) {
  const r = await fetch(`${base}/sesion`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario, contrasena: CLAVE }) });
  expect(r.status).toBe(200);
  return ((await r.json()) as { token: string }).token;
}
type Ev = { llave: string; tipo: string } & Record<string, unknown>;
/** Un envío como el de un teléfono: 200 y cada evento aplicado o repetido, que es lo que exige para borrar su cola. */
async function subir(dispositivo: string, eventos: Ev[]) {
  const r = await pedir('/sync', { dispositivo, eventos });
  expect(r.status).toBe(200);
  const j = (await r.json()) as { aplicados: number; repetidos: number; conflictos: unknown[] };
  expect(j.aplicados + j.repetidos).toBe(eventos.length);
  return j;
}

const fichaId = randomUUID();
const ficha = { id: fichaId, folio: 'P-1', nombre: 'Rosa Ficticia', apellidoPaterno: 'Prueba', apellidoMaterno: 'Procesos', nacimiento: '1980-01-01', consentimiento: '2026-11-21T10:00:00Z', creadaPor: 'enf-1', creada: '2026-11-21T10:00:00Z', comunidad: COMUNIDAD };
const estudio = (o: object = {}) => ({ id: randomUUID(), pacienteId: fichaId, tipo: 'mastografia', fecha: '2026-11-21', resultado: 'normal', registradoPor: 'med-1', ...o });
const ev = (tipo: string, campo: string, contenido: object): Ev => ({ llave: randomUUID(), tipo, [campo]: contenido });

beforeAll(async () => {
  carpeta = mkdtempSync(join(tmpdir(), 'rosa-procesos-'));
  const puertoValkey = await puertoLibre(), puertoApi = await puertoLibre();
  const urlValkey = `redis://127.0.0.1:${puertoValkey}`;
  base = `http://127.0.0.1:${puertoApi}/api`;
  procesoValkey = spawn(process.env.VALKEY_SERVER ?? 'valkey-server', ['--port', String(puertoValkey), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no', '--dir', carpeta], { stdio: 'ignore' });
  await new Promise<void>((ok, mal) => { procesoValkey.once('error', () => mal(new Error('falta valkey-server: ponlo en el PATH o di dónde está con VALKEY_SERVER'))); procesoValkey.once('spawn', () => ok()); });
  valkey = new Valkey(urlValkey, { lazyConnect: true, maxRetriesPerRequest: 2 });
  valkey.on('error', () => {}); // mientras arranca todavía no contesta
  await esperar(async () => { if (valkey.status === 'wait' || valkey.status === 'end') await valkey.connect(); return (await valkey.ping()) === 'PONG'; });

  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'development', PORT: String(puertoApi), VALKEY_URL: urlValkey, PROCESOS: '2' };
  for (const k of ['ORGANIZACION', 'CLAVE_DATOS', 'ASISTENTE_MODELO', 'VERSION']) delete env[k];
  api = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: API_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
  api.stdout!.on('data', (d) => { registro += d; });
  api.stderr!.on('data', (d) => { registro += d; });
  await esperar(async () => (await fetch(`${base}/salud`)).ok);
  await esperar(() => /\[busqueda\] motor:/.test(registro) && veces(registro, 'API en http') === 2);

  await crearUsuario(valkey, { login: 'enfermera-procesos', rol: 'enfermeria', nombre: 'Lucía Ficticia', contrasena: CLAVE });
  // Sin comunidades no vería a nadie: aquí se prueban los procesos, no el alcance.
  if (!(await asignarComunidades(valkey, 'enfermera-procesos', 'todas'))) throw new Error('no se pudo asignar comunidades a enfermera-procesos');
  await crearUsuario(valkey, { login: 'coordinacion-procesos', rol: 'coordinacion', nombre: 'Ana Ficticia', contrasena: CLAVE });
  token = await entrar('enfermera-procesos');
  tokenCoord = await entrar('coordinacion-procesos');
}, 60_000);

afterAll(async () => {
  await terminar(api);
  valkey?.disconnect();
  await terminar(procesoValkey);
  if (carpeta) rmSync(carpeta, { recursive: true, force: true });
});

describe('PROCESOS=2', () => {
  it('arranca dos trabajadores y prepara la base una sola vez', async () => {
    expect(registro).toContain('[procesos] 2 trabajadores');
    expect(hijosDe(api.pid!)).toHaveLength(2);
    expect(veces(registro, '[busqueda] motor:')).toBe(1); // preparar() corrió en el principal y en nadie más
    expect((await valkey.keys('migracion:*')).length).toBeGreaterThan(0);
    // Los dos pasan de «arrancando»: una ruta con sesión contesta en conexiones nuevas, que se reparten por turno.
    const estados = await Promise.all(Array.from({ length: 12 }, () => pedir(`/jornada/${encodeURIComponent(COMUNIDAD)}`).then((r) => r.status)));
    expect(estados).toEqual(Array(12).fill(200));
  });

  it(`${TELEFONOS} teléfonos suben a la vez sobre la misma ficha, cada uno dos veces: nada se pierde ni se duplica`, async () => {
    expect((await subir('tel-alta', [ev('alta', 'paciente', ficha)])).aplicados).toBe(1);

    // Quién le habla a Valkey mientras suben: tienen que ser los dos trabajadores.
    const monitor = await valkey.duplicate().monitor();
    const quienes = new Map<string, number>();
    monitor.on('monitor', (_t: string, args: string[], origen: string) => { if (/^eval(sha)?$/i.test(args[0] ?? '')) quienes.set(origen, (quienes.get(origen) ?? 0) + 1); });

    // Lo mismo capturado en todos los teléfonos (el estudio y la visita que se compartieron) y lo propio de cada uno.
    const compartido = estudio({ nota: 'el mismo en todos' });
    const visita = { id: randomUUID(), pacienteId: fichaId, fecha: '2026-11-21T09:00:00-06:00', comunidad: COMUNIDAD, registradaPor: 'enf-1' };
    const lotes = Array.from({ length: TELEFONOS }, (_, i) => ({
      dispositivo: `tel-${i}`,
      eventos: [
        ...Array.from({ length: PROPIOS }, (_, k) => ev('estudio', 'estudio', estudio({ nota: `teléfono ${i}, estudio ${k}` }))),
        ev('estudio', 'estudio', compartido),
        ev('visita', 'visita', visita),
      ],
    }));
    // Cada lote sale dos veces a la vez: el teléfono cortó por tiempo y reintentó con las mismas llaves.
    const respuestas = await Promise.all(lotes.flatMap((l) => [subir(l.dispositivo, l.eventos), subir(l.dispositivo, l.eventos)]));
    monitor.disconnect();

    const esperados = TELEFONOS * PROPIOS + 1;
    // Cada evento se aplicó exactamente una vez entre todas las respuestas; el resto salió como repetido.
    expect(respuestas.reduce((n, r) => n + r.aplicados, 0)).toBe(esperados + 1); // + la visita
    expect(respuestas.reduce((n, r) => n + r.repetidos, 0)).toBe(2 * TELEFONOS * (PROPIOS + 2) - esperados - 1);
    expect(respuestas.flatMap((r) => r.conflictos)).toEqual([]);

    const p = (await (await pedir(`/pacientes/${fichaId}`)).json()) as { estudios: { id: string }[]; visitas: { id: string }[] };
    const ids = p.estudios.map((e) => e.id);
    expect(ids).toHaveLength(esperados);
    expect(new Set(ids)).toEqual(new Set([compartido.id, ...lotes.flatMap((l) => l.eventos.slice(0, PROPIOS).map((e) => (e.estudio as { id: string }).id))]));
    expect(p.visitas.map((v) => v.id)).toEqual([visita.id]);
    // Lo mismo, contado en la base: la lista, el índice de estudios, la bitácora y el tablero del día.
    expect(await valkey.llen(`paciente:${fichaId}:estudios`)).toBe(esperados);
    const bitacora = (await valkey.xrange('eventos', '-', '+')).map(([, campos]) => Object.fromEntries(Array.from({ length: campos.length / 2 }, (_, i) => [campos[2 * i], campos[2 * i + 1]])));
    expect(bitacora.filter((b) => b.tipo === 'estudio')).toHaveLength(esperados);
    expect(bitacora.filter((b) => b.tipo === 'visita')).toHaveLength(1);
    expect(bitacora.filter((b) => b.tipo === 'alta')).toHaveLength(1);
    expect(await valkey.zcard('conflictos')).toBe(0);

    expect(quienes.size, `conexiones que escribieron: ${JSON.stringify([...quienes])}`).toBe(2);
    for (const n of quienes.values()) expect(n).toBeGreaterThan(TELEFONOS); // ninguno de adorno
  });

  it('correcciones simultáneas desde la misma versión: una se aplica y las demás quedan como conflicto, ninguna se pierde', async () => {
    const apellidos = ['Zamora', 'Quiroz', 'Olvera', 'Bautista', 'Islas', 'Montes', 'Nava', 'Rangel', 'Salas', 'Tovar', 'Urbina', 'Vera'];
    const r = await Promise.all(apellidos.map((apellidoPaterno, i) => subir(`tel-c${i}`, [ev('actualizacion', 'actualizacion', { pacienteId: fichaId, campos: { apellidoPaterno }, versionBase: 1, autor: `enf-${i}` })])));
    const p = (await (await pedir(`/pacientes/${fichaId}`)).json()) as { version: number; apellidoPaterno: string };
    expect(p.version).toBe(2);
    expect(apellidos).toContain(p.apellidoPaterno);
    expect(r.flatMap((x) => x.conflictos)).toHaveLength(apellidos.length - 1);
    const conflictos = (await (await pedir('/conflictos', undefined, tokenCoord)).json()) as unknown[];
    expect(conflictos).toHaveLength(apellidos.length - 1);
  });

  it('si un trabajador se cae, el otro sigue atendiendo y el principal levanta uno nuevo, sin repetir la preparación', async () => {
    const [caido] = hijosDe(api.pid!);
    process.kill(caido!, 'SIGKILL');
    await esperar(() => /\[procesos\] el trabajador \d+ terminó/.test(registro));
    expect((await pedir(`/pacientes/${fichaId}`)).status).toBe(200); // con uno solo
    await esperar(() => hijosDe(api.pid!).length === 2 && veces(registro, 'API en http') === 3);
    // El nuevo nació cuando la llave ya estaba confirmada: le toca preguntar, y no se queda en 503.
    const estados = await Promise.all(Array.from({ length: 12 }, () => pedir(`/pacientes/${fichaId}`).then((x) => x.status)));
    expect(estados).toEqual(Array(12).fill(200));
    expect(veces(registro, '[busqueda] motor:')).toBe(1);
  });

  it('con uno sano atendiendo y otro que muere siempre al nacer, el principal no se rinde ni mata al sano', async () => {
    const [sano] = hijosDe(api.pid!);
    const antes = veces(registro, 'terminó (');
    const muertes = () => veces(registro, 'terminó (') - antes;
    // Todo trabajador que no sea el sano muere en cuanto aparece, antes de llegar a escuchar.
    const verdugo = setInterval(() => { for (const h of hijosDe(api.pid!)) if (h !== sano) { try { process.kill(h, 'SIGKILL'); } catch { /* ya no está */ } } }, 20);
    try {
      // El primero en morir es el otro sano, que sí atendía; los cinco que siguen mueren al nacer. Rendirse
      // sería un sexto intento que no llega: el principal apagaría al sano y saldría con error.
      await esperar(() => muertes() >= 6, 50_000);
      expect(registro).not.toContain('ningún trabajador logró atender');
      expect(api.exitCode).toBeNull();
      expect(vivo(sano!)).toBe(true);
      expect((await pedir(`/pacientes/${fichaId}`)).status).toBe(200);
    } finally {
      clearInterval(verdugo);
    }
    await esperar(() => hijosDe(api.pid!).length === 2 && (registro.match(/API en http/g) ?? []).length >= 4, 45_000);
  }, 110_000);

  it('SIGTERM al principal apaga a todos y sale con 0', async () => {
    const hijos = hijosDe(api.pid!);
    expect(hijos).toHaveLength(2);
    expect(await terminar(api)).toBe(0);
    await esperar(() => hijos.every((h) => !vivo(h)), 5000);
    await expect(fetch(`${base}/salud`)).rejects.toThrow();
  });
});

describe('PROCESOS=2 con el puerto ocupado', () => {
  it('el principal no se queda vivo sin atender: tras varios intentos sale con error, para que el contenedor reinicie', async () => {
    const ocupado = createServer().listen(0, '127.0.0.1');
    await new Promise((ok) => ocupado.once('listening', ok));
    const { port } = ocupado.address() as { port: number };
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'development', PORT: String(port), ESCUCHA: '127.0.0.1', VALKEY_URL: 'redis://127.0.0.1:1', PROCESOS: '2' };
    for (const k of ['ORGANIZACION', 'CLAVE_DATOS', 'ASISTENTE_MODELO', 'VERSION']) delete env[k];
    const p = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: API_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let salida = '';
    p.stderr!.on('data', (d) => { salida += d; });
    try {
      const codigo = await new Promise<number | null>((ok) => p.once('exit', ok));
      expect(salida).toContain('[procesos] ningún trabajador logró atender');
      expect(codigo).toBe(1);
    } finally {
      p.kill('SIGKILL');
      ocupado.close();
    }
  }, 40_000);
});
