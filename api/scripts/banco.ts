// Lo que comparten las herramientas de carga y de desastres: en qué base pueden escribir, qué contenedor
// pueden matar, con qué cuentas entran y cómo se porta un teléfono.
//
// La regla: una base es de prueba solo si `apartarVacia` la encontró vacía y le dejó su marca. Nadie más
// escribe, crea cuentas ni mata nada sin pasar antes por `exigirDePrueba` o `contenedorDe`.
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import Valkey from 'iovalkey';
import { asignarComunidades, crearUsuario, listarCuentas, type Rol } from '../src/sesion';

export const MARCA = 'banco:prueba';
/** `clave` es la CLAVE_DATOS de esa base: nace al azar con ella y solo abre datos ficticios. */
export type Marca = { id: string; creada: string; clave: string; lista?: string };

/** Marca la base como de prueba, solo si no tiene ni una llave. Es un solo paso: nadie escribe en medio. */
export async function apartarVacia(db: Valkey, clave = randomBytes(32).toString('base64')): Promise<Marca> {
  const marca: Marca = { id: randomUUID(), creada: new Date().toISOString(), clave };
  const script = "if redis.call('DBSIZE') > 0 then return 0 end redis.call('HSET', KEYS[1], unpack(ARGV)) return 1";
  if (await db.eval(script, 1, MARCA, ...Object.entries(marca).flat()) !== 1) throw new Error('esa base no está vacía: no se tocó nada. Usa una vacía');
  return marca;
}

/** La marca de una base de prueba. Sin marca, o con la cuenta de una persona, no se toca. `lista`: que se terminó de llenar. */
export async function exigirDePrueba(db: Valkey, { lista = false } = {}): Promise<Marca> {
  const marca = await db.hgetall(MARCA) as unknown as Marca;
  if (!marca.id || !marca.clave) throw new Error('esa base no la creó una prueba de carga: no se tocó nada');
  const ajenas = (await listarCuentas(db)).filter((c) => !c.login.startsWith('carga-'));
  if (ajenas.length) throw new Error(`esa base tiene ${ajenas.length} cuenta(s) que no son de la prueba: no se tocó nada`);
  if (lista && !marca.lista) throw new Error('esa base se quedó a medio llenar: genera otra');
  return marca;
}

export const CUENTAS = [
  { login: 'carga-enf', rol: 'enfermeria', nombre: 'Enfermera de carga' }, { login: 'carga-med', rol: 'medico', nombre: 'Médico de carga' },
  { login: 'carga-coord', rol: 'coordinacion', nombre: 'Coordinación de carga' }, { login: 'carga-pat', rol: 'patologia', nombre: 'Patología de carga' },
] as const;
export type Credenciales = Record<Rol, { usuario: string; contrasena: string }>;
/** Las cuatro cuentas de la prueba, con contraseñas nuevas en cada corrida: no se guardan ni se imprimen. */
export async function crearCuentas(db: Valkey): Promise<Credenciales> {
  await exigirDePrueba(db);
  const out = {} as Credenciales;
  for (const c of CUENTAS) {
    const contrasena = randomBytes(18).toString('base64url');
    await crearUsuario(db, { ...c, contrasena });
    if (c.rol !== 'coordinacion') await asignarComunidades(db, c.login, 'todas', 'banco'); // la carga recorre todas las comunidades
    out[c.rol] = { usuario: c.login, contrasena };
  }
  return out;
}

// --- Docker -------------------------------------------------------------------
/** Lo que hay que mandar para atender: lo que enseñó la lista. Lo que ella no trae no se manda. */
export const vistoEnLista = (x: any) => ({ pacienteId: x.paciente.id as string, fechaLimite: x.fechaLimite as string, resultado: x.resultado as string | undefined, interpretadoEn: x.interpretadoEn as string | undefined });

/** Con tope: si Docker se congela (pasa cuando se llena el disco), la prueba falla en vez de quedarse colgada. */
export const docker = (...a: string[]) => execFileSync('docker', a, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'], timeout: 180_000, killSignal: 'SIGKILL' }).trim();
export const dato = (info: string, campo: string) => new RegExp(`^${campo}:(.*?)\\r?$`, 'm').exec(info)?.[1];
export type Contenedor = { id: string; nombre: string; imagen: string; red: string; ip: string; puerto: string };
/**
 * El contenedor donde corre esta misma conexión, y en el que solo hay datos de prueba. Se compara `run_id`, que
 * cada proceso de Valkey inventa al arrancar. Devuelve el id: el nombre puede pasar a otro contenedor.
 */
export async function contenedorDe(db: Valkey, nombre: string): Promise<Contenedor> {
  await exigirDePrueba(db);
  let id: string, dentro: string;
  try { id = docker('inspect', '--type', 'container', '--format', '{{.Id}}', nombre); dentro = docker('exec', id, 'valkey-cli', 'INFO', 'server'); } catch { throw new Error(`no se pudo preguntar quién es el contenedor ${nombre}: no se tocó nada`); }
  const info = await db.info('server'), suyo = dato(dentro, 'run_id');
  if (!suyo || suyo !== dato(info, 'run_id')) throw new Error(`el contenedor ${nombre} no es el Valkey de VALKEY_URL: no se tocó nada`);
  const bases = [...(await db.info('keyspace')).matchAll(/^db(\d+):/gm)].map((m) => Number(m[1]));
  if (bases.some((n) => n !== (db.options.db ?? 0))) throw new Error(`el contenedor ${nombre} tiene otras bases con datos (${bases.join(', ')}): no se tocó nada`);
  const [red, ip] = docker('inspect', '--format', '{{range $r, $x := .NetworkSettings.Networks}}{{$r}} {{$x.IPAddress}}\n{{end}}', id).split('\n')[0].split(' ');
  return { id, nombre, imagen: docker('inspect', '--format', '{{.Image}}', id), red, ip, puerto: dato(info, 'tcp_port')! };
}

// --- Utilidades ---------------------------------------------------------------
export const dormir = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); });
export const puertoLibre = () => new Promise<number>((ok) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); });
});
export const opcion = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? undefined : process.argv[i + 1]; };
/** Insiste hasta que `listo` diga que sí. Con tope: una prueba que se queda esperando para siempre no avisa que falló. */
export async function esperar(que: string, listo: () => Promise<unknown>, ms = 60_000, cada = 30) {
  for (const fin = performance.now() + ms; ;) {
    if (await listo().catch(() => false)) return;
    if (performance.now() > fin) throw new Error(`${que}: no pasó en ${Math.round(ms / 1000)} s`);
    await dormir(cada);
  }
}

// --- Un teléfono ----------------------------------------------------------------
export type Ev = { llave: string; tipo: string } & Record<string, any>;
export type Respuesta = { status: number; datos: any };
export type Pedir = (metodo: string, ruta: string, cuerpo?: unknown) => Promise<Respuesta>;
type Confirmado = { ev: Ev; cuando: number };
export type Desenlace = { estado: 'aplicado' | 'repetido' | 'conflicto' | 'rechazado'; conflictoId?: string; motivo?: string };
const SIETE_DIAS = 7 * 864e5;

/**
 * Lo que SPEC.md le pide a un cliente del protocolo 1: un evento sale de la cola solo si quedó, lo confirmado se
 * conserva 7 días y, si cambia la época, se vuelve a mandar y se olvida el cursor. No es la app de iPhone ni la
 * de Android: prueba que el contrato alcanza, no que ellas lo cumplan.
 */
export class Telefono {
  cola: Ev[] = [];
  confirmados: Confirmado[] = [];
  epoca = ''; cursor = '';
  decisiones: { tipo: string; a: string; b: string }[] = [];
  /** Lo último que se supo de cada evento. */
  desenlaces = new Map<string, Desenlace>();
  cuenta = { aplicado: 0, repetido: 0, conflicto: 0, rechazado: 0, sinRespuesta: 0, cambiosDeEpoca: 0 };
  /** Rechazos que reenviar no arregla. En una prueba, todos son un error de la prueba o del servidor. */
  definitivos: string[] = [];
  constructor(readonly nombre: string, public pedir: Pedir, private guardar = true) {}

  /** Lo guardado en el aparato, como si la app se hubiera cerrado y vuelto a abrir. */
  reabrir(pedir: Pedir) {
    const t = new Telefono(this.nombre, pedir, this.guardar), { cola, confirmados, epoca, cursor, decisiones } = JSON.parse(JSON.stringify(this));
    return Object.assign(t, { cola, confirmados, epoca, cursor, decisiones, desenlaces: new Map(this.desenlaces) });
  }

  private verEpoca(epoca: string, ahora = Date.now()) {
    if (this.epoca && epoca !== this.epoca) {
      this.cuenta.cambiosDeEpoca++;
      // Primero lo que la base perdió: lo que sigue en la cola se capturó después y puede depender de eso.
      this.cola.unshift(...this.confirmados.filter((x) => ahora - x.cuando < SIETE_DIAS).map((x) => x.ev));
      this.confirmados = []; this.cursor = ''; this.decisiones = [];
    }
    this.epoca = epoca;
  }

  /** Un envío. null si no hubo respuesta o fue un error: no se quita nada de la cola. */
  async subir(n = 200): Promise<Desenlace[] | null> {
    const lote = this.cola.slice(0, n), { status, datos } = await this.pedir('POST', '/sync', { protocolo: 1, dispositivo: this.nombre, ...(this.epoca && { epoca: this.epoca }), eventos: lote });
    if (status === 409 && datos?.epoca) { this.verEpoca(datos.epoca); return null; }
    if (status !== 200 || datos?.resultados?.length !== lote.length || !datos.epoca) { this.cuenta.sinRespuesta++; return null; }
    this.verEpoca(datos.epoca);
    const quedan: Ev[] = [];
    (datos.resultados as (Desenlace & { llave: string; reintentable?: boolean })[]).forEach((r, i) => {
      if (r.llave !== lote[i].llave) throw new Error('/sync contestó en otro orden');
      this.cuenta[r.estado]++;
      this.desenlaces.set(r.llave, r);
      if (r.estado !== 'rechazado') { if (this.guardar) this.confirmados.push({ ev: lote[i], cuando: Date.now() }); } else if (r.reintentable) quedan.push(lote[i]);
      else this.definitivos.push(`${lote[i].tipo}: ${r.motivo}`);
    });
    this.cola = [...quedan, ...this.cola.slice(lote.length)];
    return datos.resultados;
  }

  /** Las uniones y separaciones que le faltan. false si no contestó. */
  async bajarDecisiones(): Promise<boolean> {
    for (;;) {
      const { status, datos } = await this.pedir('GET', `/decisiones?limite=500${this.cursor && `&desde=${encodeURIComponent(this.cursor)}`}`);
      if (status === 400 && datos?.reiniciar) { this.cursor = ''; this.decisiones = []; continue; }
      if (status !== 200 || !datos?.epoca) return false;
      const antes = this.epoca;
      this.verEpoca(datos.epoca);
      if (antes && antes !== datos.epoca) continue; // esa página se pidió con un cursor de la otra base
      this.decisiones.push(...datos.decisiones); this.cursor = datos.cursor;
      if (!datos.hayMas) return true;
    }
  }

  /** Insiste, como el teléfono cada vez que vuelve la señal, hasta que la cola queda vacía. */
  async sincronizar(ms = 180_000) {
    await esperar(`${this.nombre} no terminó de sincronizar (${this.cola.length} en la cola)`, () => this.bajarDecisiones(), ms, 200);
    for (const fin = performance.now() + ms; this.cola.length;) {
      const antes = this.cola.length;
      if (!(await this.subir()) || this.cola.length === antes) await dormir(200);
      if (performance.now() > fin) throw new Error(`${this.nombre}: quedaron ${this.cola.length} eventos sin entrar`);
    }
  }
}
