// Prueba de caídas de /api/sync: levanta la API en un proceso aparte, la mata con kill -9 a mitad de los envíos y
// reintenta como un teléfono del protocolo 1. Al final compara Valkey, campo por campo, contra lo que se mandó.
//
// Uso:  VALKEY_URL_CAIDAS=redis://127.0.0.1:6379/6 pnpm caidas
//       pnpm caidas --caidas 80 --semilla 7 --api /ruta/a/otra/version/src/index.ts
//
// Usa la DB 6, y solo si está vacía o la dejó a medias esta misma prueba; al terminar la vacía. Solo mata el proceso que levantó.
//
//       VALKEY_URL=… pnpm caidas --llena --contenedor NOMBRE [--caidas 20] [--semilla 7]
//   Los desastres sobre la base que llenó carga:generar: kill -9 a la API y a Valkey, respuestas cortadas a la mitad,
//   memoria que se acaba a mitad de un lote y un respaldo restaurado aparte. Mata y vuelve a prender ese contenedor,
//   después de comprobar que es el Valkey de VALKEY_URL y que ahí solo hay datos de prueba.
//
// Sale con 1 si algo no cuadra: `problemas` dice qué.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { connect, createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Valkey from 'iovalkey';
import { descifrar, reiniciarLlave } from '../src/cifrado';
import { ajustarEstudio, type TEstudio } from '../src/estudio';
import { leerOrganizacion } from '../src/organizacion';
import { decidirSeguimiento, limiteDe } from '../src/reglas';
import { claveComunidad } from '../src/texto';
import { apartarVacia, contenedorDe, crearCuentas, docker, dormir, esperar, exigirDePrueba, MARCA, opcion, puertoLibre, Telefono, type Desenlace, type Ev, type Pedir } from './banco';
import { alUnir, cambiosDeMas, diferencias, fotoBase, fotos, type Foto, type Reg } from './clinico';

const AQUI = dirname(fileURLToPath(import.meta.url));
const ROL = 'coordinacion', LOGIN = 'carga-coord';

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

// --- Lo que capturó un teléfono ------------------------------------------------
type Captura = { marca: string; comunidad: string; eventos: Ev[]; pares: [string, string][]; lote: () => Ev[] };
/** Lotes con de todo: altas repetidas de la misma señora, visita, firma, estudios que chocan y correcciones que chocan. `marca` va en todos sus ids. */
function capturar(r: () => number, marca: string, comunidad: string, eventosPorLote = 100): Captura {
  const c: Captura = { marca, comunidad, eventos: [], pares: [], lote };
  let seq = 0;
  const id = (t: string) => `${t}-${marca}-${String(++seq).padStart(6, '0')}`;
  const silaba = () => 'bcdfglmnprst'[Math.floor(r() * 12)] + 'aeiou'[Math.floor(r() * 5)];
  const palabra = () => silaba() + silaba() + silaba() + silaba();
  const ev = (tipo: string, cuerpo: Record<string, unknown>): Ev => ({ llave: id('llave'), tipo, ...cuerpo });
  function lote() {
    const eventos: Ev[] = [];
    while (eventos.length < eventosPorLote) {
      // Dos altas de la misma señora: tienen que quedar en la cola de duplicados.
      const persona = { nombre: palabra(), apellidoPaterno: palabra(), apellidoMaterno: palabra(), nacimiento: `19${40 + Math.floor(r() * 50)}-0${1 + Math.floor(r() * 9)}-1${Math.floor(r() * 10)}` };
      const [a, b] = [id('paciente'), id('paciente')], creada = '2026-11-21T10:00:00Z';
      const alta = (pid: string) => ev('alta', { paciente: { id: pid, folio: pid, ...persona, comunidad, municipio: 'Uno, Oaxaca', consentimiento: creada, creadaPor: 'enf-1', creada } });
      eventos.push(alta(a));
      c.pares.push([a, b]);
      const visitaId = id('visita');
      eventos.push(ev('visita', { visita: { id: visitaId, pacienteId: a, fecha: '2026-11-21T09:00:00-06:00', comunidad, registradaPor: 'enf-1', estado: 'Oaxaca' } }));
      eventos.push(ev('consentimiento', { consentimiento: { id: id('firma'), pacienteId: a, version: 'ejemplo-1', huellaTexto: 'a'.repeat(64), aceptado: creada, registradoPor: 'enf-1', firma: { metodo: 'dedo', trazos: [Array.from({ length: 40 }, (_, i) => [i / 50, Math.round(r() * 1e4) / 1e4])] } } }));
      for (const [tipo, resultado, clasificacion] of [['mastografia', 'anormal', 'BI-RADS 4'], ['mastografia', 'normal', 'BI-RADS 1'], ['papanicolaou', 'pendiente', undefined]] as const) {
        const e = { id: id('estudio'), pacienteId: a, tipo, fecha: '2026-11-21', resultado, nota: `nota ${palabra()} ${palabra()}`, registradoPor: 'med-1', visitaId, ...(clasificacion ? { clasificacion } : {}) };
        eventos.push(ev('estudio', { estudio: e }));
        // El mismo estudio con otra nota: uno se guarda y el otro queda completo en un conflicto.
        if (clasificacion === 'BI-RADS 1') eventos.push(ev('estudio', { estudio: { ...e, nota: `otra ${e.id}` } }));
      }
      // Dos correcciones desde la misma versión: la primera se aplica, la segunda choca.
      for (const autor of ['enf-1', 'enf-2']) eventos.push(ev('actualizacion', { actualizacion: { pacienteId: a, campos: { municipio: `M ${autor}` }, versionBase: 1, autor } }));
      eventos.push(alta(b));
    }
    c.eventos.push(...eventos);
    return eventos;
  }
  return c;
}

const CONTEOS = { perdidos: 0, duplicados: 0, contenidoDistinto: 0, aMedias: 0, conflictosMal: 0, bitacoraMal: 0, paresFueraDeLaCola: 0, tableroMal: 0 };
type Conteo = typeof CONTEOS;
export type Resultado = Conteo & { caidas: number; lotes: number; eventos: number; segundos: number };
const quedo = (d?: Desenlace) => d?.estado === 'aplicado' || d?.estado === 'repetido';
const PLAZOS = leerOrganizacion().reglas.plazos;
const enTexto = (o: Reg) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]));
const seguir = (e: Reg) => { const regla = decidirSeguimiento(e as TEstudio); return regla ? { [e.id]: { estudioId: e.id, fecha: e.fecha, motivo: regla.motivo, pacienteId: e.pacienteId, tipo: e.tipo, limite: limiteDe(regla, Date.parse(e.fecha), PLAZOS) } } : {}; };

/**
 * Arma, con lo que se mandó y lo que el servidor contestó de cada evento, cómo tiene que estar cada ficha, y la
 * compara completa. Lo que se confirmó tiene que estar una vez y con su contenido; de lo rechazado, no puede haber nada.
 */
async function revisar(db: Valkey, capturas: Captura[], desenlaces: Map<string, Desenlace>, desde = '-'): Promise<{ n: Conteo; detalle: string[] }> {
  const n = { ...CONTEOS }, detalle: string[] = [], mal = (k: keyof Conteo, que: string) => { if (++n[k] <= 5) detalle.push(`${k} · ${que}`); };
  const huellas = new Set(await db.hkeys('huellas'));
  const enCola = new Set(await db.zrange('duplicados', 0, -1)), pendientes = new Set(await db.zrange('conflictos', 0, -1));
  const enBitacora = new Map<string, string[]>();
  for (let de = desde; ;) {
    const filas = await db.xrange('eventos', de, '+', 'COUNT', 5000) as [string, string[]][];
    for (const [, c] of filas) { const i = c.indexOf('llave'); if (i % 2 === 0) enBitacora.set(c[i + 1], [...(enBitacora.get(c[i + 1]) ?? []), c[c.indexOf('tipo') + 1]]); }
    if (filas.length < 5000) break;
    de = `(${filas[filas.length - 1][0]}`;
  }
  for (const c of capturas) {
    const deFicha = new Map<string, Foto>(), tablero: Record<string, number> = { altas: 0, estudios: 0, anormales: 0, duplicados: 0 };
    const vacia = (): Foto => ({ ficha: {}, estudios: [], visitas: [], firmas: [], duenas: {}, seguimiento: {}, patologia: {}, indices: { todas: false, comunidad: false, bloques: 'ninguno', vector: false }, distintas: [] });
    const suma = (k: string) => { tablero[k] = (tablero[k] ?? 0) + 1; };
    // Solo se mandan a chocar el mismo estudio dos veces y dos correcciones de la misma ficha: de cada pareja entra una.
    const pareja = (ev: Ev) => `${ev.tipo} ${ev.tipo === 'actualizacion' ? ev.actualizacion.pacienteId : (ev[ev.tipo] ?? ev.paciente).id}`;
    const entraron = new Map<string, number>();
    for (const ev of c.eventos) if (quedo(desenlaces.get(ev.llave))) entraron.set(pareja(ev), (entraron.get(pareja(ev)) ?? 0) + 1);
    for (const [cual, veces] of entraron) if (veces > 1) mal('conflictosMal', `${cual} entró ${veces} veces y tenía que chocar`);
    for (const ev of c.eventos) {
      const d = desenlaces.get(ev.llave), dato = ev[ev.tipo] ?? ev.paciente, pid = (ev.tipo === 'alta' ? dato.id : dato.pacienteId) as string;
      if (!deFicha.has(pid)) deFicha.set(pid, vacia());
      const f = deFicha.get(pid)!, renglones = enBitacora.get(ev.llave) ?? [];
      const seDebe = quedo(d) ? ev.tipo : d?.estado === 'conflicto' ? 'conflicto' : null;
      if (renglones.join() !== (seDebe ?? '')) mal('bitacoraMal', `${ev.llave} (${ev.tipo}, ${d?.estado ?? 'sin respuesta'}) tiene [${renglones}]`);
      if (d?.estado === 'conflicto') {
        const h = await db.hgetall(`conflicto:${d.conflictoId}`), propuesto = h.propuesto ? JSON.parse(descifrar(h.propuesto)) : null;
        const difiere = diferencias(ev.tipo === 'actualizacion' ? dato.campos : dato, propuesto);
        if (!pendientes.has(d.conflictoId!) || difiere.length) mal('conflictosMal', `${ev.llave}: ${difiere[0] ?? 'no está pendiente'}`);
        if (h.pacienteId !== pid) mal('conflictosMal', `${ev.llave}: es de ${pid} y quedó a nombre de ${h.pacienteId}`);
        if (!entraron.has(pareja(ev))) mal('conflictosMal', `${ev.llave}: chocó sin que hubiera entrado otro ${pareja(ev)}`);
        continue;
      }
      if (!quedo(d)) { // lo que no entró no deja ni un rastro
        const yaQuedo = c.eventos.some((x) => x !== ev && x.tipo === ev.tipo && quedo(desenlaces.get(x.llave)) && (x[x.tipo] ?? x.paciente).id === dato.id);
        if (ev.tipo !== 'actualizacion' && !yaQuedo && (huellas.has(`${ev.tipo}:${dato.id}`) || await db.hexists('estudios:paciente', dato.id) || await db.exists(`visita:${dato.id}`, `consentimiento:${dato.id}`))) mal('aMedias', `${ev.llave} se rechazó y dejó algo de ${ev.tipo} ${dato.id}`);
        continue;
      }
      if (ev.tipo === 'alta') { f.ficha = { ...enTexto(dato), version: '1' }; f.indices = { todas: true, comunidad: true, bloques: 'todos', vector: true }; suma('altas'); }
      if (ev.tipo === 'actualizacion') f.ficha = { ...f.ficha, ...enTexto(dato.campos), version: String(Number(f.ficha.version) + 1) };
      if (ev.tipo === 'visita') f.visitas.push({ ...dato, orden: Date.parse(dato.fecha) });
      if (ev.tipo === 'consentimiento') f.firmas.push({ ...dato, firma: JSON.stringify(dato.firma), sincronizo: LOGIN, orden: Date.parse(dato.aceptado) });
      if (ev.tipo === 'estudio') {
        const e = ajustarEstudio(ROL, dato);
        f.estudios.push(e); f.duenas[e.id] = pid; Object.assign(f.seguimiento, seguir(e));
        if (e.etapa === 'en-laboratorio') f.patologia[e.id] = Date.parse(e.fecha);
        suma('estudios'); suma(`tipo:${e.tipo}`); if (e.resultado === 'anormal') suma('anormales');
      }
    }
    const reales = await fotos(db, [...deFicha.keys()]);
    for (const [pid, esperada] of deFicha) {
      const real = reales.get(pid)!;
      for (const x of real.firmas) delete x.textoDesconocido; // el texto de estas firmas no es de la organización
      const ids = (xs: Reg[]) => xs.map((x) => x.id as string);
      for (const k of ['estudios', 'visitas', 'firmas'] as const) {
        const hay = ids(real[k]), debe = ids(esperada[k]);
        for (const x of debe) if (!hay.includes(x)) mal('perdidos', `${k} ${x}`);
        if (hay.length > new Set(hay).size) mal('duplicados', `${k} de ${pid}`);
        for (const x of hay) if (!debe.includes(x)) mal('aMedias', `${k} ${x} está y no se confirmó`);
      }
      if (esperada.ficha.id && !real.ficha.id) { mal('perdidos', `ficha ${pid}`); continue; }
      // Un estudio que se rechazó sin memoria entra después que su hermano: el orden guardado cambia y no falta nada.
      const porId = (f: Foto) => ({ ...f, estudios: [...f.estudios].sort((x, y) => (x.id < y.id ? -1 : 1)) });
      const difiere = diferencias(porId({ ...esperada, distintas: real.distintas }), porId(real));
      if (difiere.length) mal(esperada.ficha.id ? 'contenidoDistinto' : 'aMedias', `${pid} · ${difiere.slice(0, 2).join(' · ')}`);
    }
    for (const [a, b] of c.pares) {
      const par = `duplicado:${[a, b].sort().join('|')}`, debe = !!deFicha.get(a)?.ficha.id && !!deFicha.get(b)?.ficha.id;
      if (debe !== enCola.has(par)) mal(debe ? 'paresFueraDeLaCola' : 'aMedias', par);
    }
    tablero.duplicados = [...enCola].filter((k) => k.includes(`-${c.marca}-`)).length;
    const real: Record<string, number> = {};
    for (const k of await db.keys(`jornada:${claveComunidad(c.comunidad)}:*`)) for (const [campo, x] of Object.entries(await db.hgetall(k))) real[campo] = (real[campo] ?? 0) + Number(x);
    const difiere = diferencias(tablero, { altas: 0, estudios: 0, anormales: 0, duplicados: 0, ...real });
    if (difiere.length) mal('tableroMal', `${c.comunidad} · ${difiere.join(' · ')}`);
  }
  return { n, detalle };
}

// --- La API en su propio proceso --------------------------------------------------
function servidor(entrada: string, puerto: number, clave: string, aviso: (texto: string) => void = () => {}) {
  let api: ChildProcess | undefined, salida = '';
  const muerta = () => !api || api.exitCode !== null || api.signalCode !== null;
  return {
    muerta,
    /** `lista`: además de contestar, terminó de poner la base al día. */
    async levantar(url: string, lista = false) {
      salida = '';
      const esta = api = spawn(process.execPath, ['--max-old-space-size=256', '--import', 'tsx', entrada], {
        cwd: resolve(AQUI, '..'), stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NODE_ENV: 'development', PORT: String(puerto), VALKEY_URL: url, CLAVE_DATOS: clave, ORGANIZACION: 'ejemplo', ASISTENTE_BIN: '/no-existe', NODE_OPTIONS: '' },
      });
      for (const x of [esta.stdout!, esta.stderr!]) x.on('data', (d) => { salida = (salida + d).slice(-4000); });
      await esperar('la API no respondió', async () => {
        if (muerta()) return true;
        return (await fetch(`http://127.0.0.1:${puerto}/api/salud`)).ok && (!lista || /\[busqueda\] motor/.test(salida));
      }, 300_000);
      if (muerta()) { aviso(salida); throw new Error(`la API no arrancó:\n${salida}`); }
    },
    matar: () => new Promise<void>((ok) => { if (muerta()) return ok(); api!.once('exit', () => ok()); process.kill(api!.pid!, 'SIGKILL'); }),
  };
}
function cliente(sesion: { token: string }, puerto: number): Pedir {
  return async (metodo, ruta, cuerpo) => {
    try {
      const x = await fetch(`http://127.0.0.1:${puerto}/api${ruta}`, { method: metodo, headers: { 'content-type': 'application/json', connection: 'close', authorization: `Bearer ${sesion.token}` }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo), signal: AbortSignal.timeout(60_000) });
      const texto = await x.text(); // si se corta a la mitad, lanza: como si no hubiera contestado
      let datos = null; try { datos = JSON.parse(texto); } catch { if (x.ok) return { status: 0, datos }; }
      return { status: x.status, datos };
    } catch { return { status: 0, datos: null }; }
  };
}
async function entrar(puerto: number, cuenta: { usuario: string; contrasena: string }) {
  const pedir = () => fetch(`http://127.0.0.1:${puerto}/api/sesion`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuenta) });
  let x = await pedir();
  // Recién arrancada contesta 503 mientras comprueba la llave.
  for (let i = 0; x.status === 503 && i < 600; i++) { await new Promise((r) => setTimeout(r, 200)); x = await pedir(); }
  if (!x.ok) throw new Error(`no se pudo entrar (${x.status})`);
  return (await x.json() as { token: string }).token;
}
const usarLlave = (clave: string) => { process.env.CLAVE_DATOS = clave; reiniciarLlave(); };

export async function correrCaidas(o: { url: string; caidas?: number; semilla?: number; entrada?: string; eventosPorLote?: number }): Promise<Resultado> {
  if (!/^rediss?:\/\/[^/?#]+\/6$/.test(o.url)) throw new Error('La prueba de caídas borra su base: usa la DB 6 (…/6).');
  const { caidas = 50, semilla = 1, entrada = resolve(AQUI, '../src/index.ts'), eventosPorLote = 100 } = o;
  const r = azar(semilla), inicio = performance.now(), db = new Valkey(o.url), llaveAntes = process.env.CLAVE_DATOS;
  try {
    // Una corrida que se interrumpió deja su marca: eso sí se borra. Lo de cualquier otra base, no.
    if (await db.exists(MARCA)) { await exigirDePrueba(db); await db.flushdb(); }
    const { clave } = await apartarVacia(db);
    usarLlave(clave);
    const cuentas = await crearCuentas(db), puerto = await puertoLibre(), api = servidor(entrada, puerto, clave), sesion = { token: '' };
    const captura = capturar(r, `${semilla}`, 'Caidas', eventosPorLote), telefono = new Telefono('tel-caidas', cliente(sesion, puerto), false);
    let hechas = 0, lotes = 0, duracion = 150;
    try {
      await api.levantar(o.url);
      sesion.token = await entrar(puerto, cuentas[ROL]);
      while (hechas < caidas) {
        telefono.cola.push(...captura.lote());
        lotes++;
        for (let intento = 0; telefono.cola.length; intento++) {
          if (intento > 400) throw new Error(`un lote no entró en 400 intentos: ¿otra prueba está usando la DB 6? (${JSON.stringify(telefono.cuenta)})`);
          const t0 = performance.now(); let llego = false;
          const envio = telefono.subir(500).finally(() => { llego = true; });
          // Uno de cada cuatro intentos se deja vivir, para medir cuánto tarda un lote.
          if (hechas < caidas && r() < 0.75) {
            await dormir(r() * duracion);
            if (!llego) hechas++;
            await api.matar(); await api.levantar(o.url);
          }
          if (await envio && !intento) duracion = Math.max(20, performance.now() - t0);
          if (telefono.definitivos.length) throw new Error(`el servidor rechazó algo que no se arregla reenviando: ${telefono.definitivos[0]}`);
        }
      }
    } finally { await api.matar(); }
    const { n, detalle } = await revisar(db, [captura], telefono.desenlaces);
    if (detalle.length) console.error(detalle.join('\n'));
    await db.flushdb();
    return { caidas: hechas, lotes, eventos: captura.eventos.length, ...n, segundos: Math.round((performance.now() - inicio) / 100) / 10 };
  } finally {
    if (llaveAntes === undefined) delete process.env.CLAVE_DATOS; else process.env.CLAVE_DATOS = llaveAntes;
    reiniciarLlave();
    db.disconnect();
  }
}

// --- Con la base llena ---------------------------------------------------------
/** Deja pasar todo entre el teléfono y la API, y a veces corta cuando ya viene la respuesta: el lote quedó y nadie lo supo. */
async function redMala(destino: number, r: () => number) {
  let cortes = 0, mala = true;
  const s = createServer((cliente) => {
    const api = connect(destino, '127.0.0.1'), cortar = mala && r() < 0.3;
    cliente.on('error', () => api.destroy()).on('close', () => api.destroy());
    api.on('error', () => cliente.destroy()).on('close', () => cliente.destroy());
    cliente.pipe(api);
    api.on('data', (d: Buffer) => { if (!cortar) { cliente.write(d); return; } cortes++; cliente.write(d.subarray(0, 40)); setTimeout(() => cliente.destroy(), 5); });
  });
  const puerto = await puertoLibre();
  await new Promise<void>((ok) => s.listen(puerto, '127.0.0.1', ok));
  return { puerto, cortes: () => cortes, arreglar: () => { mala = false; }, cerrar: () => s.close() };
}

/** Lo que decide coordinación en el panel mientras todo se cae. `estado`: null si no se llegó a mandar. */
type Decision = { tipo: 'unir' | 'separar' | 'aceptar' | 'rechazar'; a: string; b: string; conflicto?: string; visto?: object; estado: 'hecha' | null };

export async function correrLlena(o: { url: string; contenedor: string; caidas?: number; semilla?: number; entrada?: string; avisar?: (texto: string) => void }) {
  const { url, caidas = 20, semilla = Date.now() % 1e6, entrada = resolve(AQUI, '../src/index.ts'), avisar = () => {} } = o;
  const db = new Valkey(url, { maxRetriesPerRequest: null, retryStrategy: () => 50 });
  db.on('error', () => {}); // lo matamos a propósito
  const problemas: string[] = [], informe: Record<string, unknown> = { semilla };
  const anotar = (donde: string, { n, detalle }: Awaited<ReturnType<typeof revisar>>) => { problemas.push(...detalle.map((d) => `${donde}: ${d}`)); return n; };
  let api: ReturnType<typeof servidor> | undefined, red: Awaited<ReturnType<typeof redMala>> | undefined;
  try {
    // Antes de escribir o matar nada: que la base sea de prueba y que ese contenedor sea ella.
    const { clave } = await exigirDePrueba(db, { lista: true }), contenedor = await contenedorDe(db, o.contenedor);
    const config = async (k: string) => (await db.config('GET', k) as string[])[1];
    if (await config('appendonly') !== 'yes') throw new Error('ese Valkey no guarda en disco (appendonly no): matarlo borraría la base');
    usarLlave(clave);
    const puerto = await puertoLibre(), r = azar(semilla), sesion = { token: '' }, directo = cliente(sesion, puerto);
    api = servidor(entrada, puerto, clave);
    Object.assign(informe, { appendfsync: await config('appendfsync'), pacientes: await db.scard('pacientes') });
    await api.levantar(url, true);
    sesion.token = await entrar(puerto, (await crearCuentas(db))[ROL]);
    red = await redMala(puerto, r);
    const porRed = cliente(sesion, red.puerto);
    // 1. Caídas de la API y de Valkey, por turnos, mientras entran lotes, uniones, separaciones y conflictos resueltos.
    // Cada ficha aparece en una sola decisión: así se sabe exactamente cómo tiene que quedar.
    const usadas = new Set<string>(), libres = (...ids: string[]) => ids.every((x) => !usadas.has(x)) && ids.every((x) => usadas.add(x));
    const lista = (await directo('GET', '/conflictos')).datos as Reg[], decisiones: Decision[] = [];
    for (const cf of lista) if (decisiones.length < 40 && cf.propuesto !== null && libres(cf.pacienteId)) decisiones.push({ tipo: decisiones.length % 2 && cf.tipo !== 'visita' ? 'aceptar' : 'rechazar', a: cf.pacienteId, b: '', conflicto: cf.id, visto: { pacienteId: cf.pacienteId, version: cf.versionActual }, estado: null });
    let nPares = 0;
    for (const k of await db.zrandmember('duplicados', 200) as unknown as string[]) {
      const [a, b] = await db.hmget(k, 'a', 'b') as string[];
      if (nPares < 60 && libres(a, b)) decisiones.push({ tipo: ++nPares % 4 ? 'unir' : 'separar', a, b, estado: null });
    }
    // Las dos fichas de cada par llegan con todo lo que una unión tiene que mover: una visita, una firma, un estudio
    // con nota en seguimiento y otro esperando a patología. Entre las que hay, casi ninguna lo trae.
    const surtir = new Telefono('tel-surtir', directo);
    for (const [i, id] of decisiones.filter((d) => !d.conflicto).flatMap((d) => [d.a, d.b]).entries()) {
      const c = capturar(azar(semilla + 1000 + i), `${semilla}s${i}`, 'Surtir', 1), propios = c.lote();
      surtir.cola.push(...propios.filter((e, j) => !['alta', 'actualizacion'].includes(e.tipo) && !propios.slice(0, j).some((x) => x.tipo === 'estudio' && x.estudio.id === e.estudio?.id)).map((e) => ({ ...e, [e.tipo]: { ...e[e.tipo], pacienteId: id } })));
    }
    await surtir.sincronizar();
    if (surtir.definitivos.length) throw new Error(`no se pudieron surtir los pares: ${surtir.definitivos[0]}`);
    avisar('foto de todo el contenido clínico');
    const antes = await fotoBase(db), finBitacora = antes.bitacora.hasta;
    const guardar = [...decisiones.splice(decisiones.findIndex((d) => d.tipo === 'unir'), 1)]; // una unión queda para después del respaldo
    const previas = await fotos(db, [...usadas]), hConflictos = new Map(await Promise.all(decisiones.filter((d) => d.conflicto).map(async (d) => [d.conflicto!, await db.hgetall(`conflicto:${d.conflicto}`)] as const)));
    const decidir = (pedir: Pedir, d: Decision) => (d.conflicto
      ? pedir('POST', `/conflictos/${d.conflicto}/resolver`, d.tipo === 'aceptar' ? { decision: 'aceptar', visto: d.visto } : { decision: 'rechazar' })
      : pedir('POST', '/duplicados/resolver', { a: d.a, b: d.b, decision: d.tipo }));
    let sigue = true, lotes = 0;
    const mitades = [decisiones.filter((d) => d.conflicto), decisiones.filter((d) => !d.conflicto)];
    const telefonos = Array.from({ length: 4 }, (_, t) => ({ c: capturar(azar(semilla + t), `${semilla}${t}`, `Llena ${semilla} ${t}`), t: new Telefono(`tel-llena-${t}`, porRed) }));
    const trabajo = Promise.all([
      ...telefonos.map(async ({ c, t }) => { while (sigue) { t.cola.push(...c.lote()); await t.sincronizar(300_000); lotes++; } }),
      ...mitades.map(async (suyas) => {
        for (const d of suyas) {
          if (!sigue) break;
          for (let intento = 0; !d.estado; intento++) {
            const { status, datos } = await decidir(porRed, d);
            // 404 en un reintento: el conflicto ya se había cerrado y la respuesta se perdió. Abajo se comprueba que así fue.
            if (status === 200 || (status === 404 && d.conflicto && intento)) d.estado = 'hecha';
            else if (status >= 400 && status < 500) { problemas.push(`caídas: ${d.tipo} contestó ${status} ${JSON.stringify(datos)}`); break; } else await dormir(200);
          }
          await dormir(r() * 300);
        }
      }),
    ]);
    trabajo.catch(() => {}); // se revisa abajo; que no tumbe el proceso antes de volver a prender Valkey
    const deValkey: number[] = [];
    for (let i = 0; i < caidas; i++) {
      await dormir(200 + r() * 1500);
      if (i % 2) {
        docker('kill', '-s', 'KILL', contenedor.id);
        const t0 = performance.now();
        docker('start', contenedor.id);
        await esperar('Valkey no volvió', async () => await db.call('PING') === 'PONG', 300_000);
        deValkey.push(Math.round(performance.now() - t0));
      }
      if (!(i % 2) || api.muerta()) { await api.matar(); await api.levantar(url); }
    }
    sigue = false; red.arreglar(); await trabajo;
    avisar(`${caidas} caídas; se compara todo`);
    const desenlaces = new Map(telefonos.flatMap(({ t }) => [...t.desenlaces]));
    for (const { t } of telefonos) problemas.push(...t.definitivos.map((x) => `caídas: rechazo definitivo ${x}`));
    const malas = anotar('caídas', await revisar(db, telefonos.map((x) => x.c), desenlaces, `(${finBitacora}`));
    problemas.push(...await revisarDecisiones(db, decisiones, previas, hConflictos, antes, finBitacora));
    problemas.push(...cambiosDeMas(antes, await fotoBase(db, antes), new Set([...decisiones.filter((d) => d.estado).flatMap((d) => [d.a, d.b, d.conflicto ?? ''])])).map((x) => `caídas: ${x}`));
    const hechas = (t: Decision['tipo']) => decisiones.filter((d) => d.tipo === t && d.estado).length;
    informe.caidas = {
      api: Math.ceil(caidas / 2), valkey: deValkey.length, cortesDeRed: red.cortes(), lotes, eventos: telefonos.reduce((n, x) => n + x.c.eventos.length, 0),
      uniones: hechas('unir'), separaciones: hechas('separar'), conflictosAceptados: hechas('aceptar'), conflictosRechazados: hechas('rechazar'), fichasComparadas: antes.pacientes.size, valkeyVuelveMs: deValkey, malas,
    };
    if (!hechas('unir') || !hechas('aceptar') || !red.cortes()) problemas.push('caídas: no alcanzó a pasar una unión, un conflicto aceptado y un corte de red; sube --caidas');

    // 2. La memoria se acaba a mitad de un lote, con los dos protocolos. Lo que entró se queda completo, de lo demás no hay nada, y al haber lugar entra una vez.
    const tope = await config('maxmemory'), usada = async () => Number(/^used_memory:(\d+)/m.exec(await db.info('memory'))![1]);
    /** Busca cuánto lugar dejar para que el lote se quede a medias: no se sabe de antemano. */
    const llenar = async <T>(mandar: (i: number) => Promise<T>, aMedias: (x: T) => boolean) => {
      let lugar = 65536;
      for (let i = 0; i < 14; i++) {
        await db.config('SET', 'maxmemory', String(await usada() + lugar));
        try {
          const x = await mandar(i), lectura = (await directo('GET', '/estadisticas')).status;
          if (aMedias(x)) return { x, lugar, intentos: i + 1, lectura };
          lugar = Math.round(lugar * (completo(x) ? 0.6 : 1.7));
        } finally { await db.config('SET', 'maxmemory', tope); }
      }
      throw new Error('memoria: en 14 intentos ningún lote se quedó a medias');
    };
    const completo = (x: unknown) => (x as { entraron: number }).entraron > 0;
    const nuevo = (i: number) => { const c = capturar(azar(semilla + 100 + i), `${semilla}m${i}`, `Memoria ${semilla} ${i}`), t = new Telefono(`tel-memoria-${i}`, directo); t.cola.push(...c.lote()); return { c, t }; };
    const uno = await llenar(async (i) => {
      const x = nuevo(i), res = await x.t.subir(500), rechazados = res?.filter((d) => d.estado === 'rechazado') ?? [];
      return { ...x, status: res ? 200 : 500, entraron: res ? res.length - rechazados.length : 0, rechazados };
    }, (x) => x.entraron > 0 && x.rechazados.length > 0);
    const aLaMitad = anotar('memoria, a la mitad', await revisar(db, [uno.x.c], uno.x.t.desenlaces, `(${finBitacora}`));
    problemas.push(...uno.x.t.definitivos.map((x) => `memoria: rechazo definitivo ${x}`));
    if (uno.lectura !== 200) problemas.push(`memoria: llena no dejó leer (${uno.lectura})`);
    await uno.x.t.sincronizar();
    // La app instalada no manda `protocolo` ni firmas: contesta por el lote entero, y lo que entró antes del error se queda.
    const viejo = await llenar(async (i) => {
      const { c } = nuevo(50 + i), eventos = c.eventos.filter((e) => e.tipo !== 'consentimiento'), desdeAqui = await db.xlen('eventos');
      c.eventos = eventos;
      const { status } = await directo('POST', '/sync', { dispositivo: 'tel-viejo', eventos });
      return { c, status, entraron: await db.xlen('eventos') - desdeAqui };
    }, (x) => x.status !== 200 && x.entraron > 0);
    const reenvio = await directo('POST', '/sync', { dispositivo: 'tel-viejo', eventos: viejo.x.c.eventos });
    if (reenvio.status !== 200 || reenvio.datos.aplicados + reenvio.datos.repetidos !== viejo.x.c.eventos.length || reenvio.datos.repetidos < viejo.x.entraron) problemas.push(`memoria, sin protocolo: el reenvío contestó ${reenvio.status} ${JSON.stringify({ ...reenvio.datos, posiblesDuplicados: undefined }).slice(0, 200)}`);
    // La app instalada ya no vuelve a mandar nada: con ese 200 todo tiene que estar, sin otro envío que lo complete.
    // No dice cuáles chocaron: eso se lee de la bitácora, sin escribir. De lo demás tiene que estar su contenido.
    const confirmados = new Map(viejo.x.c.eventos.map((e): [string, Desenlace] => [e.llave, { estado: 'aplicado' }]));
    for (const [, c] of await db.xrange('eventos', `(${finBitacora}`, '+') as [string, string[]][]) {
      const f = Object.fromEntries(Array.from({ length: c.length / 2 }, (_, i) => [c[2 * i], c[2 * i + 1]]));
      if (f.tipo === 'conflicto' && confirmados.has(f.llave)) confirmados.set(f.llave, { estado: 'conflicto', conflictoId: f.conflictoId });
    }
    informe.memoriaLlena = {
      protocolo1: { estado: uno.x.status, aplicados: uno.x.entraron, rechazados: uno.x.rechazados.length, motivos: [...new Set(uno.x.rechazados.map((d) => d.motivo))], lectura: uno.lectura, intentos: uno.intentos, aLaMitad },
      sinProtocolo: { estado: viejo.x.status, yaHabianEntrado: viejo.x.entraron, de: viejo.x.c.eventos.length, lectura: viejo.lectura },
      alHaberLugar: anotar('memoria, al haber lugar', await revisar(db, [uno.x.c, viejo.x.c], new Map([...uno.x.t.desenlaces, ...confirmados]), `(${finBitacora}`)),
    };
    // Abrir una ficha deja un renglón en la bitácora de lecturas, que es una escritura: con la memoria llena del todo
    // no se puede anotar y la ficha no se entrega (503). Lo que no lleva fichas se sigue leyendo, /api/salud lo dice,
    // y al haber lugar se entrega otra vez sin reiniciar nada.
    const unaFicha = await db.srandmember('pacientes'), abrir = async () => (await directo('GET', `/pacientes/${unaFicha}`)).status, salud = async () => (await directo('GET', '/salud')).datos?.lecturas?.ok;
    const fichaAntes = await abrir();
    await db.config('SET', 'maxmemory', '1');
    let fichaLlena: number, totalesLlena: number, saludLlena: unknown;
    try { fichaLlena = await abrir(); totalesLlena = (await directo('GET', '/estadisticas')).status; saludLlena = await salud(); } finally { await db.config('SET', 'maxmemory', tope); }
    const fichaDespues = await abrir(), saludDespues = await salud();
    informe.fichaConMemoriaLlena = { antes: fichaAntes, llena: fichaLlena, totalesLlena, saludLlena, alHaberLugar: fichaDespues, saludAlHaberLugar: saludDespues };
    if (fichaAntes !== 200 || fichaDespues !== 200 || saludDespues !== true) problemas.push(`memoria: la ficha no se abre con lugar (${fichaAntes}, ${fichaDespues}, salud ${saludDespues})`);
    if (fichaLlena !== 503 || saludLlena !== false) problemas.push(`memoria: llena, abrir una ficha contestó ${fichaLlena} y /api/salud lecturas.ok=${saludLlena}; se esperaba 503 y false`);
    if (totalesLlena !== 200) problemas.push(`memoria: llena no dejó leer los totales (${totalesLlena})`);
    avisar('memoria llena, lista');

    informe.respaldo = await probarRespaldo();
    avisar('respaldo restaurado, listo');

    // 3. Un respaldo hecho mientras entran lotes, restaurado aparte. Al teléfono no se le dice nada: tiene que darse cuenta solo.
    async function probarRespaldo() {
      const [constante, viejito, otro] = [0, 1, 2].map((i) => ({ c: capturar(azar(semilla + 200 + i), `${semilla}r${i}`, `Respaldo ${semilla} ${i}`), t: new Telefono(`tel-respaldo-${i}`, directo) }));
      const mandar = async (x: typeof constante, n: number) => { for (let i = 0; i < n; i++) { x.t.cola.push(...x.c.lote()); await x.t.sincronizar(); } };
      await mandar(constante, 2);
      const foto = await fotoBase(db), archivo = `respaldo-${randomUUID()}.rdb`;
      let copiando = true;
      const mientras = (async () => { while (copiando) await mandar(otro, 1); })();
      mientras.catch(() => {}); // se espera abajo
      let t0 = performance.now();
      const respaldar = new Promise<void>((ok, no) => { const p = spawn('docker', ['exec', contenedor.id, 'valkey-cli', '--rdb', `/data/${archivo}`], { stdio: 'ignore' }); p.on('error', no).on('exit', (x) => (x ? no(new Error(`el respaldo salió con ${x}`)) : ok())); });
      try { await respaldar; } finally { copiando = false; await mientras; }
      const respaldoS = (performance.now() - t0) / 1000, mb = Number(docker('exec', contenedor.id, 'stat', '-c', '%s', `/data/${archivo}`)) / 1048576;
      // Después del respaldo: más lotes, uno que se confirmó hace más de siete días y una unión que se decidió en el panel.
      await mandar(constante, 2); await mandar(viejito, 1);
      for (const x of viejito.t.confirmados) x.cuando -= 8 * 864e5;
      for (const d of guardar) if ((await decidir(directo, d)).status !== 200) problemas.push('respaldo: la unión de después del respaldo no entró');
      await constante.t.bajarDecisiones();
      await api!.matar();

      const otroPuerto = await puertoLibre(), otra = `redis://127.0.0.1:${otroPuerto}`;
      t0 = performance.now();
      const id = docker('create', '--name', `${contenedor.nombre}-restaurada-${randomUUID().slice(0, 8)}`, '-p', `127.0.0.1:${otroPuerto}:6379`, contenedor.imagen, 'valkey-server', '--save', '', '--appendonly', 'no', '--dbfilename', archivo);
      let copia: Valkey | undefined;
      try {
        await new Promise<void>((ok, no) => {
          const de = spawn('docker', ['cp', `${contenedor.id}:/data/${archivo}`, '-'], { stdio: ['ignore', 'pipe', 'ignore'] }), a = spawn('docker', ['cp', '-', `${id}:/data/`], { stdio: ['pipe', 'ignore', 'pipe'] });
          let error = ''; a.stderr.on('data', (d) => { error += d; });
          de.stdout.pipe(a.stdin).on('error', no);
          a.on('error', no).on('exit', (x) => (x ? no(new Error(`no se pudo copiar el respaldo: ${error}`)) : ok()));
        });
        docker('start', id);
        copia = new Valkey(otra, { maxRetriesPerRequest: null, retryStrategy: () => 50 }); copia.on('error', () => {});
        await esperar('la copia restaurada no contestó', async () => {
          if (docker('inspect', '--format', '{{.State.Running}}', id) !== 'true') throw new Error('la copia no arrancó');
          return await copia!.call('PING') === 'PONG';
        }, 300_000);
        await copia.set('epoca', randomUUID()); // es lo que hace scripts/restaurar.sh
        await api!.levantar(otra, true);
        const restaurarS = (performance.now() - t0) / 1000;
        problemas.push(...cambiosDeMas(foto, await fotoBase(copia, foto)).map((x) => `respaldo restaurado: ${x}`));
        const faltan = async (c: Captura) => { let n = 0; for (const e of c.eventos) if (e.tipo === 'alta' && !(await copia!.exists(`paciente:${e.paciente.id}`))) n++; return n; };
        const faltaban = await faltan(constante.c);
        sesion.token = await entrar(puerto, (await crearCuentas(copia))[ROL]);
        // La app se cerró y se volvió a abrir; en la cola no hay nada. Sincroniza como cualquier día.
        const tels = [constante, otro, viejito].map((x) => ({ c: x.c, t: x.t.reabrir(directo) })), enCola = tels.reduce((n, x) => n + x.t.cola.length, 0);
        for (const { t } of tels) await t.sincronizar();
        const epocas = tels.map((x) => x.t.cuenta.cambiosDeEpoca), noVuelven = await faltan(viejito.c);
        const malas = anotar('respaldo', await revisar(copia, [constante.c, otro.c], new Map(tels.slice(0, 2).flatMap((x) => [...x.t.desenlaces])), `(${finBitacora}`));
        const enBase = (await copia.xrange('decisiones', '-', '+') as [string, string[]][]).map(([, c]: [string, string[]]) => `${c[1]} ${c[3]} ${c[5]}`).join(), enTel = tels[0].t.decisiones.map((d: { tipo: string; a: string; b: string }) => `${d.tipo} ${d.a} ${d.b}`).join();
        if (epocas.some((x) => x !== 1)) problemas.push(`respaldo: no todos los teléfonos notaron el cambio de época una vez (${epocas})`);
        if (enCola || !faltaban) problemas.push(`respaldo: la prueba no probó nada (en cola ${enCola}, faltaban ${faltaban})`);
        if (enBase !== enTel) problemas.push('respaldo: el teléfono no reconstruyó la lista de decisiones');
        const unionPerdida = guardar.length > 0 && !(await copia.hget(`paciente:${guardar[0].b}`, 'fusionadaEn'));
        return {
          segundos: +respaldoS.toFixed(1), mb: Math.round(mb), restaurarYArrancarS: +restaurarS.toFixed(1), fichasComparadas: foto.pacientes.size,
          altasQueFaltabanAlRestaurar: faltaban, malas,
          noVuelven: { altasConfirmadasHaceMasDe7Dias: noVuelven, unionDecididaDespuesDelRespaldo: unionPerdida },
        };
      } finally {
        copia?.disconnect();
        docker('rm', '-f', '-v', id); docker('exec', contenedor.id, 'rm', '-f', `/data/${archivo}`);
      }
    }
  } finally { red?.cerrar(); await api?.matar(); db.disconnect(); }
  return { ...informe, problemas };
}

/** Cada decisión quedó completa o no pasó: las dos fichas enteras, su renglón en `decisiones`, uno en la bitácora y nada en la cola. */
async function revisarDecisiones(db: Valkey, decisiones: Decision[], previas: Map<string, Foto>, hConflictos: Map<string, Record<string, string>>, antes: { decisiones: { hasta: string } }, finBitacora: string) {
  const out: string[] = [], ahora = await fotos(db, decisiones.flatMap((d) => [d.a, d.b].filter(Boolean)));
  const cuantas = new Map<string, number>(), contar = (k: string) => cuantas.set(k, (cuantas.get(k) ?? 0) + 1);
  for (const [, c] of await db.xrange('decisiones', `(${antes.decisiones.hasta}`, '+') as [string, string[]][]) contar(`${c[1]} ${c[3]} ${c[5]}`);
  for (const [, c] of await db.xrange('eventos', `(${finBitacora}`, '+') as [string, string[]][]) {
    const f = Object.fromEntries(Array.from({ length: c.length / 2 }, (_, i) => [c[2 * i], c[2 * i + 1]]));
    if (/^duplicado-/.test(f.tipo)) contar(`bitacora ${f.tipo.slice(10)} ${f.pacienteId} ${f.otraPacienteId}`);
    if (/^conflicto-/.test(f.tipo)) contar(`bitacora ${f.tipo.slice(10)} ${f.conflictoId}`);
  }
  for (const d of decisiones) {
    const nombre = `${d.tipo} ${d.conflicto ?? `${d.a} ${d.b}`}`, A = previas.get(d.a)!, B = previas.get(d.b), veces = d.estado ? 1 : 0;
    let [a, b] = [A, B];
    if (d.estado && d.tipo === 'unir') [a, b] = alUnir(d.a, A, d.b, B!);
    if (d.estado && d.tipo === 'separar') { a = { ...A, distintas: [...new Set([...A.distintas, d.b])].sort() }; b = { ...B!, distintas: [...new Set([...B!.distintas, d.a])].sort() }; }
    if (d.estado && d.tipo === 'aceptar') a = alAceptar(d, A, hConflictos.get(d.conflicto!)!);
    const difiere = [...diferencias(a, ahora.get(d.a)), ...(b ? diferencias(b, ahora.get(d.b)) : [])];
    if (difiere.length) out.push(`${nombre} (${d.estado ?? 'no se mandó'}): ${difiere.slice(0, 3).join(' · ')}`);
    if (d.conflicto) {
      const h = await db.hgetall(`conflicto:${d.conflicto}`), { estado: _, resuelto: __, version: ___, ...igual } = h;
      if ((await db.zscore('conflictos', d.conflicto) === null) !== !!veces || (h.estado ?? null) !== (veces ? d.tipo : null)) out.push(`${nombre}: el conflicto quedó «${h.estado ?? 'pendiente'}»`);
      if (diferencias(hConflictos.get(d.conflicto), igual).length) out.push(`${nombre}: cambió lo que se había propuesto`);
    } else {
      if ((await db.zscore('duplicados', `duplicado:${[d.a, d.b].sort().join('|')}`) === null) !== !!veces) out.push(`${nombre}: el par ${veces ? 'sigue' : 'ya no está'} en la cola`);
      if ((cuantas.get(`${d.tipo} ${d.a} ${d.b}`) ?? 0) !== veces) out.push(`${nombre}: ${cuantas.get(`${d.tipo} ${d.a} ${d.b}`) ?? 0} renglones en decisiones`);
    }
    const enBitacora = cuantas.get(`bitacora ${nombre}`) ?? 0;
    if (enBitacora !== veces) out.push(`${nombre}: ${enBitacora} renglones en la bitácora`);
  }
  return out.map((x) => `decisiones: ${x}`);
}
/** Aceptar una corrección pone sus campos; aceptar un registro lo agrega con el id del conflicto. */
function alAceptar(d: Decision, A: Foto, h: Record<string, string>): Foto {
  const p = JSON.parse(descifrar(h.propuesto)) as Reg, f = structuredClone(A);
  if (h.tipo === 'estudio') {
    const e = ajustarEstudio(h.rol as typeof ROL, { ...p, id: d.conflicto! } as TEstudio);
    f.estudios.push(e); f.duenas[e.id] = d.a; Object.assign(f.seguimiento, seguir(e));
    if (e.tipo === 'papanicolaou' && e.etapa === 'en-laboratorio') f.patologia[e.id] = Date.parse(e.fecha);
  } else if (h.tipo === 'consentimiento') {
    f.firmas.push({ ...p, id: d.conflicto, firma: JSON.stringify(p.firma), sincronizo: h.sincronizo, orden: Date.parse(p.aceptado) });
    f.firmas.sort((x, y) => x.orden - y.orden || (x.id < y.id ? -1 : 1));
  } else {
    const campos = (JSON.parse(h.campos) as string[]).filter((k) => p[k] != null);
    if (campos.length) f.ficha = { ...f.ficha, ...enTexto(Object.fromEntries(campos.map((k) => [k, p[k]]))), version: String(Number(A.ficha.version) + 1) };
  }
  return f;
}

/** Los conteos que tienen que quedar en cero. */
export const fallas = ({ caidas: _c, lotes: _l, eventos: _e, segundos: _s, ...f }: Resultado) => f;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const entrada = opcion('api') && resolve(opcion('api')!);
  try {
    if (process.argv.includes('--llena')) {
      if (!process.env.VALKEY_URL || !opcion('contenedor')) { console.error('Uso: VALKEY_URL=… pnpm caidas --llena --contenedor NOMBRE'); process.exit(2); }
      const x = await correrLlena({ url: process.env.VALKEY_URL, contenedor: opcion('contenedor')!, caidas: Number(opcion('caidas') ?? 20), semilla: opcion('semilla') ? Number(opcion('semilla')) : undefined, entrada: entrada || undefined, avisar: console.error });
      console.log(JSON.stringify(x, null, 2));
      process.exit(x.problemas.length ? 1 : 0);
    }
    const semilla = Number(opcion('semilla') ?? 1);
    const res = await correrCaidas({ url: process.env.VALKEY_URL_CAIDAS ?? 'redis://localhost:6379/6', caidas: Number(opcion('caidas') ?? 50), semilla, entrada: entrada || undefined });
    console.log(JSON.stringify({ semilla, ...res }, null, 2));
    process.exit(Object.values(fallas(res)).some((n) => n > 0) ? 1 : 0);
  } catch (e) { console.error(`NO TERMINÓ: ${(e as Error).message}`); process.exit(1); }
}
