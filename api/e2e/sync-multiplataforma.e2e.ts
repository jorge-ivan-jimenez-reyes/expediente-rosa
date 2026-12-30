// Dos teléfonos distintos y el panel contra la API de verdad, con su propio Valkey.
//
//   pnpm e2e        (necesita `valkey-server` en el PATH, o VALKEY_SERVER=/ruta/al/binario)
//
// Levanta un valkey-server en un puerto libre y una carpeta temporal, y la API como proceso aparte: todo por HTTP.
// Los teléfonos son simulados: no corre Swift ni Kotlin. Cada uno escribe los eventos con la forma de su
// plataforma, tomada de sus fuentes:
//   - iPhone:  ios/ExpedienteRosa/Modelo/DTO.swift (EventoDTO, PeticionSync) y Sync/ClienteAPI.swift
//   - Android: android/nucleo/.../Contrato.kt (JsonContrato) y ColaEventos.kt (el lote se arma como texto)
// y sigue las mismas reglas de cola: lo confirmado se guarda y, si la base es otra (409 de /sync o X-Epoca al
// bajar), vuelve a la cola delante de lo pendiente. El cliente Kotlin de verdad se prueba con `:nucleo:apiReal`.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020';
import Valkey from 'iovalkey';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asignarComunidades, crearUsuario } from '../src/sesion';

const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RAIZ = resolve(API_DIR, '..');
const CONTRATO = join(RAIZ, 'contrato');
const CLAVE = 'una-contrasena-larga-e2e';
const COMUNIDAD = 'Comunidad Ficticia E2E';

const puertoLibre = () => new Promise<number>((ok, mal) => {
  const s = createServer().once('error', mal).listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); });
});
const esperar = async (que: () => Promise<boolean>, cuanto = 20_000) => {
  const fin = Date.now() + cuanto;
  while (Date.now() < fin) { if (await que().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('no arrancó a tiempo');
};
const terminar = (p?: ChildProcess) => new Promise<void>((ok) => {
  if (!p || p.exitCode !== null) return ok();
  p.once('exit', () => ok());
  p.kill('SIGTERM');
  setTimeout(() => p.kill('SIGKILL'), 5000).unref();
});

let carpeta: string, procesoValkey: ChildProcess, procesoApi: ChildProcess | undefined, valkey: Valkey, base: string, puertoApi: number, urlValkey: string;
let registroApi = '';

async function levantarApi() {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'development', PORT: String(puertoApi), VALKEY_URL: urlValkey };
  for (const k of ['ORGANIZACION', 'CLAVE_DATOS', 'ASISTENTE_MODELO', 'VERSION']) delete env[k];
  procesoApi = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: API_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
  procesoApi.stdout!.on('data', (d) => { registroApi += d; });
  procesoApi.stderr!.on('data', (d) => { registroApi += d; });
  await esperar(async () => (await fetch(`${base}/salud`)).ok).catch((e) => { throw new Error(`${(e as Error).message}\n${registroApi}`); });
}

beforeAll(async () => {
  carpeta = mkdtempSync(join(tmpdir(), 'rosa-e2e-'));
  const puertoValkey = await puertoLibre();
  puertoApi = await puertoLibre();
  urlValkey = `redis://127.0.0.1:${puertoValkey}`;
  base = `http://127.0.0.1:${puertoApi}/api`;
  procesoValkey = spawn(process.env.VALKEY_SERVER ?? 'valkey-server', ['--port', String(puertoValkey), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no', '--dir', carpeta], { stdio: 'ignore' });
  await new Promise<void>((ok, mal) => { procesoValkey.once('error', () => mal(new Error('falta valkey-server: ponlo en el PATH o di dónde está con VALKEY_SERVER'))); procesoValkey.once('spawn', () => ok()); });
  valkey = new Valkey(urlValkey, { lazyConnect: true, maxRetriesPerRequest: 2 });
  valkey.on('error', () => {}); // mientras arranca todavía no contesta
  await esperar(async () => { if (valkey.status === 'wait' || valkey.status === 'end') await valkey.connect(); return (await valkey.ping()) === 'PONG'; });
  await levantarApi();
  await crearUsuario(valkey, { login: 'enfermera-iphone', rol: 'enfermeria', nombre: 'Rocío Ficticia', contrasena: CLAVE });
  await crearUsuario(valkey, { login: 'enfermera-android', rol: 'enfermeria', nombre: 'Lucía Ficticia', contrasena: CLAVE });
  // Una cuenta que no es de coordinación nace sin comunidades y no ve a nadie: aquí se prueba la sincronización, no el alcance.
  for (const login of ['enfermera-iphone', 'enfermera-android']) if (!(await asignarComunidades(valkey, login, 'todas'))) throw new Error(`no se pudo asignar comunidades a ${login}`);
  await crearUsuario(valkey, { login: 'coordinacion-panel', rol: 'coordinacion', nombre: 'Ana Ficticia', contrasena: CLAVE });
}, 60_000);

afterAll(async () => {
  await terminar(procesoApi);
  valkey?.disconnect();
  await terminar(procesoValkey);
  if (carpeta) rmSync(carpeta, { recursive: true, force: true });
});

// --- Cómo escribe cada plataforma ---------------------------------------------------------------------------
type Json = Record<string, any>;
type Ev = { llave: string; tipo: 'alta' | 'consentimiento' | 'visita' | 'estudio' | 'actualizacion'; datos: Json };
const CAMPO: Record<Ev['tipo'], string> = { alta: 'paciente', consentimiento: 'consentimiento', visita: 'visita', estudio: 'estudio', actualizacion: 'actualizacion' };
const sinVacios = (o: Json) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

type Forma = { evento: (e: Ev) => Json; lote: (dispositivo: string, epoca: string | undefined, eventos: Json[]) => string };
const FORMAS: Record<'iphone' | 'android', Forma> = {
  // DTO.swift: `EventoDTO(llave, tipo, <contenido>)`; un opcional en nil no se escribe. El estudio de enfermería va sin
  // `resultado`; el alta puede ir con `edad` y sin `edadEn` (DTO.swift, `EventoPendiente.dto`).
  iphone: {
    evento: (e) => ({ llave: e.llave, tipo: e.tipo, [CAMPO[e.tipo]]: e.tipo === 'actualizacion' ? e.datos : sinVacios(e.datos) }),
    lote: (dispositivo, epoca, eventos) => JSON.stringify({ protocolo: 1, dispositivo, ...(epoca ? { epoca } : {}), eventos }),
  },
  // Contrato.kt: `classDiscriminator = "tipo"` va primero, `encodeDefaults = true` (el estudio siempre lleva
  // `resultado`), `explicitNulls = false`. ColaEventos.kt arma el lote como texto, con `epoca` antes de `dispositivo`.
  android: {
    evento: (e) => {
      const datos = e.tipo === 'actualizacion' ? e.datos : sinVacios(e.datos);
      return { tipo: e.tipo, llave: e.llave, [CAMPO[e.tipo]]: e.tipo === 'estudio' ? { ...datos, resultado: datos.resultado ?? 'pendiente' } : datos };
    },
    lote: (dispositivo, epoca, eventos) => `{"protocolo":1,${epoca ? `"epoca":${JSON.stringify(epoca)},` : ''}"dispositivo":${JSON.stringify(dispositivo)},"eventos":${JSON.stringify(eventos)}}`,
  },
};

const v1 = JSON.parse(readFileSync(join(CONTRATO, 'ejemplos/protocolo-1.json'), 'utf8'));
const esquemaV1 = new Ajv2020({ strict: false }).compile(JSON.parse(readFileSync(join(CONTRATO, 'sync-v1.schema.json'), 'utf8')));
/** El ejemplo del contrato con ese id, sin su `llave` ni su `tipo`: de ahí sale cada evento de la prueba. */
const ejemplo = (id: string): Json => { const { llave: _l, tipo, ...resto } = v1.validos.find((x: Json) => x.id === id).evento; return structuredClone(resto[CAMPO[tipo as Ev['tipo']]]); };

class Telefono {
  cola: Ev[] = [];
  confirmados: Ev[] = [];
  rechazados = new Map<string, string>();
  epoca: string | undefined;
  fichas = new Map<string, Json>();
  decisiones: Json[] = [];
  token = '';
  autor = '';
  enviosConOtraEpoca = 0;
  /** Los parecidos que avisó el servidor en el último envío. */
  posiblesDuplicados: Json[] = [];
  constructor(readonly plataforma: 'iphone' | 'android', readonly login: string, readonly dispositivo = `${plataforma}-${randomUUID().slice(0, 8)}`) {}

  async entrar() {
    const r = await fetch(`${base}/sesion`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: this.login, contrasena: CLAVE }) });
    expect(r.status).toBe(200);
    const d = await r.json() as Json;
    this.token = d.token; this.autor = d.cuenta.nombre;
  }
  private pedir(ruta: string, init: RequestInit = {}) {
    return fetch(`${base}${ruta}`, { ...init, headers: { ...(init.headers as object), authorization: `Bearer ${this.token}` } });
  }
  /** Sin señal: solo queda en la cola. */
  capturar(tipo: Ev['tipo'], datos: Json) { const ev = { llave: randomUUID(), tipo, datos }; this.cola.push(ev); return ev; }
  cuerpo(eventos = this.cola) { return FORMAS[this.plataforma].lote(this.dispositivo, this.epoca, eventos.map(FORMAS[this.plataforma].evento)); }

  /** La base es otra: lo que ya se había confirmado vuelve a la cola, delante y en su orden. */
  private otraBase(epoca: string) {
    if (this.epoca && this.epoca !== epoca) { this.cola = [...this.confirmados, ...this.cola]; this.confirmados = []; }
    this.epoca = epoca;
  }
  async enviar(): Promise<Json[]> {
    for (let vuelta = 0; vuelta < 3; vuelta++) {
      const texto = this.cuerpo();
      expect(esquemaV1(JSON.parse(texto)), JSON.stringify(esquemaV1.errors)).toBe(true); // lo que sale del teléfono cumple el contrato
      const r = await this.pedir('/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: texto });
      const d = await r.json() as Json;
      if (r.status === 409 && d.epoca) { this.enviosConOtraEpoca++; this.otraBase(d.epoca); continue; }
      expect(r.status, JSON.stringify(d)).toBe(200);
      expect(d.protocolo).toBe(1);
      const cambio = !!this.epoca && this.epoca !== d.epoca;
      for (const res of d.resultados as Json[]) {
        const i = this.cola.findIndex((e) => e.llave === res.llave);
        if (i < 0) continue;
        if (res.estado === 'rechazado') this.rechazados.set(res.llave, res.motivo);
        else if (['aplicado', 'repetido', 'conflicto'].includes(res.estado)) this.confirmados.push(...this.cola.splice(i, 1));
      }
      this.otraBase(d.epoca);
      if (cambio) continue;
      this.posiblesDuplicados = d.posiblesDuplicados;
      return d.resultados;
    }
    throw new Error('la base cambió tres veces seguidas');
  }
  async bajar(comunidad = COMUNIDAD) {
    const r = await this.pedir(`/pacientes?comunidad=${encodeURIComponent(comunidad)}`);
    expect(r.status).toBe(200);
    const epoca = r.headers.get('x-epoca');
    if (epoca) this.otraBase(epoca);
    this.fichas = new Map((await r.json() as Json[]).map((p) => [p.id, p]));
    return this.fichas;
  }
  async bajarDecisiones() {
    const d = await (await this.pedir('/decisiones?limite=500')).json() as Json;
    this.decisiones = d.decisiones.map(({ tipo, a, b }: Json) => ({ tipo, a, b }));
    return this.decisiones;
  }
  /** Lo bajado, en un orden fijo, para comparar dos teléfonos. */
  vista(): Json[] {
    const orden = (xs: Json[] = []) => [...xs].sort((x, y) => x.id.localeCompare(y.id));
    return [...this.fichas.values()].sort((x, y) => x.id.localeCompare(y.id)).map((p) => ({ ...p, estudios: orden(p.estudios), visitas: orden(p.visitas) }));
  }
}

/** El panel: entra con la cookie y dice de qué cuenta es la pestaña, como panel/. */
class Panel {
  cookie = '';
  async entrar() {
    const r = await fetch(`${base}/sesion`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'coordinacion-panel', contrasena: CLAVE }) });
    expect(r.status).toBe(200);
    this.cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  }
  private pedir(ruta: string, init: RequestInit = {}) {
    return fetch(`${base}${ruta}`, { ...init, headers: { ...(init.headers as object), cookie: this.cookie, 'x-cuenta': 'coordinacion-panel' } });
  }
  async get(ruta: string) { const r = await this.pedir(ruta); return { status: r.status, datos: await r.json() as any }; }
  async post(ruta: string, cuerpo: object) {
    const r = await this.pedir(ruta, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) });
    return { status: r.status, datos: await r.json() as any };
  }
}

// --- Los ejemplos del contrato son los mismos archivos en las tres plataformas ---------------------------------
describe('contrato compartido', () => {
  const huella = (ruta: string) => createHash('sha256').update(readFileSync(ruta)).digest('hex');
  const archivosDe = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const ruta = join(dir, n);
    if (['build', 'node_modules', '.gradle', 'DerivedData'].includes(n)) return [];
    return statSync(ruta).isDirectory() ? archivosDe(ruta) : [ruta];
  });
  const delContrato = archivosDe(CONTRATO);

  it('iPhone y Android leen contrato/ del repo, no una copia', () => {
    const yml = readFileSync(join(RAIZ, 'ios/project.yml'), 'utf8');
    const deIos = [...yml.matchAll(/path:\s*(\S*contrato\/\S+)/g)].map((m) => resolve(RAIZ, 'ios', m[1]));
    expect(deIos.map((r) => basename(r)).sort()).toEqual(['casos-coincidencias.json', 'casos-edad.json', 'casos-volver-a-registrar.json', 'protocolo-1.json']);
    for (const ruta of deIos) expect(delContrato, ruta).toContain(ruta);
    const gradle = readFileSync(join(RAIZ, 'android/nucleo/build.gradle.kts'), 'utf8');
    expect(gradle).toContain('sourceSets.test { resources.srcDir("../../contrato") }');
    expect(resolve(RAIZ, 'android/nucleo', '../../contrato')).toBe(CONTRATO);
    // Todo lo que las pruebas de Kotlin piden por nombre existe en contrato/.
    const kotlin = archivosDe(join(RAIZ, 'android/nucleo/src')).filter((r) => r.endsWith('.kt')).map((r) => readFileSync(r, 'utf8')).join('\n');
    const pedidos = [...kotlin.matchAll(/(?:contrato<[^>]+(?:<[^>]+>)?>|texto)\("([^"]+\.json)"\)/g)].map((m) => m[1]);
    expect(pedidos.length).toBeGreaterThan(3);
    for (const p of pedidos) expect(existsSync(join(CONTRATO, p)), p).toBe(true);
  });

  it('si alguna plataforma guarda una copia de un archivo del contrato, dice lo mismo', () => {
    const nombres = new Map(delContrato.map((r) => [basename(r), huella(r)]));
    const copias = ['ios', 'android', 'panel'].flatMap((d) => archivosDe(join(RAIZ, d))).filter((r) => nombres.has(basename(r)));
    for (const c of copias) expect(huella(c), c).toBe(nombres.get(basename(c)));
  });

  it('cada ejemplo válido del protocolo 1, escrito como iPhone y como Android, cumple el mismo esquema', () => {
    for (const { id, evento } of v1.validos as Json[]) {
      const ev: Ev = { llave: evento.llave, tipo: evento.tipo, datos: evento[CAMPO[evento.tipo as Ev['tipo']]] };
      for (const forma of Object.values(FORMAS)) {
        const lote = JSON.parse(forma.lote('telefono', 'epoca-1', [forma.evento(ev)]));
        expect(esquemaV1(lote), `${id}: ${JSON.stringify(esquemaV1.errors)}`).toBe(true);
        expect(lote.eventos[0]).toEqual(evento); // mismas llaves y valores; solo cambia el orden
      }
    }
  });
});

// --- Dos teléfonos y el panel -------------------------------------------------------------------------------
describe('un iPhone, un Android y el panel contra la misma API', () => {
  const iphone = new Telefono('iphone', 'enfermera-iphone'), android = new Telefono('android', 'enfermera-android'), panel = new Panel();
  const ids = { eulalia: randomUUID(), carmen: randomUUID(), repetida: randomUUID(), despues: randomUUID(), pendiente: randomUUID() };
  let organizacion: Json;

  const paciente = (quien: Telefono, id: string, datos: Json) => ({ ...ejemplo('alta-con-edad-fechada'), edad: undefined, edadEn: undefined, idExterno: undefined, id, folio: `E2E-${id.slice(0, 6)}`, comunidad: COMUNIDAD, creadaPor: quien.autor, ...datos });
  const consentimiento = (quien: Telefono, pacienteId: string) => ({
    ...ejemplo('consentimiento'), id: randomUUID(), pacienteId, registradoPor: quien.autor,
    version: organizacion.consentimiento.version, huellaTexto: createHash('sha256').update(organizacion.consentimiento.parrafos.join('\n')).digest('hex'),
  });
  const visita = (quien: Telefono, pacienteId: string) => ({ id: randomUUID(), pacienteId, fecha: '2026-12-20T10:00:00Z', comunidad: COMUNIDAD, registradaPor: quien.autor });
  const estudio = (quien: Telefono, pacienteId: string) => ({ ...ejemplo('estudio'), resultado: undefined, id: randomUUID(), pacienteId, registradoPor: quien.autor });
  const estados = (rs: Json[]) => rs.map((r) => r.estado);
  /** Los dos teléfonos bajan y tienen lo mismo; devuelve esa vista. */
  const convergen = async () => {
    await iphone.bajar(); await android.bajar();
    expect(iphone.vista()).toEqual(android.vista());
    expect(iphone.epoca).toBe(android.epoca);
    return iphone.vista();
  };

  beforeAll(async () => {
    await iphone.entrar(); await android.entrar(); await panel.entrar();
    organizacion = await (await fetch(`${base}/organizacion`)).json() as Json;
  });

  it('el panel se sirve desde la misma API', async () => {
    const r = await fetch(`${base.replace(/\/api$/, '')}/panel/`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/text\/html/);
  });

  it('altas sin conexión en los dos: nada llega al servidor hasta enviar', async () => {
    iphone.capturar('alta', paciente(iphone, ids.eulalia, { nombre: 'Ma. Eulalia', apellidoPaterno: 'Xicale', apellidoMaterno: 'Ficticia', nacimiento: '1971-05-20' }));
    iphone.capturar('consentimiento', consentimiento(iphone, ids.eulalia));
    iphone.capturar('visita', visita(iphone, ids.eulalia));
    iphone.capturar('estudio', estudio(iphone, ids.eulalia));
    android.capturar('alta', paciente(android, ids.carmen, { nombre: 'Carmen', apellidoPaterno: 'Tlapale', edad: 47, edadEn: '2026-12-20' }));
    android.capturar('consentimiento', consentimiento(android, ids.carmen));
    android.capturar('estudio', estudio(android, ids.carmen));
    expect([iphone.cola.length, android.cola.length]).toEqual([4, 3]);
    expect((await panel.get(`/pacientes/${ids.eulalia}`)).status).toBe(404);
    expect((await panel.get(`/pacientes/${ids.carmen}`)).status).toBe(404);
    // El lote de Android lleva el discriminador primero y el resultado por omisión; el del iPhone, no.
    expect(android.cuerpo()).toMatch(/^\{"protocolo":1,"dispositivo":"android-[^"]+","eventos":\[\{"tipo":"alta","llave"/);
    expect(JSON.parse(android.cuerpo()).eventos[2].estudio.resultado).toBe('pendiente');
    expect(JSON.parse(iphone.cuerpo()).eventos[3].estudio).not.toHaveProperty('resultado');
  });

  it('envío: cada teléfono sube lo suyo y los dos conocen la misma época', async () => {
    expect(estados(await iphone.enviar())).toEqual(['aplicado', 'aplicado', 'aplicado', 'aplicado']);
    expect(estados(await android.enviar())).toEqual(['aplicado', 'aplicado', 'aplicado']);
    expect([iphone.cola.length, android.cola.length]).toEqual([0, 0]);
    expect(iphone.epoca).toBeTruthy();
    expect(android.epoca).toBe(iphone.epoca);
  });

  it('descarga cruzada: cada uno baja lo del otro, y el panel ve lo mismo', async () => {
    const vista = await convergen();
    expect(vista.map((p) => p.id).sort()).toEqual([ids.eulalia, ids.carmen].sort());
    const eulalia = android.fichas.get(ids.eulalia)!, carmen = iphone.fichas.get(ids.carmen)!;
    expect([eulalia.nombre, eulalia.nacimiento, eulalia.visitas.length, eulalia.estudios.length]).toEqual(['Ma. Eulalia', '1971-05-20', 1, 1]);
    expect([carmen.nombre, carmen.edad, carmen.edadEn, carmen.estudios.length]).toEqual(['Carmen', 47, '2026-12-20', 1]);
    for (const id of [ids.eulalia, ids.carmen]) {
      const { status, datos } = await panel.get(`/pacientes/${id}`);
      expect(status).toBe(200);
      const enTelefono = iphone.fichas.get(id)!;
      expect([datos.nombre, datos.apellidoPaterno, datos.version, datos.estudios.length, datos.visitas.length])
        .toEqual([enTelefono.nombre, enTelefono.apellidoPaterno, enTelefono.version, enTelefono.estudios.length, enTelefono.visitas.length]);
      expect(datos.firmaGuardada).toBe(true); // el consentimiento de cada plataforma llegó con su firma
    }
  });

  it('conflicto: los dos corrigen a la misma paciente; gana quien decide coordinación y los dos acaban igual', async () => {
    const version = iphone.fichas.get(ids.eulalia)!.version;
    expect(android.fichas.get(ids.eulalia)!.version).toBe(version);
    iphone.capturar('actualizacion', { pacienteId: ids.eulalia, campos: { municipio: 'San Ficticio' }, versionBase: version, visto: { municipio: null }, autor: iphone.autor });
    const choque = android.capturar('actualizacion', { pacienteId: ids.eulalia, campos: { municipio: 'Santa Inventada' }, versionBase: version, visto: { municipio: null }, autor: android.autor });
    expect(estados(await iphone.enviar())).toEqual(['aplicado']);
    const reenvio = android.cuerpo();
    const [r] = await android.enviar();
    expect(r).toEqual({ llave: choque.llave, estado: 'conflicto', conflictoId: expect.any(String) });
    // No se pisó nada: sigue lo del iPhone, y un conflicto no se queda atorado en la cola del Android.
    expect((await convergen()).find((p) => p.id === ids.eulalia)!.municipio).toBe('San Ficticio');
    expect(android.cola).toEqual([]);
    // Si la respuesta se perdió y el Android lo manda otra vez, es el mismo conflicto y no otro.
    const otraVez = await (await fetch(`${base}/sync`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${android.token}` }, body: reenvio })).json() as Json;
    expect(otraVez.resultados).toEqual([r]);
    const pendientes = (await panel.get('/conflictos')).datos.filter((c: Json) => c.pacienteId === ids.eulalia);
    expect(pendientes.map((c: Json) => c.id)).toEqual([r.conflictoId]);
    const aceptado = await panel.post(`/conflictos/${r.conflictoId}/resolver`, { decision: 'aceptar', visto: { pacienteId: pendientes[0].pacienteId, version: pendientes[0].versionActual } });
    expect(aceptado.status, JSON.stringify(aceptado.datos)).toBe(200);
    const eulalia = (await convergen()).find((p) => p.id === ids.eulalia)!;
    expect(eulalia.municipio).toBe('Santa Inventada');
    expect(eulalia.version).toBeGreaterThan(version + 1);
    expect((await panel.get(`/pacientes/${ids.eulalia}`)).datos.municipio).toBe('Santa Inventada');
    expect((await panel.get('/conflictos')).datos.filter((c: Json) => c.pacienteId === ids.eulalia)).toEqual([]);
  });

  it('duplicado de envío: mandar otra vez lo ya confirmado no repite nada', async () => {
    const antes = await convergen();
    const r = await fetch(`${base}/sync`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${iphone.token}` }, body: iphone.cuerpo(iphone.confirmados) });
    expect(estados((await r.json() as Json).resultados)).toEqual(iphone.confirmados.map(() => 'repetido'));
    expect(await convergen()).toEqual(antes);
  });

  it('duplicado de paciente: el Android da de alta a la misma persona; coordinación las une y los dos lo saben', async () => {
    android.capturar('alta', paciente(android, ids.repetida, { nombre: 'María Eulalia', apellidoPaterno: 'Xicale', apellidoMaterno: 'Fictisia', nacimiento: '1971-05-20' }));
    android.capturar('consentimiento', consentimiento(android, ids.repetida));
    expect(estados(await android.enviar())).toEqual(['aplicado', 'aplicado']);
    expect(android.posiblesDuplicados).toEqual([expect.objectContaining({ pacienteId: ids.repetida, con: ids.eulalia })]);
    const par = (await panel.get('/duplicados')).datos.pares.find((p: Json) => [p.a?.id, p.b?.id].sort().join() === [ids.eulalia, ids.repetida].sort().join());
    expect(par, 'el panel no tiene el par en revisión').toBeTruthy();
    // Antes de saber de la unión, el Android registra una visita en su ficha.
    const enLaRepetida = android.capturar('visita', visita(android, ids.repetida));
    const fichas = Object.fromEntries([par.a, par.b].map((f: Json) => [f.id, f.version]));
    const unidas = await panel.post('/duplicados/resolver', { a: ids.eulalia, b: ids.repetida, decision: 'unir', versiones: { a: fichas[ids.eulalia], b: fichas[ids.repetida] } });
    expect(unidas.status, JSON.stringify(unidas.datos)).toBe(200);
    // La visita capturada sin señal entra, y el servidor dice en qué ficha quedó.
    expect(await android.enviar()).toEqual([{ llave: enLaRepetida.llave, estado: 'aplicado', redirigidoA: ids.eulalia }]);
    const union = { tipo: 'unir', a: ids.eulalia, b: ids.repetida };
    expect(await iphone.bajarDecisiones()).toEqual([union]);
    expect(await android.bajarDecisiones()).toEqual([union]);
    const vista = await convergen();
    expect(vista.filter((p) => !p.fusionadaEn).map((p) => p.id).sort()).toEqual([ids.eulalia, ids.carmen].sort());
    expect(vista.find((p) => p.id === ids.eulalia)!.visitas.map((v: Json) => v.id)).toContain(enLaRepetida.datos.id);
    expect((await panel.get(`/pacientes/${ids.repetida}`)).datos).toMatchObject({ fusionadaEn: ids.eulalia });
  });

  it('cambio de época: se restaura un respaldo; los dos vuelven a mandar lo perdido y lo pendiente, sin duplicar', async () => {
    // El respaldo: toda la base como está ahora.
    const llaves = await valkey.keys('*');
    const respaldo = await Promise.all(llaves.map(async (k) => ({ k, valor: (await valkey.dumpBuffer(k))!, vence: await valkey.pttl(k) })));
    const epocaVieja = iphone.epoca!;
    const antes = await convergen();

    // Después del respaldo: cada teléfono sube algo (confirmado, y que el respaldo no trae)…
    iphone.capturar('alta', paciente(iphone, ids.despues, { nombre: 'Josefina', apellidoPaterno: 'Cuautle', edad: 61 })); // el iPhone la manda sin `edadEn`
    iphone.capturar('consentimiento', consentimiento(iphone, ids.despues));
    const estudioPerdido = android.capturar('estudio', estudio(android, ids.carmen));
    expect(estados(await iphone.enviar())).toEqual(['aplicado', 'aplicado']);
    expect(estados(await android.enviar())).toEqual(['aplicado']);
    // …y captura algo más que todavía no manda.
    const visitaPendiente = iphone.capturar('visita', visita(iphone, ids.despues));
    android.capturar('alta', paciente(android, ids.pendiente, { nombre: 'Tomasa', apellidoPaterno: 'Zempoalteca', edad: 39, edadEn: '2026-12-21' }));
    android.capturar('consentimiento', consentimiento(android, ids.pendiente));
    const [confirmadosIphone, confirmadosAndroid] = [iphone.confirmados.length, android.confirmados.length];

    // Se restaura: la base vuelve al respaldo y cambia de época, que es lo que hace scripts/restaurar.sh. La API arranca de nuevo.
    await terminar(procesoApi);
    await valkey.flushdb();
    for (const { k, valor, vence } of respaldo) await valkey.restore(k, vence > 0 ? vence : 0, valor);
    const epocaNueva = randomUUID().replaceAll('-', '');
    await valkey.set('epoca', epocaNueva);
    await levantarApi();
    await panel.entrar();
    expect((await panel.get(`/pacientes/${ids.despues}`)).status).toBe(404); // se perdió de verdad

    // El iPhone se entera al enviar: 409 con la época nueva, sin aplicar nada, y manda todo desde lo más viejo.
    const conEpocaVieja = await fetch(`${base}/sync`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${iphone.token}` }, body: iphone.cuerpo() });
    expect([conEpocaVieja.status, await conEpocaVieja.json()]).toEqual([409, { error: expect.any(String), epoca: epocaNueva }]);
    expect((await panel.get(`/pacientes/${ids.despues}`)).status).toBe(404);
    const delIphone = await iphone.enviar();
    expect(iphone.enviosConOtraEpoca).toBe(1);
    expect(delIphone.length).toBe(confirmadosIphone + 1);
    expect(estados(delIphone).slice(-3)).toEqual(['aplicado', 'aplicado', 'aplicado']); // alta y firma perdidas, y la visita pendiente
    expect(estados(delIphone).slice(0, -3).every((e) => e === 'repetido' || e === 'conflicto')).toBe(true); // lo que el respaldo ya traía
    expect(delIphone.at(-1)!.llave).toBe(visitaPendiente.llave);

    // El Android se entera al bajar (X-Epoca) y hace lo mismo sin pasar por el 409.
    await android.bajar();
    expect(android.epoca).toBe(epocaNueva);
    expect(android.cola.length).toBe(confirmadosAndroid + 2);
    const delAndroid = await android.enviar();
    expect(android.enviosConOtraEpoca).toBe(0);
    expect(delAndroid.find((r) => r.llave === estudioPerdido.llave)!.estado).toBe('aplicado');
    expect(estados(delAndroid).slice(-2)).toEqual(['aplicado', 'aplicado']);
    expect(delAndroid.filter((r) => r.estado === 'rechazado')).toEqual([]);

    // Nada pendiente, nada perdido, nada repetido.
    expect([iphone.cola, android.cola, [...iphone.rechazados], [...android.rechazados]]).toEqual([[], [], [], []]);
    expect(iphone.epoca).not.toBe(epocaVieja);
    const vista = await convergen();
    const vivas = vista.filter((p) => !p.fusionadaEn);
    expect(vivas.map((p) => p.id).sort()).toEqual([ids.eulalia, ids.carmen, ids.despues, ids.pendiente].sort());
    const de = (id: string) => vista.find((p) => p.id === id)!;
    expect([de(ids.despues).edad, de(ids.despues).visitas.map((v: Json) => v.id)]).toEqual([61, [visitaPendiente.datos.id]]);
    expect(de(ids.carmen).estudios.map((e: Json) => e.id)).toContain(estudioPerdido.datos.id);
    expect(de(ids.carmen).estudios.length).toBe(2);
    // Lo que el respaldo ya traía quedó como estaba: ni una visita ni un estudio de más, y la corrección aceptada sigue.
    for (const p of antes) expect(de(p.id), p.id).toEqual(p.id === ids.carmen ? { ...p, estudios: de(ids.carmen).estudios } : p);
    expect((await panel.get('/conflictos')).datos).toEqual([]);
    for (const id of [ids.despues, ids.pendiente]) expect((await panel.get(`/pacientes/${id}`)).datos).toMatchObject({ id, firmaGuardada: true });
    // Una segunda vuelta ya no cambia nada.
    await iphone.enviar(); await android.enviar();
    expect(await convergen()).toEqual(vista);
  });
});
