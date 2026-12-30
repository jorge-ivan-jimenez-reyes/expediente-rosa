import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { routePath } from 'hono/route';
import { streamSSE } from 'hono/streaming';
import { serve, type HttpBindings } from '@hono/node-server';
import Valkey from 'iovalkey';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '@hono/node-server/serve-static';
import { etag, RETAINED_304_HEADERS } from 'hono/etag';
import { secureHeaders } from 'hono/secure-headers';
import { problemasDeConfig } from './config';
import { CamposEditables, conNombreDeHoy, Consentimiento, Estudio, EventoV1, motivoDe, Paciente, PROTOCOLO, Sync, SyncV1, Visita, type Actualizacion, type Evento, Id, esId } from './esquemas';
import { anioEstimado, conEdadFechada, diaDe, edadMostrada, esCreible, hoy } from './edad';
import { ajustarEstudio, conEtapa, etapaDe, type TEstudio, type TEstudioGuardado, type TEtapa } from './estudio';
import { estaPendiente, vista } from './vista';
import { comparar, llavesBloque, llavesBusqueda, normalizar, UMBRAL_POSIBLE, type DatosPaciente } from './coincidencias';
import { deCursor, paginaDuplicados } from './duplicados';
import { clave, claveComunidad } from './texto';
import { leerOrganizacion, pendientesDe, publica, textoFirmado } from './organizacion';
import { decidirSeguimiento, estaIncompleto, limiteDe, type Seguimiento } from './reglas';
import { abrirFirma, sellarFirma } from './firmas';
import { cifradosEn, cifrar, descifrar, seAbre, sePuedeDescifrar, cifradoActivo, huellaDe } from './cifrado';
import { guardarVector, camposVector, hayModuloSearch, crearIndice, indiceListo, knn, llaveVector } from './busqueda';
import { armar, revisar, usarModelo, type Fuente, type BitacoraA } from './asistente';
import { alConfirmarPrincipal, esTrabajador, procesosDe, repartir } from './procesos';
import { bitacoraDe, historiaArchivada, indexarBitacora, renglonesDe } from './archivado';
import { RECHAZO_AJENO, conOtroId, entraA, revisarAlcance, sinLimite, type Alcance } from './alcance';
import { entrar, salir, cuentaDeToken, leerCuenta, listarCuentas, origenDe, cookieDispositivo, DIAS_DISPOSITIVO, DIAS_SESION, ROLES, type Cuenta, type Rol } from './sesion';

// Antes de abrir la conexión: con una configuración insegura el proceso no llega a escuchar.
const problemas = problemasDeConfig(process.env);
if (problemas.length) {
  for (const p of problemas) console.error(`[config] ${p}`);
  console.error('[config] la API no arranca en producción con esta configuración. Ver docs/despliegue.md.');
  process.exit(1);
}

export const ORGANIZACION = leerOrganizacion();

export const valkey = new Valkey(process.env.VALKEY_URL ?? 'redis://localhost:6379');

// --- Esquemas ---------------------------------------------------------------
type TEvento = z.infer<typeof EventoV1>;
type TPaciente = z.infer<typeof Paciente>;
type TVisita = z.infer<typeof Visita>;
type TConsentimiento = z.infer<typeof Consentimiento>;
type TActualizacion = z.infer<typeof Actualizacion>;
type TCampos = z.infer<typeof CamposEditables>;
export { etapaDe };

// --- Llaves de Valkey (un solo lugar) ---------------------------------------
const K = {
  paciente: (id: string) => `paciente:${id}`,
  estudios: (id: string) => `paciente:${id}:estudios`,
  todas: 'pacientes',
  comunidad: (c: string) => `pacientes:comunidad:${claveComunidad(c)}`,
  bloque: (b: string) => `bloque:${b}`,
  envio: (llave: string) => `sync:envio:${llave}`,
  // Huella de lo que se recibió por cada alta, estudio y visita (hash `tipo:id` → huella) y, en
  // `distinto:…`, el conflicto donde quedó cada contenido distinto (`1`: rastro viejo, sin contenido).
  huellas: 'huellas',
  // Altas guardadas a las que todavía les falta la búsqueda de duplicados.
  porBuscar: 'duplicados:por-buscar',
  duplicados: 'duplicados',
  par: (a: string, b: string) => `duplicado:${[a, b].sort().join('|')}`,
  distintas: (id: string) => `distintas:${id}`,
  eventos: 'eventos',
  // Quién leyó fichas (stream aparte: no engorda la bitácora de cambios ni lo que recorre el asistente).
  lecturas: 'lecturas',
  // C1: estudios anormales por atender, ordenados por fecha límite (score = epoch ms).
  seguimiento: 'seguimiento',
  segEstudio: (estudioId: string) => `seguimiento:estudio:${estudioId}`,
  // Fichas con algo por avisar y con algo incompleto o por confirmar (sets de ids de paciente): ver INDICES.
  idxAvisar: 'indice:por-avisar',
  idxIncompletos: 'indice:incompletos',
  // C2: contadores del día por comunidad (hash) y canal pub/sub del tablero.
  jornada: (c: string, dia: string) => `jornada:${claveComunidad(c)}:${dia}`,
  canal: (c: string) => `canal:jornada:${claveComunidad(c)}`,
  // Reto 1: visitas (hash por id + sorted set por paciente, score = fecha) y conflictos.
  visita: (id: string) => `visita:${id}`,
  visitas: (pacienteId: string) => `paciente:${pacienteId}:visitas`,
  // Lo que firmó cada paciente (hash por id + sorted set por paciente, score = cuándo aceptó).
  consentimiento: (id: string) => `consentimiento:${id}`,
  consentimientos: (pacienteId: string) => `paciente:${pacienteId}:consentimientos`,
  conflicto: (id: string) => `conflicto:${id}`,
  testigo: 'migracion:llave', // cifrado con la CLAVE_DATOS de esta base
  conflictos: 'conflictos',
  // Uniones y separaciones en orden (stream): `tipo`, `a`, `b` y, en las de antes de esta lista, `cuando`.
  decisiones: 'decisiones',
  // Identifica a la base: un UUID que nace al arrancar si falta. Quien restaura un respaldo pone otro.
  epoca: 'epoca',
  // Brigada: papanicolaous esperando al patólogo (score = fecha de toma, epoch ms)
  // y a qué paciente pertenece cada estudio (hash estudioId → pacienteId).
  patologia: 'patologia:pendientes',
  estudioPaciente: 'estudios:paciente',
  // Jornadas programadas: hash por id (UUID, no choca con `jornada:<comunidad>:<día>`)
  // + sorted set por fecha (score = medianoche CDMX del día, epoch ms).
  jornadaProgramada: (id: string) => `jornada:${id}`,
  jornadas: 'jornadas',
  // Resumen sin recorrer a todas: lo que aporta cada paciente (hash id → JSON), la suma por lugar
  // (hash `["estado","comunidad","cuenta"]` → entero) y las que cambiaron desde que se sumaron
  // (hash id → marca, que sale de `resumen:reloj` y no se repite). Se rehacen con reconstruirResumen().
  resumenAporte: 'resumen:aporte',
  resumenLugares: 'resumen:lugares',
  resumenSucias: 'resumen:sucias',
  resumenReloj: 'resumen:reloj',
};

const DIA_MS = 24 * 60 * 60 * 1000;
const fechaMs = (f: string) => { const t = Date.parse(f); return Number.isNaN(t) ? Date.now() : t; };
/** Lo que contestó un pipeline. Si un comando falló se lanza: un dato que no se pudo leer no es un cero. */
const sinErrores = (filas: [Error | null, unknown][] | null) => {
  if (!filas) throw new Error('Valkey no contestó el lote');
  return filas.map(([error, valor]) => { if (error) throw error; return valor; });
};
const chunk2 = (xs: string[]) => Array.from({ length: xs.length / 2 }, (_, i) => [xs[2 * i], xs[2 * i + 1]] as const);

// --- Lectura / escritura (aquí se cifra y descifra, C3) ---------------------
/** Un hash `paciente:<id>` con los nombres y tipos de hoy, lo haya alcanzado o no la migración. */
function fichaDe(h: Record<string, string>) {
  // version: las pacientes dadas de alta antes del Reto 1 no la tienen; cuentan como 1.
  const p = { ...conNombreDeHoy(h), edad: h.edad ? Number(h.edad) : undefined, version: Number(h.version ?? 1) };
  return (h.edadEn ? p : conEdadFechada(p, diaDe(h.creada) ?? hoy())) as unknown as TPaciente & { version: number; fusionadaEn?: string };
}
const abrirPaciente = (h: Record<string, string>) => {
  if (!h.id) return null;
  if (h.consentimiento) h.consentimiento = descifrar(h.consentimiento);
  return fichaDe(h);
};
const leerPaciente = async (id: string): Promise<TPaciente | null> => abrirPaciente(await valkey.hgetall(K.paciente(id)));

// Una por una, cada ficha cuesta una ida y vuelta: mil fichas, mil. Se piden juntas, pero no todas de un
// golpe: entre un lote y otro la API y Valkey atienden a los demás.
const LOTE = 250;
function* enLotes<T>(ids: T[], n = LOTE) { for (let i = 0; i < ids.length; i += n) yield ids.slice(i, i + n); }
/** Un comando por id, en el orden de los ids. */
async function leerJuntas<T>(ids: string[], comando: (id: string) => Comando): Promise<T[]> {
  if (!ids.length) return [];
  const p = valkey.pipeline();
  for (const id of ids) { const [nombre, ...args] = comando(id); p.call(nombre as string, ...args); }
  return sinErrores(await p.exec()) as T[];
}
const leerHashes = (llaves: string[]) => leerJuntas<Record<string, string>>(llaves, (k) => ['hgetall', k]);
/** Las fichas vivas con lo que piden comparar() y ajusteEntidad(), sin abrir el consentimiento: de miles se muestran unas cuantas. */
async function leerParaComparar(ids: string[]) {
  const campos = ['id', 'nombre', 'apellidoPaterno', 'apellidoMaterno', 'nacimiento', 'edad', 'edadEn', 'creada', 'comunidad', 'entidadNacimiento', 'fusionadaEn'];
  const filas = await leerJuntas<(string | null)[]>(ids, (id) => ['hmget', K.paciente(id), ...campos]);
  // Una ficha que dice ser otra (un respaldo dañado) prestaría sus parecidos a la señora equivocada.
  return filas.map((f) => fichaDe(Object.fromEntries(campos.flatMap((c, i) => (f[i] == null ? [] : [[c, f[i]]]))) as Record<string, string>)).filter((p, i) => esDeSuLlave(p.id, ids[i]!) && !p.fusionadaEn);
}
function esDeSuLlave(id: string | undefined, llave: string) {
  if (id && id !== llave) console.error(`[pacientes] la ficha ${llave} trae el id de otra: no se compara`);
  return id === llave;
}
/** De un lote, las que existen y no se han unido a otra. De las demás no se lee nada más: lo suyo puede estar roto. */
async function soloVivas(ids: string[]) {
  const filas = await leerJuntas<(string | null)[]>(ids, (id) => ['hmget', K.paciente(id), 'id', 'fusionadaEn']);
  return ids.filter((_, i) => filas[i]![0] && !filas[i]![1]);
}
const idsDeBloques = async (bloques: string[]) => new Set((await leerJuntas<string[]>(bloques, (b) => ['smembers', K.bloque(b)])).flat());

// El estudio trae hasta dos notas: la suya y la que declaró el teléfono. Las dos se cifran igual.
const conNotas = (e: TEstudioGuardado, fn: (nota: string) => string): TEstudioGuardado => ({
  ...e,
  ...(e.nota ? { nota: fn(e.nota) } : {}),
  ...(e.declarado?.nota ? { declarado: { ...e.declarado, nota: fn(e.declarado.nota) } } : {}),
});
const serializarEstudio = (e: TEstudioGuardado) => JSON.stringify(conNotas(e, cifrar));
const leerEstudio = (s: string) => conNotas(conEtapa(JSON.parse(s) as TEstudioGuardado), descifrar);
const leerEstudios = async (id: string) => (await valkey.lrange(K.estudios(id), 0, -1)).map(leerEstudio);

/** `visitaOriginal`: el id que le puso el teléfono, si al llegar ya era el de otra y coordinación la aceptó con uno nuevo. */
type VisitaGuardada = TVisita & { visitaOriginal?: string; fichaOriginal?: string; /** Estudios que ya eran de otra visita cuando se aceptó esta. */ noSon?: string };
const suyas = (e: TEstudioGuardado, visitas: VisitaGuardada[]) => visitas.filter((v) =>
  (v.id === e.visitaId || v.visitaOriginal === e.visitaId) && v.fichaOriginal === e.fichaOriginal && !v.noSon?.split(',').includes(e.id));
/**
 * Los estudios de esa visita siguen nombrándola con el id del teléfono, también los que llegan después.
 * El mismo id puede ser de varias: manda la de la ficha donde se capturó el estudio y, entre esas, la de fecha más cercana.
 */
function enlazar<E extends TEstudioGuardado>(estudios: E[], visitas: VisitaGuardada[]): E[] {
  if (!visitas.some((v) => v.visitaOriginal)) return estudios;
  return estudios.map((e) => {
    const lejos = (v: TVisita) => Math.abs(fechaMs(v.fecha) - fechaMs(e.fecha));
    const [suya] = suyas(e, visitas).sort((a, b) => lejos(a) - lejos(b));
    return suya ? { ...e, visitaId: suya.id } : e;
  });
}
const armarHistorial = (estudios: TEstudioGuardado[], visitas: VisitaGuardada[]) => ({ estudios: enlazar(estudios, visitas), visitas: visitas.map(({ visitaOriginal: _, noSon: __, ...v }) => v) });
async function leerHistorial(pacienteId: string) {
  const visitas = await leerVisitas(pacienteId);
  return armarHistorial(await leerEstudios(pacienteId), visitas);
}
async function leerVisitas(pacienteId: string): Promise<VisitaGuardada[]> {
  const ids = await valkey.zrange(K.visitas(pacienteId), 0, -1);
  if (!ids.length) return [];
  const p = valkey.pipeline();
  for (const id of ids) p.hgetall(K.visita(id));
  return (sinErrores(await p.exec()) as Record<string, string>[]).filter((h) => h.id) as unknown as TVisita[];
}

// Versión, huella y firma van cifradas: la huella dice qué texto es igual que la versión.
type ConsentimientoGuardado = Omit<TConsentimiento, 'firma'> & { firma: TConsentimiento['firma'] | null; textoDesconocido?: boolean; fichaOriginal?: string; sincronizo?: string };
const abrirConsentimiento = ({ textoDesconocido, ...h }: Record<string, string>) => ({
  ...h, version: descifrar(h.version), huellaTexto: descifrar(h.huellaTexto),
  // null = no está, o no se guardó con la CLAVE_DATOS de ahora.
  firma: h.firma ? abrirFirma(h.firma) : null,
  ...(textoDesconocido ? { textoDesconocido: true } : {}),
}) as ConsentimientoGuardado;
async function leerConsentimientos(pacienteId: string): Promise<ConsentimientoGuardado[]> {
  const p = valkey.pipeline();
  for (const id of await valkey.zrange(K.consentimientos(pacienteId), 0, -1)) p.hgetall(K.consentimiento(id));
  return (sinErrores(await p.exec()) as Record<string, string>[]).filter((h) => h.id).map(abrirConsentimiento);
}
/** Lo que se dice en la ficha: que hay firma y de qué versión es la última. La firma no sale de aquí. */
async function resumenConsentimiento(pacienteId: string) {
  const [ultimo] = await valkey.zrevrange(K.consentimientos(pacienteId), 0, 0);
  if (!ultimo) return { firmaGuardada: false };
  const [version, largo] = await Promise.all([valkey.hget(K.consentimiento(ultimo), 'version'), valkey.hstrlen(K.consentimiento(ultimo), 'firma')]);
  // Estar en la lista no basta: el teléfono borra su copia si aquí está la firma.
  return { ...(version ? { consentimientoVersion: descifrar(version) } : {}), firmaGuardada: largo > 0 };
}

/** Las fichas vivas de un lote, como las baja un teléfono: con consentimiento, estudios y visitas. */
async function leerFichas(todas: string[]) {
  const ids = await soloVivas(todas);
  const [fichas, estudios, visitas, firmas] = await Promise.all([
    leerHashes(ids.map(K.paciente)), leerJuntas<string[]>(ids, (id) => ['lrange', K.estudios(id), 0, -1]),
    leerJuntas<string[]>(ids, (id) => ['zrange', K.visitas(id), 0, -1]), leerJuntas<string[]>(ids, (id) => ['zrevrange', K.consentimientos(id), 0, 0]),
  ]);
  const [deVisitas, versiones, largos] = await Promise.all([
    leerHashes(visitas.flat().map(K.visita)), leerJuntas<string | null>(firmas.flat(), (id) => ['hget', K.consentimiento(id), 'version']),
    leerJuntas<number>(firmas.flat(), (id) => ['hstrlen', K.consentimiento(id), 'firma']),
  ]);
  let v = 0, f = 0;
  return fichas.flatMap((h, i) => {
    const suyas = visitas[i].map(() => deVisitas[v++]).filter((x) => x.id), enLista = firmas[i].length > 0, firmada = enLista && largos[f]! > 0, version = enLista ? versiones[f++] : null;
    const p = abrirPaciente(h);
    if (!p || h.fusionadaEn) return [];
    return [{ ...p, ...(version ? { consentimientoVersion: descifrar(version) } : {}), firmaGuardada: firmada, ...armarHistorial(estudios[i].map(leerEstudio), suyas as unknown as VisitaGuardada[]) }];
  });
}

// --- Bitácora (stream `eventos`) -------------------------------------------
// Solo quién, qué, cuándo y de quién: nunca resultados, clasificaciones ni notas.
// La API no la recorta: cuánto tiempo se guarda es una decisión legal, no un tope de memoria. Quien
// lo decida la archiva cifrada con `pnpm bitacora` (archivado.ts), que no borra sin archivo comprobado.
type CamposBitacora = Record<string, string | number | undefined>;
const comandoBitacora = (campos: CamposBitacora): Comando =>
  ['xadd', K.eventos, '*', ...Object.entries(campos).filter(([, v]) => v !== undefined && v !== '').flatMap(([k, v]) => [k, String(v)])];
async function bitacora(campos: CamposBitacora) {
  await valkey.eval(SCRIPT_BITACORA, 0, ...aplanar([comandoBitacora(campos)]));
}

// --- Tablero en vivo (C2): contar y avisar por pub/sub ----------------------
// Los contadores van en la misma unidad que el evento; el aviso sale después.
const TTL_JORNADA = 60 * 60 * 24 * 7;
function comandosTablero(comunidad: string, incrementos: Record<string, number>): Comando[] {
  const llave = K.jornada(comunidad, hoy());
  return [...Object.entries(incrementos).map(([campo, n]): Comando => ['hincrby', llave, campo, n]), ['expire', llave, TTL_JORNADA]];
}
async function avisarJornada(comunidad: string, evento: Record<string, unknown>) {
  const conteo = await leerConteo(comunidad);
  await valkey.publish(K.canal(comunidad), JSON.stringify({ ...evento, conteo }));
}

async function leerConteo(comunidad: string, dia = hoy()) {
  const h = await valkey.hgetall(K.jornada(comunidad, dia));
  const n = (k: string) => Number(h[k] ?? 0);
  return {
    comunidad: claveComunidad(comunidad), dia,
    altas: n('altas'),
    estudios: n('estudios'),
    porTipo: { mastografia: n('tipo:mastografia'), ultrasonido: n('tipo:ultrasonido'), papanicolaou: n('tipo:papanicolaou'), exploracion: n('tipo:exploracion') },
    anormales: n('anormales'),
    duplicados: n('duplicados'),
  };
}

// Un solo cliente suscriptor para todo el proceso; cada SSE se cuelga de él.
let suscriptor: Valkey | null = null;
const oyentes = new Map<string, Set<(msg: string) => void>>();
async function escuchar(canal: string, fn: (msg: string) => void) {
  if (!suscriptor) {
    suscriptor = valkey.duplicate();
    suscriptor.on('message', (ch: string, msg: string) => oyentes.get(ch)?.forEach((f) => f(msg)));
  }
  let set = oyentes.get(canal);
  if (!set) { set = new Set(); oyentes.set(canal, set); await suscriptor.subscribe(canal); }
  set.add(fn);
  return async () => {
    set!.delete(fn);
    if (!set!.size) { oyentes.delete(canal); await suscriptor?.unsubscribe(canal); }
  };
}

// --- Seguimiento de anormales (C1) ------------------------------------------
// Cuándo entra un estudio y con qué plazo lo decide reglas.ts.
function limiteSeguimiento(regla: Seguimiento, desde: string) {
  const parsed = Date.parse(desde);
  return limiteDe(regla, Number.isNaN(parsed) ? Date.now() : Math.min(parsed, Date.now()), ORGANIZACION.reglas.plazos); // un reloj adelantado no da más días
}
function comandosSeguimiento(e: TEstudio, regla: Seguimiento, desde = e.fecha): Comando[] {
  return [
    ['hset', K.segEstudio(e.id), 'estudioId', e.id, 'pacienteId', e.pacienteId, 'tipo', e.tipo, 'fecha', e.fecha, 'motivo', regla.motivo],
    ['zadd', K.seguimiento, limiteSeguimiento(regla, desde), e.id],
  ];
}

// --- Índices de «por avisar» e «incompletos» ---------------------------------
// Esas dos listas recorrían a todas las pacientes. Cada índice guarda las fichas donde hay que buscar.
// Pueden sobrar fichas, nunca faltar: la lista aplica la misma regla de siempre a las que el índice le da.
//   · Entra en el mismo script que guarda, cambia o mueve el estudio.
//   · Sale solo dentro de un script que comprueba que la ficha sigue con los estudios que se leyeron.
//   · Una API anterior no los conoce ni los mantiene: por eso cada proceso los reconstruye al arrancar,
//     y hasta entonces (`indices.listos`) las listas se calculan completas.
const tocaAvisar = (e: TEstudioGuardado) => e.etapa === 'interpretado' && e.resultado !== 'pendiente';
const INDICES: { llave: string; toca: (e: TEstudioGuardado) => boolean }[] = [
  { llave: K.idxAvisar, toca: tocaAvisar },
  { llave: K.idxIncompletos, toca: (e) => porConfirmar(e) || estaIncompleto(e) },
];
export const indices = { listos: false };
/** Mientras no se hayan rehecho en este arranque (o si rehacerlas falló), el resumen se contesta con el cálculo completo. */
export const sumasResumen = { listas: false };
/** Un renglón que no se puede leer cuenta: la lista completa tampoco lo pasaría por alto. */
const cumple = (crudo: string, toca: (e: TEstudioGuardado) => boolean) => { try { return toca(conEtapa(JSON.parse(crudo) as TEstudioGuardado)); } catch { return true; } };
/** Lo que se anota si a esa ficha le llegan estos estudios. */
const comandosPendientes = (pacienteId: string, estudios: TEstudioGuardado[]): Comando[] =>
  INDICES.filter((x) => estudios.some((e) => x.toca(conEtapa(e)))).map((x): Comando => ['sadd', x.llave, pacienteId]);
// Saca a la ficha del índice solo si sus estudios siguen siendo los que se leyeron.
const SCRIPT_PODAR = `
local lista = redis.call('LRANGE', KEYS[1], 0, -1)
if #lista ~= #ARGV - 1 then return 0 end
for i, v in ipairs(lista) do if v ~= ARGV[i + 1] then return 0 end end
return redis.call('SREM', KEYS[2], ARGV[1])`;
/** Completa: agrega las que faltan y saca las que sobran. Se puede repetir y correr con la API atendiendo. */
export async function reconstruirIndices() {
  const enIndice = await Promise.all(INDICES.map(async (x) => new Set(await valkey.smembers(x.llave))));
  const ids = [...new Set([...(await valkey.smembers(K.todas)), ...enIndice.flatMap((x) => [...x])])];
  for (const lote of enLotes(ids, 500)) {
    const listas = await leerJuntas<string[]>(lote, (id) => ['lrange', K.estudios(id), 0, -1]);
    const p = valkey.pipeline();
    let n = 0;
    for (const [i, id] of lote.entries()) for (const [j, x] of INDICES.entries()) {
      if (listas[i].some((s) => cumple(s, x.toca))) { if (!enIndice[j].has(id)) { p.sadd(x.llave, id); n++; } }
      else if (enIndice[j].has(id)) { p.eval(SCRIPT_PODAR, 2, K.estudios(id), x.llave, id, ...listas[i]); n++; }
    }
    if (n) sinErrores(await p.exec());
  }
  indices.listos = true;
}
/** De dónde sale a quién revisar: del índice, o de todas si este proceso todavía no lo reconstruye. */
const candidatas = async (llave: string, comunidad?: string) => (!indices.listos
  ? valkey.smembers(comunidad ? K.comunidad(comunidad) : K.todas)
  : comunidad ? valkey.sinter(llave, K.comunidad(comunidad)) : valkey.smembers(llave));

// --- Un evento de /sync = una unidad ------------------------------------------
// Todo lo que escribe un evento (datos, índices, seguimiento, patología, tablero,
// bitácora y la marca de su llave) entra en un solo script: o queda todo o nada, y dos
// peticiones a la vez no se mezclan (WATCH no sirve: la conexión se comparte).
//   · Alta, estudio y visita: manda la entidad. Si el id ya existe no se toca, llegue
//     con la llave que llegue.
//   · Corrección: manda su llave, y por eso esa marca no caduca. `version` es la que se leyó al
//     preparar los comandos; si ya cambió no se escribe nada y se vuelve a preparar.
//   · Lo mismo con otro contenido no escribe nada aquí: contesta `distinto` y guardarChoque lo deja
//     completo en un conflicto. Si la API cae en medio, el teléfono no recibió respuesta y lo reenvía.
//   · Destino: la ficha viva donde se escribe. Si se unió a otra después de leerla, tampoco se
//     escribe y se vuelve a preparar. Reconocer un repetido va antes.
// Lua no deshace: si Valkey rechazara un comando a la mitad, lo anterior quedaría escrito y
// el reintento lo daría por hecho. Por eso `revisar` comprueba todos antes de escribir.
// Marca: `v2:<huella>:<resultado>`. Las de antes guardaban el dispositivo y se escribían
// ANTES de aplicar, así que no prueban que el evento se haya aplicado.
type Comando = (string | number | Buffer)[];
type Marca = { conflictoId?: string; campos?: string[] };
/** Resolver un conflicto va en la misma unidad que lo que cambia. */
type Cierre = { conflicto: string; /** La ficha que vio quien decide. */ visto?: { pacienteId: string; version: number }; comandos: (quien: CamposBitacora, version?: number) => Comando[] };
type Origen = { dispositivo: string; llave: string; sincronizo: string };
const TTL_MARCA = 60 * 60 * 24 * 30;
const LUA_COMANDOS = `
local TIPO = {hset='hash', hsetnx='hash', hincrby='hash', sadd='set', srem='set', zadd='zset', zrem='zset', rpush='list', xadd='stream'}
local function esperar(llave, tipo)
  local t = redis.call('TYPE', llave).ok
  if t ~= 'none' and t ~= tipo then error('se esperaba ' .. tipo .. ' y la clave es ' .. t) end
end
local function contador(llave, campo)
  esperar(llave, 'hash')
  -- HINCRBY rechaza ceros a la izquierda y lo que se desborda: hasta 15 cifras no hay riesgo.
  local v = redis.call('HGET', llave, campo) or '0'
  if v ~= '0' and not (string.match(v, '^%-?[1-9]%d*$') and #v <= 15) then error('el contador ' .. campo .. ' no es un entero') end
end
local function fusionada(llave) return redis.call('HGET', llave, 'fusionadaEn') or '' end
local function version(llave) -- 0 = la paciente no existe
  return redis.call('HEXISTS', llave, 'id') == 1 and tonumber(redis.call('HGET', llave, 'version') or '1') or 0
end
-- El resumen: la paciente a la que se le va a escribir (ficha, estudios o visitas) queda anotada en la misma
-- unidad, con una marca que no se repite. Quien pide el resumen vuelve a sumar solo a las anotadas.
local function ensuciar(llave)
  if string.sub(llave, 1, 9) ~= 'paciente:' or string.sub(llave, -16) == ':consentimientos' then return end
  local id = string.sub(llave, 10)
  for _, cola in ipairs({':estudios', ':visitas'}) do
    if #id > #cola and string.sub(id, -#cola) == cola then id = string.sub(id, 1, -#cola - 1) end
  end
  esperar('${K.resumenSucias}', 'hash')
  redis.call('HSET', '${K.resumenSucias}', id, redis.call('INCR', '${K.resumenReloj}'))
end
-- Las pacientes de un renglón de bitácora: ['xadd', llave, '*', campo, valor, ...].
local function deQuienes(i, hacer)
  for j = i + 4, i + ARGV[i] - 1, 2 do
    if (ARGV[j] == 'pacienteId' or ARGV[j] == 'otraPacienteId') and ARGV[j + 1] ~= '' then hacer(ARGV[j + 1]) end
  end
end
local function revisar(i, fin)
  local desde = i
  while i <= fin do
    local comando, llave, tercero = ARGV[i + 1], ARGV[i + 2], ARGV[i + 3]
    if TIPO[comando] then esperar(llave, TIPO[comando]) end
    if comando == 'hincrby' then contador(llave, tercero) end
    if comando == 'zadd' and tonumber(tercero) ~= tonumber(tercero) then error('puntaje inválido') end
    if comando == 'xadd' and llave == '${K.eventos}' then deQuienes(i, function(p) esperar('${bitacoraDe('')}' .. p, 'zset') end) end
    i = i + ARGV[i] + 1
  end
  -- Ya revisado todo. Va antes de los datos: si esto fallara, no se habría escrito nada más.
  i = desde
  while i <= fin do
    ensuciar(ARGV[i + 2])
    i = i + ARGV[i] + 1
  end
end
local function correr(i, fin)
  while i <= fin do
    local r = redis.call(unpack(ARGV, i + 1, i + ARGV[i]))
    -- El renglón de bitácora entra al índice de su paciente en la misma unidad.
    if ARGV[i + 1] == 'xadd' and ARGV[i + 2] == '${K.eventos}' then
      local ms = string.match(r, '^(%d+)')
      deQuienes(i, function(p) redis.call('ZADD', '${bitacoraDe('')}' .. p, ms, r) end)
    end
    i = i + ARGV[i] + 1
  end
end
`;
const SCRIPT_EVENTO = `${LUA_COMANDOS}
local tipo, id, huella = ARGV[1], ARGV[2], ARGV[3]
local propia = 'v2:' .. huella .. ':'
local marca = redis.call('GET', KEYS[1]) or ''
if string.sub(marca, 1, #propia) == propia then return {'repetido', string.sub(marca, #propia + 1)} end
local vieja = marca ~= '' and string.sub(marca, 1, 3) ~= 'v2:'
local function marcar(resultado)
  -- La marca de una corrección no se pisa. Alta, estudio y visita no la necesitan: se reconocen por id.
  if tipo ~= 'actualizacion' and marca ~= '' and not vieja then return end
  redis.call('SET', KEYS[1], propia .. resultado)
  if tipo ~= 'actualizacion' then redis.call('EXPIRE', KEYS[1], ARGV[4]) end
end
local existe = redis.call('HEXISTS', KEYS[2], ARGV[7]) == 1
if tipo == 'actualizacion' then
  if marca ~= '' and not vieja then return {'distinto', huella} end
  local v = version(KEYS[2])
  if v ~= tonumber(ARGV[5]) then return {'releer', '{}'} end
  existe = vieja and ARGV[6] == '1'
elseif existe then
  if vieja and tipo == 'alta' then redis.call('SADD', KEYS[4], id) end
  local guardada = redis.call('HGET', KEYS[3], tipo .. ':' .. id)
  if guardada ~= huella then return {'distinto', guardada or ''} end
end
if existe then
  if vieja then marcar('{}') end
  return {'repetido', '{}'}
end
if ARGV[9] ~= '' and not redis.call('ZSCORE', KEYS[6], ARGV[9]) then return {'cerrado', '{}'} end
if tipo ~= 'alta' and fusionada(KEYS[5]) ~= ARGV[10] then return {'releer', '{}'} end
if ARGV[11] ~= '' and version(KEYS[5]) ~= tonumber(ARGV[11]) then return {'releer', '{}'} end
revisar(12, #ARGV)
if tipo ~= 'actualizacion' then redis.call('HSET', KEYS[3], tipo .. ':' .. id, huella) end
correr(12, #ARGV)
marcar(ARGV[8])
return {'aplicado', ARGV[8]}`;

// La huella no cambia por lo que cambió el servidor: el campo que antes se llamaba distinto y el
// `edadEn` que él mismo habría puesto (`dia`). Así se reconoce un reenvío de antes de esos cambios.
const paraHuella = <T extends { idExterno?: string; edadEn?: string }>({ idExterno, edadEn, ...resto }: T, dia?: string) =>
  ({ ...resto, ...(edadEn !== dia ? { edadEn } : {}), idEira: idExterno });

const aplanar = (cs: Comando[]) => cs.flatMap((c) => [c.length, ...c]);
const SCRIPT_BITACORA = `${LUA_COMANDOS}
revisar(1, #ARGV)
correr(1, #ARGV)`;
type Unidad = {
  tipo: TEvento['tipo'];
  /** Lo que identifica al evento: el id de la entidad o, en una corrección, su llave. */
  id: string; origen: Origen; contenido: object;
  /** De dónde sale la huella, si no es de `contenido` (ver paraHuella). */
  huella?: object;
  /** Hash y campo que existen si la entidad ya está (en una corrección, la paciente). */
  existe: [llave: string, campo: string];
  /** La ficha donde se escribe, tal como se leyó. Un alta no la necesita: es la suya. */
  destino?: Viva & { version?: number };
  /** `leida` es la de la ficha que nombró el teléfono, que puede no ser el destino. */
  /** `puesta`: la ficha ya dice lo que trae la corrección. Solo así una marca vieja prueba que se guardó. */
  version?: { leida: number; base: number; puesta: boolean };
  marca?: Marca; cierre?: Cierre; comandos: Comando[];
  /** Lo que queda en el conflicto si el id, o la llave de una corrección, ya traía otra cosa. */
  choque: { recibida: string; autor: string; rol?: Rol; quien?: CamposBitacora };
};
/** `cerrado`: el conflicto que se estaba aceptando ya lo resolvió otra persona. */
async function aplicarUnidad(u: Unidad): Promise<{ estado: 'aplicado' | 'repetido' | 'releer' | 'cerrado'; marca: Marca }> {
  const huella = huellaDe(JSON.stringify(u.huella ?? u.contenido));
  const [estado, dato] = (await valkey.eval(
    SCRIPT_EVENTO, 6, K.envio(u.origen.llave), u.existe[0], K.huellas, K.porBuscar, K.paciente(u.destino?.id ?? u.id), K.conflictos,
    u.tipo, u.id, huella, TTL_MARCA,
    u.version?.leida ?? '', u.version?.puesta ? '1' : '', u.existe[1], JSON.stringify(u.marca ?? {}),
    u.cierre?.conflicto ?? '', u.destino?.fusionadaEn ?? '', u.destino?.version ?? '', ...aplanar(u.comandos),
  )) as ['aplicado' | 'repetido' | 'releer' | 'cerrado' | 'distinto', string];
  if (estado !== 'distinto') return { estado, marca: JSON.parse(dato) as Marca };
  // Guardado antes de que hubiera huellas, o de encender el cifrado (la huella lleva la llave): se compara con lo que hay.
  if (await yaEstaba(u.tipo, u.id, u.contenido)) return { estado: 'repetido', marca: {} };
  return { estado: 'repetido', marca: await guardarChoque(u, huella) };
}

// Lo que se prepara con datos leídos se vuelve a preparar si cambiaron antes de escribir.
// Con tope: al agotarse no se escribió nada y quien llamó recibe un error.
const TOPE_INTENTOS = 50;
/** Quien decidió estaba viendo otra cosa: no se guarda nada y tiene que volver a mirar. */
const CAMBIO = { estado: 'cambio' as const, marca: {} as Marca };
async function hastaQueQuede<T extends { estado: string }>(intentar: () => Promise<T>) {
  for (let i = 0; i < TOPE_INTENTOS; i++) {
    const r = await intentar();
    if (r.estado !== 'releer') return r as T & { estado: Exclude<T['estado'], 'releer'> };
  }
  throw new Error(`los datos cambiaron ${TOPE_INTENTOS} veces mientras se guardaba`);
}

// --- Fichas unidas ------------------------------------------------------------
// Una ficha unida no se borra: apunta a la que quedó (`fusionadaEn`), y esa pudo unirse después
// a otra. Lo que llegue con el id de cualquiera de ellas va a la ficha viva.
type Viva = { id: string; /** Vacío, salvo en un círculo de datos viejos. */ fusionadaEn: string };
/** Del id recibido a la última ficha, en orden. `sigue` no está vacío solo si se cierra en círculo. */
async function cadenaDe(id: string): Promise<{ ids: string[]; sigue: string }> {
  const ids = [id];
  for (;;) {
    const sigue = (await valkey.hget(K.paciente(ids[ids.length - 1]), 'fusionadaEn')) ?? '';
    if (!sigue || ids.includes(sigue)) return { ids, sigue };
    ids.push(sigue);
  }
}
/** La ficha que recibe lo que llega con este id. En un círculo ninguna está viva: se queda en la recibida. */
async function fichaViva(id: string): Promise<Viva> {
  const { ids, sigue } = await cadenaDe(id);
  return sigue ? { id, fusionadaEn: ids[1] ?? sigue } : { id: ids[ids.length - 1], fusionadaEn: '' };
}
/** Dónde se guarda lo que llega y, si esa ficha se había unido, a cuál iba. */
const enFicha = (viva: Viva, recibida: string) => ({ pacienteId: viva.id, ...(viva.id === recibida ? {} : { fichaOriginal: recibida }) });
/** Para la bitácora: en qué ficha quedó y, si no es la misma, a cuál iba. */
const deQuien = (viva: Viva, recibida: string) => ({ pacienteId: viva.id, otraPacienteId: viva.id === recibida ? undefined : recibida });

/** Quien acepta un conflicto vio una ficha: si se unió a otra o la corrigieron, ya no es la que vio. */
const sigueComoSeVio = async (cierre: Cierre | undefined, viva: Viva) => !cierre?.visto
  || (cierre.visto.pacienteId === viva.id && cierre.visto.version === (((await leerPaciente(viva.id)) as ConVersion | null)?.version ?? 0));

// --- Conflictos: lo que choca se guarda completo y lo decide una persona ------
// Un registro va cifrado entero: puede traer notas, resultados o una firma. Una corrección trae lo mismo
// que la ficha guarda en claro, y así se puede resolver aunque la CLAVE_DATOS no sea la de antes.
type Registro = {
  leer: (id: string) => Promise<object | null>;
  /** Aceptar lo agrega como otro registro, con id nuevo. Un alta no lo tiene: aceptar corrige la ficha. */
  agregar?: (dato: any, origen: Origen, rol: Rol, cierre: Cierre) => Promise<{ estado: 'aplicado' | 'repetido' | 'cerrado' | 'cambio' }>;
  /** Lo que ve coordinación, si no es todo. */
  mostrar?: (dato: object) => object;
};
// Lo que se reconoce por id. Para que otro tipo de evento pueda chocar basta su renglón aquí.
const REGISTROS: Partial<Record<TEvento['tipo'], Registro>> = {
  alta: { leer: (id) => leerPaciente(id) },
  estudio: { leer: async (id) => { const u = await ubicarEstudio(id); return u && conNotas(u.e, descifrar); }, agregar: (e, ...x) => aplicarEstudio(e, ...x), mostrar: (e: any) => conEtapa(e) },
  visita: { leer: async (id) => { const v = await valkey.hgetall(K.visita(id)); return v.id ? v : null; }, agregar: (v, origen, _rol, cierre) => aplicarVisita(v, origen, cierre) },
  consentimiento: {
    leer: async (id) => { const h = await valkey.hgetall(K.consentimiento(id)); return h.id ? abrirConsentimiento(h) : null; },
    agregar: (x, origen, _rol, cierre) => aplicarConsentimiento(x, origen, cierre),
    mostrar: ({ firma, ...resto }: any) => ({ ...resto, firma: firma && { metodo: firma.metodo } }),
  },
};

// Lo que puede mandar un teléfono. `etapa` y `edadEn` no cuentan si faltan: los pone el servidor.
const MANDA: Partial<Record<TEvento['tipo'], string[]>> = Object.fromEntries(
  Object.entries({ alta: Paciente, estudio: Estudio, visita: Visita, consentimiento: Consentimiento }).map(([k, x]) => [k, Object.keys(x.shape).filter((c) => c !== 'etapa' && c !== 'edadEn')]));
/** Si lo guardado dice lo mismo que el evento: ni otro valor ni un dato de más. La ficha puede haberse unido a otra. */
async function yaEstaba(tipo: TEvento['tipo'], id: string, contenido: object) {
  const hay = await REGISTROS[tipo]?.leer(id) as Record<string, unknown> | null | undefined;
  if (!hay) return false;
  if (MANDA[tipo]?.some((k) => hay[k] != null && (contenido as Record<string, unknown>)[k] === undefined)) return false;
  for (const [campo, valor] of Object.entries(contenido)) {
    if (valor === undefined || JSON.stringify(valor) === JSON.stringify(hay[campo])) continue;
    if (campo !== 'pacienteId' || (await fichaViva(valor)).id !== (await fichaViva(String(hay[campo]))).id) return false;
  }
  return true;
}

type NuevoConflicto = {
  tipo: 'correccion' | Exclude<TEvento['tipo'], 'actualizacion'>;
  motivo: 'version-distinta' | 'paciente-no-existe' | 'contenido-distinto' | 'ficha-unida';
  /** La que nombró el teléfono, y la viva donde se decide. */
  recibida: string; viva: Viva; origen: Origen; autor: string;
  propuesto: object; campos: string[]; ficha: object | null;
  versionBase?: number; versionActual: number;
  /** De un registro: su id y el rol que lo subió, que decide qué se le acepta. */
  entidad?: string; rol?: Rol; quien?: CamposBitacora;
};
function comandosConflicto(id: string, x: NuevoConflicto): Comando[] {
  const { recibida, viva, origen, autor, campos } = x, sellar = x.tipo === 'correccion' ? String : cifrar;
  const actual = x.ficha && Object.fromEntries(campos.map((k) => [k, (x.ficha as Record<string, unknown>)[k] ?? null]));
  return [
    ['hset', K.conflicto(id), ...Object.entries({
      id, tipo: x.tipo, motivo: x.motivo, pacienteId: viva.id, ...(viva.id === recibida ? {} : { otraPacienteId: recibida }),
      autor, dispositivo: origen.dispositivo, sincronizo: origen.sincronizo, ...(x.entidad ? { entidad: x.entidad } : {}), ...(x.rol ? { rol: x.rol } : {}),
      versionBase: x.versionBase ?? 0, versionActual: x.versionActual, campos: JSON.stringify(campos),
      propuesto: sellar(JSON.stringify(x.propuesto)), actual: sellar(JSON.stringify(actual)), creado: new Date().toISOString(),
    }).flat()],
    ['zadd', K.conflictos, Date.now(), id],
    comandoBitacora({ ...origen, ...deQuien(viva, recibida), autor, ...x.quien, campos: nombrar(campos).join(','), tipo: 'conflicto', conflictoId: id }),
  ];
}

// Un conflicto por contenido: al reenviarlo, contesta el mismo.
const SCRIPT_CHOQUE = `${LUA_COMANDOS}
local previo = redis.call('HGET', KEYS[1], ARGV[1])
if previo and previo ~= '1' then return previo end
revisar(3, #ARGV)
correr(3, #ARGV)
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
return ARGV[2]`;
const EDITABLES = Object.keys(CamposEditables.shape);
async function guardarChoque(u: Unidad, huella: string): Promise<Marca> {
  const { recibida, ...choque } = u.choque, esCorreccion = u.tipo === 'actualizacion';
  const viva = await fichaViva(recibida), ficha = (await leerPaciente(viva.id)) as ConVersion | null;
  const propuesto = (esCorreccion ? (u.contenido as TActualizacion).campos : u.contenido) as Record<string, unknown>;
  // De un alta se enseña lo que se puede corregir y no es igual a lo que ya tenía esa ficha, también si ya no viene.
  const suya = u.tipo === 'alta' ? await leerPaciente(u.id) as Record<string, unknown> | null : null;
  const cambia = (k: string) => (propuesto[k] ?? null) !== (suya?.[k] ?? null);
  // La edad y su fecha van juntas: una sin la otra cambiaría el año en que nació.
  const campos = esCorreccion ? definidos(propuesto) : suya ? EDITABLES.filter((k) => (k === 'edad' || k === 'edadEn' ? cambia('edad') || cambia('edadEn') : cambia(k))) : [];
  const nuevo: NuevoConflicto = {
    ...choque, tipo: u.tipo === 'actualizacion' ? 'correccion' : u.tipo, motivo: 'contenido-distinto', recibida, viva, origen: u.origen, propuesto, campos, ficha,
    versionBase: u.version?.base, versionActual: ficha?.version ?? 0, ...(esCorreccion ? {} : { entidad: u.id }),
  };
  const id = randomUUID();
  const conflictoId = (await valkey.eval(SCRIPT_CHOQUE, 1, K.huellas, `distinto:${u.tipo}:${u.id}:${huella}`, id, ...aplanar(comandosConflicto(id, nuevo)))) as string;
  return { conflictoId, campos: nombrar(campos) };
}

// --- Altas -------------------------------------------------------------------
async function buscarCandidatas(p: TPaciente) {
  const ids = await idsDeBloques(llavesBusqueda(p)), anio = anioEstimado(p);
  for (const id of [p.id, ...await valkey.smembers(K.distintas(p.id))]) ids.delete(id);
  const out: { id: string; puntaje: number; razones: string[] }[] = [];
  for (const lote of enLotes([...ids])) for (const otra of await leerParaComparar(lote)) {
    // Con más de un año de diferencia comparar() no pasa de 0.75: no se gasta en comparar los nombres.
    const suyo = anioEstimado(otra);
    if (anio && suyo && Math.abs(anio - suyo) > 1) continue;
    const r = comparar(p as DatosPaciente, otra as DatosPaciente);
    if (r.puntaje >= UMBRAL_POSIBLE) out.push({ id: otra.id, ...ajusteEntidad(p, otra, r) });
  }
  return out.sort((a, b) => b.puntaje - a.puntaje);
}

// Ajuste SOLO del servidor (coincidencias.ts y su gemelo Swift no cambian): si las dos
// traen entidad de nacimiento y es distinta, el par igual entra a la cola para que la
// coordinadora decida, pero con 0.1 menos y la razón a la vista.
export function ajusteEntidad(a: { entidadNacimiento?: string }, b: { entidadNacimiento?: string }, r: { puntaje: number; razones: string[] }) {
  if (!a.entidadNacimiento || !b.entidadNacimiento || normalizar(a.entidadNacimiento) === normalizar(b.entidadNacimiento)) return r;
  return { puntaje: Math.max(0, r.puntaje - 0.1), razones: [...r.razones, 'distinta entidad de nacimiento'] };
}

// Los datos entran en la unidad; buscar parecidas no cabe ahí (compara en TypeScript), así
// que el alta deja anotado que falta. Si la API cae en medio, lo completa el reintento
// del teléfono o preparar() al arrancar.
async function aplicarAlta(recibida: TPaciente, origen: Origen) {
  const creada = diaDe(recibida.creada), p = conEdadFechada(recibida, creada ?? hoy());
  const campos = Object.fromEntries(Object.entries(p).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
  campos.consentimiento = cifrar(campos.consentimiento);
  campos.version = '1';
  const quien = { pacienteId: p.id, autor: p.creadaPor };
  const { estado, marca } = await aplicarUnidad({
    tipo: 'alta', id: p.id, origen, contenido: p, huella: paraHuella(recibida, creada), existe: [K.paciente(p.id), 'id'], choque: { recibida: p.id, autor: p.creadaPor },
    comandos: [
      ['sadd', K.todas, p.id],
      ['sadd', K.comunidad(p.comunidad), p.id],
      ...llavesBloque(p).map((b): Comando => ['sadd', K.bloque(b), p.id]),
      ['hset', llaveVector(p.id), ...Object.entries(camposVector(p)).flat()],
      ['sadd', K.porBuscar, p.id],
      ['hset', K.paciente(p.id), ...Object.entries(campos).flat()],
      ...comandosTablero(p.comunidad, { altas: 1 }),
      comandoBitacora({ ...origen, tipo: 'alta', ...quien }),
    ],
  });
  // Un alta repetida vuelve a avisar de sus pares sin resolver: quizá la respuesta se perdió.
  const falta = estado === 'aplicado' || (await valkey.sismember(K.porBuscar, p.id)) === 1;
  const candidatas = falta ? await completarDuplicados(p.id) : await paresEnCola(p.id);
  if (estado === 'aplicado') await avisarJornada(p.comunidad, { tipo: 'alta', pacienteId: p.id, folio: p.folio, duplicados: candidatas.length });
  return { estado, marca, candidatas };
}

// Encola los pares que falten y quita el pendiente, de un golpe. Se puede repetir: un par
// ya encolado, ya resuelto o de una ficha fusionada no vuelve a entrar ni a contarse.
const SCRIPT_PARES = `${LUA_COMANDOS}
if redis.call('SISMEMBER', KEYS[1], ARGV[1]) == 0 then return 0 end
local nuevos = {}
if redis.call('HEXISTS', KEYS[4], 'fusionadaEn') == 0 then
  esperar(KEYS[2], 'zset')
  contador(KEYS[3], 'duplicados')
  for i = 3, #ARGV, 5 do
    local par, otra, llaveOtra = unpack(ARGV, i, i + 2)
    esperar(par, 'hash')
    if redis.call('SISMEMBER', KEYS[5], otra) == 0 and redis.call('HEXISTS', llaveOtra, 'fusionadaEn') == 0
      and not redis.call('ZSCORE', KEYS[2], par) then nuevos[#nuevos + 1] = i end
  end
end
for _, i in ipairs(nuevos) do
  local par, otra, _, puntaje, razones = unpack(ARGV, i, i + 4)
  redis.call('HSET', par, 'a', ARGV[1], 'b', otra, 'puntaje', string.format('%.3f', puntaje), 'razones', razones)
  redis.call('ZADD', KEYS[2], puntaje, par)
end
if #nuevos > 0 then redis.call('HINCRBY', KEYS[3], 'duplicados', #nuevos); redis.call('EXPIRE', KEYS[3], ARGV[2]) end
redis.call('SREM', KEYS[1], ARGV[1])
return #nuevos`;
async function completarDuplicados(id: string) {
  const p = await leerPaciente(id);
  const candidatas = p && !(p as Record<string, unknown>).fusionadaEn ? await buscarCandidatas(p) : [];
  await valkey.eval(SCRIPT_PARES, 5, K.porBuscar, K.duplicados, K.jornada(p?.comunidad ?? '', hoy()), K.paciente(id), K.distintas(id),
    id, TTL_JORNADA, ...candidatas.flatMap((c) => [K.par(id, c.id), c.id, K.paciente(c.id), c.puntaje, c.razones.join(', ')]));
  return candidatas;
}

// Los pares sin resolver de una paciente. La cola se recorre dentro de Valkey para no traerla.
const SCRIPT_EN_COLA = `
local out = {}
for _, par in ipairs(redis.call('ZREVRANGE', KEYS[1], 0, -1)) do
  if string.find(par, ARGV[1], 1, true) then out[#out + 1] = redis.call('HMGET', par, 'a', 'b', 'puntaje', 'razones') end
end
return out`;
async function paresEnCola(id: string) {
  const pares = (await valkey.eval(SCRIPT_EN_COLA, 1, K.duplicados, id)) as [string, string, string, string][];
  return pares.filter(([a, b]) => a === id || b === id)
    .map(([a, b, puntaje, razones]) => ({ id: a === id ? b : a, puntaje: Number(puntaje), razones: razones.split(', ') }));
}

// Estudios guardados antes de que existiera el índice por id: si ya está en la lista de la
// paciente (o de la que quedó al fusionarla), se anota para que no se duplique.
async function indexarEstudioViejo(id: string, pacienteId: string) {
  if (await valkey.hexists(K.estudioPaciente, id)) return;
  for (const pid of (await cadenaDe(pacienteId)).ids) {
    const lista = await valkey.lrange(K.estudios(pid), 0, -1);
    if (lista.some((s) => s.includes(id) && (JSON.parse(s) as TEstudio).id === id)) return void await valkey.hsetnx(K.estudioPaciente, id, pid);
  }
}

/** Lo que espera a patología. Solo papanicolaous: es lo único que puede ver y leer. */
const esDePatologia = (e: TEstudio) => e.tipo === 'papanicolaou' && e.etapa === 'en-laboratorio';
// Cola, seguimiento, contadores y aviso salen del estudio ya ajustado. La huella, de lo recibido:
// así un reenvío se reconoce aunque lo suba una cuenta con otro rol.
const aplicarEstudio = (recibido: TEstudio, origen: Origen, rol: Rol, cierre?: Cierre) => hastaQueQuede(async () => {
  const [viva] = await Promise.all([fichaViva(recibido.pacienteId), indexarEstudioViejo(recibido.id, recibido.pacienteId)]);
  if (!(await sigueComoSeVio(cierre, viva))) return CAMBIO;
  const e = { ...ajustarEstudio(rol, recibido), ...enFicha(viva, recibido.pacienteId) };
  const regla = decidirSeguimiento(e);
  const comunidad = await valkey.hget(K.paciente(viva.id), 'comunidad');
  const quien = { ...deQuien(viva, recibido.pacienteId), autor: e.registradoPor, estudioId: e.id, visitaId: e.visitaId };
  const { estado, marca } = await aplicarUnidad({
    // La huella sale de lo que mandó el teléfono: así un reenvío se reconoce aunque la ficha se haya unido.
    tipo: 'estudio', id: e.id, origen, contenido: recibido, existe: [K.estudioPaciente, e.id], destino: { ...viva, version: cierre?.visto?.version }, cierre,
    choque: { recibida: recibido.pacienteId, autor: e.registradoPor, rol, quien: { estudioId: e.id, visitaId: e.visitaId } },
    comandos: [
      ...(esDePatologia(e) ? [['zadd', K.patologia, fechaMs(e.fecha), e.id]] : []),
      ...(regla ? comandosSeguimiento(e, regla) : []),
      ['rpush', K.estudios(e.pacienteId), serializarEstudio(e)],
      ['hset', K.estudioPaciente, e.id, e.pacienteId],
      ...comandosPendientes(e.pacienteId, [e]),
      ...(comunidad ? comandosTablero(comunidad, { estudios: 1, [`tipo:${e.tipo}`]: 1, ...(e.resultado === 'anormal' ? { anormales: 1 } : {}) }) : []),
      comandoBitacora({ ...origen, tipo: 'estudio', ...quien }),
      ...(cierre?.comandos(deQuien(viva, recibido.pacienteId)) ?? []),
    ],
  });
  if (estado === 'aplicado' && comunidad) await avisarJornada(comunidad, { tipo: 'estudio', pacienteId: e.pacienteId, estudio: e.tipo, resultado: e.resultado });
  return { estado, marca };
});

// --- Visitas (Reto 1): la visita es el día que vino; los estudios cuelgan de ella ---
const aplicarVisita = (recibida: VisitaGuardada, origen: Origen, cierre?: Cierre) => hastaQueQuede(async () => {
  const viva = await fichaViva(recibida.pacienteId);
  if (!(await sigueComoSeVio(cierre, viva))) return CAMBIO;
  const v = { ...recibida, ...enFicha(viva, recibida.pacienteId) };
  const quien = { ...deQuien(viva, recibida.pacienteId), autor: v.registradaPor, visitaId: v.id };
  return aplicarUnidad({
    tipo: 'visita', id: v.id, origen, contenido: recibida, existe: [K.visita(v.id), 'id'], destino: { ...viva, version: cierre?.visto?.version }, cierre,
    choque: { recibida: recibida.pacienteId, autor: v.registradaPor, quien: { visitaId: v.id } },
    comandos: [
      ['zadd', K.visitas(v.pacienteId), Date.parse(v.fecha), v.id],
      ['hset', K.visita(v.id), ...Object.entries(v).filter(([, x]) => x != null).flatMap(([k, x]) => [k, String(x)])],
      comandoBitacora({ ...origen, tipo: 'visita', ...quien }),
      ...(cierre?.comandos(deQuien(viva, recibida.pacienteId)) ?? []),
    ],
  });
});

// --- Consentimientos: qué texto aceptó, cuándo y con qué firma ------------------
// El teléfono borra su copia a los siete días de un `repetido`: si aquí falta la firma, se guarda la que mandó.
const SCRIPT_REPONER_FIRMA = `
if (redis.call('HGET', KEYS[1], 'firma') or '') ~= '' then return 'esta' end
if redis.call('HEXISTS', KEYS[3], 'fusionadaEn') == 1 then return 'releer' end
redis.call('HDEL', KEYS[1], 'firma')
for i = 3, #ARGV, 2 do redis.call('HSETNX', KEYS[1], ARGV[i], ARGV[i + 1]) end
redis.call('ZADD', KEYS[2], ARGV[1], ARGV[2])
return 'repuesta'`;
const aplicarConsentimiento = (recibido: TConsentimiento, origen: Origen, cierre?: Cierre) => hastaQueQuede(async () => {
  const viva = await fichaViva(recibido.pacienteId);
  if (!(await sigueComoSeVio(cierre, viva))) return CAMBIO;
  const { version, huellaTexto, firma, ...datos } = recibido;
  const guardado: Record<string, string> = {
    ...datos, pacienteId: viva.id, sincronizo: origen.sincronizo,
    version: cifrar(version), huellaTexto: cifrar(huellaTexto), firma: sellarFirma(firma),
    // No se rechaza: la paciente sí firmó. Alguien tiene que ver qué texto fue.
    ...(textoFirmado(ORGANIZACION, version, huellaTexto) ? {} : { textoDesconocido: '1' }),
    ...(viva.id === recibido.pacienteId ? {} : { fichaOriginal: recibido.pacienteId }),
  };
  // Con el reloj mal puesto queda como la más vieja: así no tapa a una vigente.
  const orden = esCreible(diaDe(recibido.aceptado)!) ? Date.parse(recibido.aceptado) : 0;
  const r = await aplicarUnidad({
    tipo: 'consentimiento', id: recibido.id, origen, contenido: recibido, existe: [K.consentimiento(recibido.id), 'id'], destino: { ...viva, version: cierre?.visto?.version }, cierre,
    choque: { recibida: recibido.pacienteId, autor: recibido.registradoPor, quien: { consentimientoId: recibido.id } },
    comandos: [
      ['zadd', K.consentimientos(viva.id), orden, recibido.id],
      ['hset', K.consentimiento(recibido.id), ...Object.entries(guardado).flat()],
      comandoBitacora({ ...origen, tipo: 'consentimiento', ...deQuien(viva, recibido.pacienteId), autor: recibido.registradoPor, consentimientoId: recibido.id }),
      ...(cierre?.comandos(deQuien(viva, recibido.pacienteId)) ?? []),
    ],
  });
  if (r.estado === 'repetido' && !r.marca.conflictoId && await valkey.eval(SCRIPT_REPONER_FIRMA, 3, K.consentimiento(recibido.id), K.consentimientos(viva.id), K.paciente(viva.id), orden, recibido.id, ...Object.entries(guardado).flat()) === 'releer') return { estado: 'releer' as const, marca: r.marca };
  return r;
});

// --- Actualizaciones con versión (Reto 1) -----------------------------------
// Compara y aplica en Valkey de un golpe: si alguien más ya cambió a la paciente
// (versionBase ≠ version actual) no se toca nada. Si la ficha se unió a otra, versionBase habla
// de la que nombró el teléfono: se compara contra esa, y los campos van a la viva solo si ahí
// valen hoy lo mismo que en la nombrada: lo que corrigió el teléfono era otra captura.
const definidos = (campos: object) => Object.entries(campos).filter(([, v]) => v !== undefined).map(([k]) => k);
/** Lo que se dice que cambió. La fecha de la edad va implícita en la edad. */
const nombrar = (campos: string[]) => campos.filter((k) => k !== 'edadEn');
const aTexto = (campos: TCampos) => Object.entries(campos).filter(([, v]) => v !== undefined).flatMap(([k, v]) => [k, String(v)]);

// Después de cambiar nombre, edad o comunidad hay que mover los índices.
function comandosIndices(antes: TPaciente, despues: TPaciente): Comando[] {
  return [
    ...llavesBloque(antes).map((b): Comando => ['srem', K.bloque(b), antes.id]),
    ...llavesBloque(despues).map((b): Comando => ['sadd', K.bloque(b), despues.id]),
    ...(claveComunidad(antes.comunidad) !== claveComunidad(despues.comunidad) ? [['srem', K.comunidad(antes.comunidad), antes.id], ['sadd', K.comunidad(despues.comunidad), despues.id]] : []),
    ['hset', llaveVector(despues.id), ...Object.entries(camposVector(despues)).flat()],
  ];
}

type ConVersion = TPaciente & { version: number };
async function leerParaCorregir(recibida: string) {
  const viva = await fichaViva(recibida);
  const antes = (await leerPaciente(viva.id)) as ConVersion | null;
  const nombrada = viva.id === recibida ? antes : (await leerPaciente(recibida)) as ConVersion | null;
  return { recibida, viva, antes, nombrada, leida: nombrada?.version ?? 0 }; // 0 = la paciente no existe
}
// Sube la versión de la ficha viva y también la de la recibida: otra corrección hecha desde la
// misma versión vieja choca en vez de pisar a esta.
function comandosCorreccion(f: { recibida: string; leida: number }, antes: ConVersion, campos: TCampos): Comando[] {
  const nuevos = conEdadFechada(Object.fromEntries(Object.entries(conNombreDeHoy(campos)).filter(([, v]) => v !== undefined)) as TCampos, hoy());
  return [
    ...comandosIndices(antes, { ...antes, ...nuevos }),
    ['hset', K.paciente(antes.id), ...aTexto(nuevos), 'version', antes.version + 1],
    ...(antes.id !== f.recibida && f.leida ? [['hset', K.paciente(f.recibida), 'version', f.leida + 1]] : []),
  ];
}

// Un conflicto se cierra una vez y en la misma unidad que lo que cambia. Si ya estaba cerrado con esta
// decisión, la conexión reenvió un comando que sí se aplicó, o dos personas decidieron lo mismo.
const LUA_CERRAR = `${LUA_COMANDOS}
local function cerrado(cola, conflicto, id, decision)
  if redis.call('ZSCORE', cola, id) then return nil end
  return redis.call('HGET', conflicto, 'estado') == decision and 'repetido' or 'cerrado'
end
`;
const SCRIPT_CERRAR = `${LUA_CERRAR}
local ya = cerrado(KEYS[1], KEYS[2], ARGV[1], ARGV[2])
if ya then return ya end
if ARGV[4] ~= '' and (fusionada(KEYS[3]) ~= ARGV[3] or version(KEYS[3]) ~= tonumber(ARGV[4])) then return 'releer' end
revisar(5, #ARGV)
correr(5, #ARGV)
return 'aplicado'`;
const cerrarSinCambios = (cierre: Cierre, decision: string, recibida: string) => hastaQueQuede(async () => {
  const viva = await fichaViva(recibida);
  if (!(await sigueComoSeVio(cierre, viva))) return CAMBIO;
  return { estado: (await valkey.eval(SCRIPT_CERRAR, 3, K.conflictos, K.conflicto(cierre.conflicto), K.paciente(viva.id), cierre.conflicto, decision,
    viva.fusionadaEn, cierre.visto?.version ?? '', ...aplanar(cierre.comandos(deQuien(viva, recibida))))) as 'aplicado' | 'repetido' | 'cerrado' | 'releer' };
});

// Aceptar una corrección: los campos entran sin comparar versionBase, pero solo si las dos fichas
// siguen como se leyeron.
const SCRIPT_FORZAR = `${LUA_CERRAR}
local ya = cerrado(ARGV[4], ARGV[5], ARGV[6], 'aceptar')
if ya then return ya end
if fusionada(KEYS[1]) ~= ARGV[1] or version(KEYS[1]) ~= tonumber(ARGV[2]) or version(KEYS[2]) ~= tonumber(ARGV[3]) then return 'releer' end
revisar(7, #ARGV)
correr(7, #ARGV)
return 'aplicado'`;
const forzarCampos = (recibida: string, campos: TCampos, cierre: Cierre) => hastaQueQuede(async () => {
  const f = await leerParaCorregir(recibida);
  if (!f.antes) return { estado: 'no-existe' as const };
  if (cierre.visto && (cierre.visto.pacienteId !== f.viva.id || cierre.visto.version !== f.antes.version)) return CAMBIO;
  const id = cierre.conflicto, version = f.antes.version + 1;
  const estado = (await valkey.eval(SCRIPT_FORZAR, 2, K.paciente(f.viva.id), K.paciente(recibida),
    f.viva.fusionadaEn, f.antes.version, f.leida, K.conflictos, K.conflicto(id), id,
    ...aplanar([...comandosCorreccion(f, f.antes, campos), ...cierre.comandos(deQuien(f.viva, recibida), version)]))) as 'aplicado' | 'releer' | 'repetido' | 'cerrado';
  return { estado, version: estado === 'repetido' ? Number(await valkey.hget(K.conflicto(id), 'version')) : version };
});

const aplicarActualizacion = (a: TActualizacion, origen: Origen) => hastaQueQuede(async () => {
  const nombres = nombrar(definidos(a.campos));
  const f = await leerParaCorregir(a.pacienteId);
  const { viva, antes, nombrada, leida } = f;
  const campos = conEdadFechada(a.campos, hoy()); // en un conflicto, la fecha es la del día en que llegó
  // La edad se compara por el año en que nació: la misma, preguntada otro día, no es otro dato.
  const valor = (p: ConVersion | null, k: string) => (k === 'edad' ? p && anioEstimado({ edad: p.edad, edadEn: p.edadEn }) : (p as Record<string, unknown> | null)?.[k]);
  const cambioDesdeQueSeVio = !!a.visto && nombres.some((k) => (valor(nombrada, k) || null) !== (valor(a.visto as ConVersion, k) || null));
  const motivo = !antes ? 'paciente-no-existe'
    : leida !== a.versionBase || cambioDesdeQueSeVio ? 'version-distinta'
      : nombres.some((k) => valor(antes, k) !== valor(nombrada, k)) ? 'ficha-unida' : null;
  const puesta = !!nombrada && leida !== a.versionBase && nombres.every((k) => valor(nombrada, k) === valor(campos as ConVersion, k));
  let marca: Marca = {}, comandos: Comando[];
  if (antes && !motivo) {
    comandos = [
      ...comandosCorreccion(f, antes, campos),
      comandoBitacora({ ...origen, ...deQuien(viva, a.pacienteId), autor: a.autor, campos: nombres.join(','), tipo: 'actualizacion', version: antes.version + 1 }),
    ];
  } else {
    // Conflicto: se guarda lo actual y lo propuesto; decide la coordinadora.
    const id = randomUUID();
    marca = { conflictoId: id, campos: nombres };
    comandos = comandosConflicto(id, {
      tipo: 'correccion', motivo: motivo!, recibida: a.pacienteId, viva, origen, autor: a.autor,
      propuesto: campos, campos: definidos(campos), ficha: antes, versionBase: a.versionBase, versionActual: leida,
    });
  }
  return aplicarUnidad({
    tipo: 'actualizacion', id: origen.llave, origen, contenido: { ...a, campos }, huella: { ...a, campos: paraHuella(a.campos) }, existe: [K.paciente(a.pacienteId), 'id'],
    destino: { ...viva, version: antes?.version ?? 0 }, version: { leida, base: a.versionBase, puesta }, marca, comandos,
    choque: { recibida: a.pacienteId, autor: a.autor },
  });
});

// --- Unir y separar -----------------------------------------------------------
// b se une en a: todo lo de b pasa a a y b queda marcada, no se borra. Entra en un solo script,
// que antes de escribir confirma que las dos siguen vivas, que b está igual que cuando se leyó y
// que ninguna clave tiene otro tipo. Solo buscar parecidas de a queda para después (ver aplicarAlta).
// Su renglón en `decisiones` va adentro. Lo distinto de b lo hereda a, y también va: un teléfono que
// solo tenga a y a la otra no se enteraría por el de b. Ese par sale de la cola: si b no es x y b es a, a no es x.
const comandoDecision = (tipo: 'unir' | 'separar', a: string, b: string): Comando => ['xadd', K.decisiones, '*', 'tipo', tipo, 'a', a, 'b', b];
const SCRIPT_UNIR = `${LUA_COMANDOS}
local a, b, leido = ARGV[1], ARGV[2], cjson.decode(ARGV[3])
local llaveDistintas, llaveSeguimiento = ARGV[4], ARGV[5]
if version(KEYS[1]) == 0 or version(KEYS[2]) == 0 then return 'no-existe' end
if fusionada(KEYS[2]) == a then return 'repetida' end
if fusionada(KEYS[1]) ~= '' or fusionada(KEYS[2]) ~= '' then return 'ya-unida' end
-- Alguien ya dijo que son distintas, estas o una que se unió a ellas: es una decisión que llega tarde.
if redis.call('SISMEMBER', KEYS[6], a) == 1 then return 'distintas' end
if leido.vistas and (version(KEYS[1]) ~= leido.vistas.a or version(KEYS[2]) ~= leido.vistas.b) then return 'cambio' end
local function iguales(x, y)
  if #x ~= #y then return false end
  for i, v in ipairs(x) do if v ~= y[i] then return false end end
  return true
end
-- La ficha que queda hereda campos de la otra: si cambió desde que se leyó, se vuelve a leer para no pisar la corrección.
if leido.versionA and version(KEYS[1]) ~= leido.versionA then return 'releer' end
if version(KEYS[2]) ~= leido.version
  or not iguales(redis.call('LRANGE', KEYS[3], 0, -1), leido.estudios)
  or not iguales(redis.call('ZRANGE', KEYS[4], 0, -1, 'WITHSCORES'), leido.visitas)
  or not iguales(redis.call('ZRANGE', KEYS[9], 0, -1, 'WITHSCORES'), leido.firmas) then return 'releer' end

local pares, distintas = {}, {}
for _, par in ipairs(redis.call('ZRANGE', KEYS[5], 0, -1)) do
  if string.find(par, b, 1, true) then -- solo para no leer toda la cola: deciden a y b exactos
    local d = redis.call('HMGET', par, 'a', 'b')
    if d[1] == b or d[2] == b then pares[#pares + 1] = par end
  end
end
esperar(KEYS[7], 'set')
for _, x in ipairs(redis.call('SMEMBERS', KEYS[6])) do
  if x ~= a and x ~= b then
    esperar(llaveDistintas .. x, 'set')
    distintas[#distintas + 1] = x
  end
end
esperar(KEYS[8], 'zset')
for _, id in ipairs(leido.ids) do esperar(llaveSeguimiento .. id, 'hash') end
revisar(7, #ARGV)

-- De aquí en adelante solo se escribe.
for _, par in ipairs(pares) do
  redis.call('ZREM', KEYS[5], par)
  redis.call('DEL', par)
end
for _, x in ipairs(distintas) do
  redis.call('SADD', KEYS[7], x)
  redis.call('SADD', llaveDistintas .. x, a)
  for _, par in ipairs({'duplicado:' .. a .. '|' .. x, 'duplicado:' .. x .. '|' .. a}) do
    redis.call('ZREM', KEYS[5], par)
    redis.call('DEL', par)
  end
  redis.call('XADD', ARGV[6], '*', 'tipo', 'separar', 'a', a, 'b', x)
end
for _, id in ipairs(leido.ids) do
  -- Solo si sigue pendiente: si ya se atendió, no se revive.
  if redis.call('ZSCORE', KEYS[8], id) then redis.call('HSET', llaveSeguimiento .. id, 'pacienteId', a) end
end
correr(7, #ARGV)
return 'unida'`;
type Versiones = { a: number; b: number };
async function unir(a: string, b: string, autor: CamposBitacora, vistas?: Versiones) {
  const { estado } = await hastaQueQuede(async () => {
    const firmas = await valkey.zrange(K.consentimientos(b), 0, -1, 'WITHSCORES');
    const [ficha, crudos, visitas] = await Promise.all([
      leerPaciente(b) as Promise<ConVersion | null>, valkey.lrange(K.estudios(b), 0, -1), valkey.zrange(K.visitas(b), 0, -1, 'WITHSCORES'),
    ]);
    if (!ficha) return { estado: 'no-existe' as const };
    // Lo que solo sabía la ficha que se absorbe no se pierde: la que queda hereda los campos que le faltan, nunca pisa uno suyo.
    const viva = await leerPaciente(a) as ConVersion | null;
    const heredados = viva ? Object.fromEntries((['nacimiento', 'idExterno', 'entidadNacimiento'] as const)
      .filter((k) => !viva[k] && ficha[k]).map((k) => [k, ficha[k]!])) : {};
    const hereda: Comando[] = viva && Object.keys(heredados).length
      ? [...comandosIndices(viva, { ...viva, ...heredados }), ['hset', K.paciente(a), ...Object.entries(heredados).flat(), 'version', viva.version + 1]]
      : [];
    // La nota viaja cifrada tal cual: no hace falta descifrar para moverla.
    const estudios = crudos.map((s) => JSON.parse(s) as TEstudioGuardado);
    const comandos: Comando[] = [
      ...estudios.flatMap((e): Comando[] => [['rpush', K.estudios(a), JSON.stringify({ ...e, pacienteId: a, fichaOriginal: e.fichaOriginal ?? b })], ['hset', K.estudioPaciente, e.id, a]]),
      ...chunk2(visitas).flatMap(([id, puntaje]): Comando[] => [['zadd', K.visitas(a), puntaje, id], ['hset', K.visita(id), 'pacienteId', a], ['hsetnx', K.visita(id), 'fichaOriginal', b]]),
      ...chunk2(firmas).flatMap(([id, puntaje]): Comando[] => [['zadd', K.consentimientos(a), puntaje, id], ['hset', K.consentimiento(id), 'pacienteId', a], ['hsetnx', K.consentimiento(id), 'fichaOriginal', b]]),
      ['del', K.consentimientos(b)],
      ['del', K.estudios(b)], ['del', K.visitas(b)], ['del', llaveVector(b)],
      ...comandosPendientes(a, estudios), ...INDICES.map((x): Comando => ['srem', x.llave, b]),
      ['srem', K.todas, b], ['srem', K.comunidad(ficha.comunidad), b],
      ...llavesBloque(ficha).map((x): Comando => ['srem', K.bloque(x), b]),
      ['hset', K.paciente(b), 'fusionadaEn', a],
      ...hereda,
      ['sadd', K.porBuscar, a],
      comandoDecision('unir', a, b),
      comandoBitacora({ tipo: 'duplicado-unir', pacienteId: a, otraPacienteId: b, ...autor }),
    ];
    const leido = { version: ficha.version, estudios: crudos, ids: estudios.map((e) => e.id), visitas, firmas, vistas, ...(hereda.length ? { versionA: viva!.version } : {}) };
    return {
      estado: (await valkey.eval(
        SCRIPT_UNIR, 9, K.paciente(a), K.paciente(b), K.estudios(b), K.visitas(b), K.duplicados, K.distintas(b), K.distintas(a), K.seguimiento, K.consentimientos(b),
        a, b, JSON.stringify(leido), K.distintas(''), K.segEstudio(''), K.decisiones, ...aplanar(comandos),
      )) as 'unida' | 'repetida' | 'no-existe' | 'ya-unida' | 'distintas' | 'cambio' | 'releer',
    };
  });
  // Si la API cae antes de esto, lo completa repetir la unión o preparar() al arrancar.
  if (estado === 'unida' || estado === 'repetida') await completarDuplicados(a);
  return estado;
}

// Quita solo ese par y las marca distintas. Si no existen, solo limpia un par viejo que siga en la cola. Si ya estaba hecho, no deja otra entrada en la bitácora.
const SCRIPT_SEPARAR = `${LUA_COMANDOS}
if redis.call('SISMEMBER', KEYS[1], ARGV[2]) == 1 and redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1
  and not redis.call('ZSCORE', KEYS[3], ARGV[3]) then return 'repetida' end
if not redis.call('ZSCORE', KEYS[3], ARGV[3]) then
  if version(KEYS[4]) == 0 or version(KEYS[5]) == 0 then return 'no-existe' end
  if fusionada(KEYS[4]) ~= '' or fusionada(KEYS[5]) ~= '' then return 'ya-unida' end
end
if ARGV[4] ~= '' and (version(KEYS[4]) ~= tonumber(ARGV[4]) or version(KEYS[5]) ~= tonumber(ARGV[5])) then return 'cambio' end
revisar(6, #ARGV)
correr(6, #ARGV)
return 'separadas'`;
async function separar(a: string, b: string, autor: CamposBitacora, vistas?: Versiones) {
  const par = K.par(a, b);
  return (await valkey.eval(SCRIPT_SEPARAR, 5, K.distintas(a), K.distintas(b), K.duplicados, K.paciente(a), K.paciente(b), a, b, par, vistas?.a ?? '', vistas?.b ?? '', ...aplanar([
    ['sadd', K.distintas(a), b], ['sadd', K.distintas(b), a],
    ['zrem', K.duplicados, par], ['del', par],
    comandoDecision('separar', a, b),
    comandoBitacora({ tipo: 'duplicado-separar', pacienteId: a, otraPacienteId: b, ...autor }),
  ]))) as 'separadas' | 'repetida' | 'no-existe' | 'ya-unida' | 'cambio';
}

// Al arrancar por primera vez con la lista: entra lo que ya estaba decidido. Lo que dice la base es lo que
// vale; la bitácora solo pone la fecha y el orden. Primero lo que no tiene fecha: son decisiones más viejas.
const SCRIPT_RELLENO = `${LUA_COMANDOS}
if redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
esperar(KEYS[1], 'stream')
local hay, nuevas = {}, cjson.decode(ARGV[1])
for _, fila in ipairs(redis.call('XRANGE', KEYS[1], '-', '+')) do
  local c = fila[2]
  hay[c[2] .. '|' .. c[4] .. '|' .. c[6]] = true
  if c[2] == 'separar' then hay['separar|' .. c[6] .. '|' .. c[4]] = true end
end
for _, d in ipairs(nuevas) do
  if not hay[d[1] .. '|' .. d[2] .. '|' .. d[3]] then redis.call('XADD', KEYS[1], '*', 'tipo', d[1], 'a', d[2], 'b', d[3], 'cuando', d[4]) end
end
redis.call('SET', KEYS[2], ARGV[2])
return #nuevas`;
async function llavesCon(prefijo: string) {
  const out = new Set<string>();
  let cursor = '0';
  do {
    const [sigue, llaves] = await valkey.scan(cursor, 'MATCH', `${prefijo}*`, 'COUNT', 1000);
    for (const k of llaves) out.add(k.slice(prefijo.length));
    cursor = sigue;
  } while (cursor !== '0');
  return [...out];
}
async function rellenarDecisiones() {
  const bandera = 'migracion:decisiones-v1', ahora = new Date().toISOString();
  if (await valkey.exists(bandera)) return;
  const fechas = new Map<string, string>();
  for (let desde = '-'; ;) {
    const filas = (await valkey.xrange(K.eventos, desde, '+', 'COUNT', 1000)) as [string, string[]][];
    for (const [sid, plano] of filas) {
      const f = Object.fromEntries(chunk2(plano)), tipo = /^duplicado-(unir|separar)$/.exec(f.tipo ?? '')?.[1];
      // Las entradas viejas usaban a/b.
      if (tipo) fechas.set([tipo, f.pacienteId ?? f.a, f.otraPacienteId ?? f.b].join('|'), new Date(Number(sid.split('-')[0])).toISOString());
    }
    if (filas.length < 1000) break;
    desde = `(${filas[filas.length - 1][0]}`;
  }
  const pares = new Map<string, [tipo: 'unir' | 'separar', a: string, b: string]>();
  for (const id of await llavesCon(K.distintas(''))) for (const otra of await valkey.smembers(K.distintas(id))) {
    // Cada par está en los dos conjuntos: va una vez, con el orden en que se decidió si se sabe.
    const orden = [id, otra].sort();
    const [a, b] = fechas.has(['separar', ...orden].join('|')) ? orden : fechas.has(`separar|${orden[1]}|${orden[0]}`) ? orden.reverse() : orden;
    pares.set(`separar|${a}|${b}`, ['separar', a, b]);
  }
  for (const id of await llavesCon(K.paciente(''))) {
    if (/:(estudios|visitas|consentimientos)$/.test(id)) continue;
    const a = await valkey.hget(K.paciente(id), 'fusionadaEn');
    if (a) pares.set(`unir|${a}|${id}`, ['unir', a, id]);
  }
  const fecha = (k: string) => fechas.get(k) ?? '';
  const filas = [...pares].sort(([x], [y]) => (fecha(x) < fecha(y) ? -1 : fecha(x) > fecha(y) ? 1 : 0)).map(([k, par]) => [...par, fecha(k) || ahora]);
  await valkey.eval(SCRIPT_RELLENO, 2, K.decisiones, bandera, JSON.stringify(filas), ahora);
}

/** Nace una sola vez aunque dos la pidan a la vez. Se lee siempre de la base: cambia al restaurar un respaldo. */
async function leerEpoca(): Promise<string> {
  const hay = await valkey.get(K.epoca);
  if (hay) return hay;
  await valkey.set(K.epoca, randomUUID(), 'NX');
  return (await valkey.get(K.epoca))!;
}

// --- Rutas ------------------------------------------------------------------
// Sin CORS: el panel se sirve desde esta misma API y la app de iPhone no lo necesita.
type Entorno = { Bindings: Partial<HttpBindings>; Variables: { cuenta: Cuenta; token: string; alcance: Alcance; lectura?: Leido } };
const app = new Hono<Entorno>().basePath('/api');

// Todo /api pide sesión, salvo estas. Una ruta nueva queda cerrada por omisión
// (lo comprueba test/sesion.test.ts recorriendo app.routes).
const PUBLICAS = new Set(['GET /api/salud', 'GET /api/organizacion', 'POST /api/sesion']);
const COOKIE = 'sesion';

/**
 * De quién es un token. Es lo único que cambia con otro proveedor (OIDC: verificar la firma y pasar de
 * `sub` a login). Solo dice el login: rol, nombre, cédula y si la cuenta sigue activa salen de la cuenta local.
 */
export const identidad: { loginDe(token: string, renovar?: boolean): Promise<string | null> } = {
  loginDe: async (token, renovar) => (await cuentaDeToken(valkey, token, renovar))?.login ?? null,
};

/** De quién es la petición, o null. */
async function autenticar(c: Context<Entorno>, renovar = true): Promise<{ cuenta: Cuenta; token: string } | null> {
  const bearer = c.req.header('authorization')?.match(/^Bearer (.+)$/)?.[1];
  // El panel usa la cookie (EventSource no manda headers); la app de iPhone, el header.
  const token = bearer ?? getCookie(c, COOKIE);
  const login = token ? await identidad.loginDe(token, renovar) : null;
  const cuenta = login ? await leerCuenta(valkey, login) : null;
  return token && cuenta ? { cuenta, token } : null;
}

// Al arrancar, hasta que preparar() confirma que CLAVE_DATOS es la de esta base, nadie escribe ni lee expedientes: con
// otra llave quedaría la mitad cifrada con cada una. Tampoco hasta que cada estudio viejo tiene su lugar en el índice:
// sin él, otro con el mismo id entraría en otra paciente. Casi siempre es un instante, y se espera; si no, 503 y se reintenta.
const llave = { confirmada: true, espera: Promise.resolve(), confirmar: () => {} };
export function esperarLlave() {
  llave.confirmada = false;
  llave.espera = new Promise((r) => { llave.confirmar = () => { llave.confirmada = true; r(); }; });
}
const SIN_LLAVE = new Set(['GET /api/salud', 'GET /api/organizacion']);
const MAS_TARDE = (error: string) => new Response(JSON.stringify({ error, reintentable: true }), { status: 503, headers: { 'content-type': 'application/json', 'retry-after': '5' } });
app.use('*', async (c, next) => {
  if (!llave.confirmada && !SIN_LLAVE.has(`${c.req.method} ${c.req.path}`)) {
    await Promise.race([llave.espera, new Promise((r) => setTimeout(r, 1000))]);
    if (!llave.confirmada) return MAS_TARDE('El servidor está arrancando. Vuelve a intentar en un momento.');
  }
  return next();
});

app.use('*', async (c, next) => {
  if (PUBLICAS.has(`${c.req.method} ${c.req.path}`)) return next();
  const actual = await autenticar(c);
  if (!actual) return c.json({ error: 'Necesitas entrar de nuevo.' }, 401);
  // La cookie es de todo el navegador. Una pestaña que se abrió con otra cuenta no debe firmar con la de ahora.
  const esperada = c.req.header('x-cuenta');
  if (esperada && esperada !== actual.cuenta.login) return c.json({ error: 'En este navegador entró otra cuenta. Vuelve a entrar.' }, 401);
  c.set('cuenta', actual.cuenta);
  c.set('token', actual.token);
  await next();
});

// Un id nunca lleva «:» ni caracteres de control (ver `Id` en esquemas.ts). Una ruta que los trae en algún tramo
// no nombra nada que exista: con «:» apuntaría a la llave de otra cosa (`paciente:<id>:estudios`) y Valkey tronaría.
app.use('*', async (c, next) => {
  let ruta: string;
  try { ruta = decodeURIComponent(c.req.path); } catch { return c.json({ error: 'no existe' }, 404); }
  return /[:\u0000-\u001f\u007f]/.test(ruta) ? c.json({ error: 'no existe' }, 404) : next();
});

// Toda escritura con cuerpo viene como JSON. Un formulario de otro sitio solo puede mandar text/plain, urlencoded o
// multipart sin pedir permiso (CORS): aquí no pasa. Las tres apps (iOS, Android y el panel) mandan application/json.
const ES_JSON = /^application\/json\s*(;|$)/i;
app.use('*', async (c, next) => {
  if (c.req.method === 'GET' || c.req.method === 'HEAD' || c.req.method === 'OPTIONS') return next();
  const tipo = c.req.header('content-type'), largo = Number(c.req.header('content-length') ?? 0);
  const conCuerpo = tipo !== undefined || largo > 0 || c.req.header('transfer-encoding') !== undefined;
  if (conCuerpo && !ES_JSON.test(tipo ?? '')) return c.json({ error: 'Manda el cuerpo como application/json.' }, 415);
  return next();
});

// Tope de cada cuerpo. Va después de pedir sesión: a quien no ha entrado solo se le lee POST /sesion.
// /sync lleva hasta 500 eventos. Un estudio con nota de 500 caracteres pesa unos 2 KB y una firma de 5,000
// puntos, hasta 240 KB: caben 500 estudios u 8 firmas de ese tamaño. Quien se pase recibe 413 y parte el lote.
const tope = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => c.json({ error: 'Lo que mandaste es demasiado grande.' }, 413) });
const TOPE_SYNC = tope(500 * 4096), TOPE = tope(16 * 1024);
app.use('*', (c, next) => (c.req.path === '/api/sync' ? TOPE_SYNC : TOPE)(c, next));

// Autorización por recurso, en un solo lugar (alcance.ts). Va después del tope: revisar /sync lee el cuerpo.
// Y antes de `lee()`, que va en cada ruta: lo que aquí se rechaza no llega a la bitácora de lecturas.
// La marca de una petición que vuelve a entrar va en `env`, que solo pone el servidor: un cliente no la puede mandar,
// y no depende del objeto Request, que el tope de cuerpo cambia por otro cuando no viene `content-length`.
const REENTRADA = Symbol('reentrada');
app.use('*', revisarAlcance({
  esReentrada: (c) => !!(c.env as Record<symbol, unknown> | undefined)?.[REENTRADA],
  comunidadDePaciente: async (id) => !esId(id) ? null : await valkey.hget(K.paciente((await fichaViva(id)).id), 'comunidad'),
  // Como GET /seguimiento: lo anotado al entrar a seguimiento solo vale si el estudio ya no aparece.
  pacienteDeEstudio: async (id) => (await ubicarEstudio(id))?.pacienteId ?? await valkey.hget(K.segEstudio(id), 'pacienteId'),
  // La misma petición, con un id recién inventado, vuelve a entrar a la API: contesta la ruta de verdad.
  comoSiNoExistiera: async (c, patron, param) => {
    const url = new URL(c.req.url), conCuerpo = c.req.method !== 'GET' && c.req.method !== 'HEAD';
    url.pathname = conOtroId(patron, url.pathname, param, randomUUID());
    return app.fetch(new Request(url, { method: c.req.method, headers: c.req.raw.headers, ...(conCuerpo ? { body: await c.req.arrayBuffer() } : {}) }), { ...c.env, [REENTRADA]: true });
  },
}));

/** Solo estas cuentas pasan. El rol sale de la cuenta, nunca del cliente. */
const solo = (...roles: Rol[]) => createMiddleware<Entorno>(async (c, next) => {
  if (!roles.includes(c.get('cuenta').rol)) return c.json({ error: 'Tu cuenta no tiene acceso a esto.' }, 403);
  await next();
});
const TODOS = [...ROLES];
/**
 * Una lectura larga, que no escribe. Si mientras tanto se unieron dos fichas, lo leído mezcla antes y
 * después (un estudio que no sale, o que sale dos veces): se lee otra vez. `decisiones` dice si hubo una unión.
 * null: no dejan de unirse.
 */
const RELECTURAS = 5;
async function leerSinUnion<T>(leer: () => Promise<T>): Promise<T | null> {
  for (let i = 0; i < RELECTURAS; i++) {
    const [ultima] = (await valkey.xrevrange(K.decisiones, '+', '-', 'COUNT', 1)) as [string, string[]][];
    const r = await leer();
    const nuevas = (await valkey.xrange(K.decisiones, ultima ? `(${ultima[0]}` : '-', '+')) as [string, string[]][];
    if (!nuevas.some(([, campos]) => Object.fromEntries(chunk2(campos)).tipo === 'unir')) return r;
  }
  return null;
}
const UNIENDO = () => MAS_TARDE('Se están uniendo fichas en este momento. Vuelve a intentar.');
const sinUnionEnMedio = <R extends Response>(leer: (c: Context<Entorno>) => Promise<R>) => async (c: Context<Entorno>) => await leerSinUnion(() => leer(c)) ?? UNIENDO();
const BRIGADA: Rol[] = ['enfermeria', 'medico', 'coordinacion'];
const COORD: Rol[] = ['coordinacion'];
/** Quién firma en la bitácora: la persona de la cuenta, no lo que mande el cliente. */
const quien = (c: { get: (k: 'cuenta') => Cuenta }) => c.get('cuenta').nombre;
/** Lo mismo para la bitácora, con el login: dos personas pueden llamarse igual. */
const firma = (c: { get: (k: 'cuenta') => Cuenta }) => ({ autor: quien(c), login: c.get('cuenta').login });
/** Lo que esta cuenta puede ver de un dato (ver vista.ts). */
const ver = (c: { get: (k: 'cuenta') => Cuenta }, clase: Parameters<typeof vista>[1], dato: object) => vista(c.get('cuenta').rol, clase, dato);

// --- Bitácora de lecturas (stream `lecturas`) --------------------------------
// Quién, cuándo, por qué ruta y de quién eran las fichas que se llevó. Nunca lo leído ni lo que se buscó.
// Lleva lo mismo que la bitácora de cambios (ids de ficha, login y nombre de la cuenta), y nada de lo que va cifrado.
// Una escritura por petición: una ficha va con su id; hasta MAX_IDS_LECTURA, con la lista; más, solo cuántas.
type Leido = { pacientes: string[]; comunidad?: string; enVivo?: true; anotada?: boolean };
export const MAX_IDS_LECTURA = 50;
/**
 * Cuántos días se guarda cada renglón. El stream se recorta solo, en la misma escritura: sin tope llenaría
 * la memoria de Valkey (`noeviction`) y, como sin renglón no se entrega, nadie podría abrir una ficha.
 */
export const diasLecturas = () => { const d = Number(process.env.LECTURAS_DIAS); return Number.isInteger(d) && d >= 1 ? d : 365; };
/** La ruta dice de quién son las fichas que entrega. Sin fichas (lista vacía) no queda renglón. */
function leyo(c: Context<Entorno>, pacientes: Iterable<string | null | undefined>, extra: Omit<Leido, 'pacientes'> = {}) {
  c.set('lectura', { pacientes: [...new Set([...pacientes].filter((id): id is string => !!id))], ...extra });
}
export const comandoLectura = (ruta: string, cuenta: Pick<Cuenta, 'nombre' | 'login' | 'rol'>, { pacientes, comunidad, enVivo }: Leido): Comando => {
  const n = pacientes.length;
  return ['xadd', K.lecturas, '*', 'ruta', ruta, 'autor', cuenta.nombre, 'login', cuenta.login, 'rol', cuenta.rol,
    ...(enVivo ? ['enVivo', 1] : ['n', n]), ...(n === 1 ? ['pacienteId', pacientes[0]!] : n > 1 && n <= MAX_IDS_LECTURA ? ['pacientes', pacientes.join(',')] : []),
    ...(comunidad ? ['comunidad', comunidad] : [])];
};
/**
 * Hasta dónde se recorta, a partir del id del renglón recién escrito. Ese id lo pone Valkey con su reloj, el mismo
 * de los demás renglones: con el reloj de la API, si va adelantado, el recorte se llevaría lo que se acaba de anotar.
 * Nunca es negativo: Valkey rechazaría el comando.
 */
export const corteLecturas = (id: string) => Math.max(0, Number(id.split('-')[0]) - diasLecturas() * 86_400_000);
/** Lo que dice /api/salud: si la última lectura se pudo anotar. Mientras no, ninguna ruta con lee() entrega fichas. */
const estadoLecturas: { ok: boolean; desde?: string } = { ok: true };
/** Escribe el renglón. Si no se pudo, lo dice: quien llama no entrega. */
async function anotarLectura(ruta: string, cuenta: Pick<Cuenta, 'nombre' | 'login' | 'rol'>, leido: Leido) {
  const [xadd, ...args] = comandoLectura(ruta, cuenta, leido);
  try {
    const id = String(await valkey.call(xadd as string, ...args));
    // MINID aproximado: suelta bloques enteros ya vencidos sin recorrer el stream. Si no borra nada, no escribe en disco.
    // Que falle el recorte no quita que la lectura quedó anotada: se avisa y se entrega.
    await valkey.call('xtrim', K.lecturas, 'MINID', '~', corteLecturas(id)).catch((e) => console.error(`[lecturas] no se pudo recortar: ${(e as Error).message}`));
    if (!estadoLecturas.ok) console.warn('[lecturas] ya se pueden anotar otra vez');
    estadoLecturas.ok = true; delete estadoLecturas.desde;
    return true;
  } catch (e) {
    if (estadoLecturas.ok) { estadoLecturas.ok = false; estadoLecturas.desde = new Date().toISOString(); }
    console.error(`[lecturas] no se pudo anotar ${ruta}; no se entrega: ${(e as Error).message}`);
    return false;
  }
}
const SIN_ANOTAR = (c: Context) => c.json({ error: 'No se pudo anotar esta consulta en la bitácora de lecturas, así que no se entrega. Avisa a quien administra el servidor.', motivo: 'lectura-sin-anotar' }, 503);
const rutaDe = (c: Context) => `${c.req.method} ${routePath(c).replace(/^\/api/, '')}`;
/**
 * Va en toda ruta que entrega datos de pacientes (lo comprueba test/lecturas.ts recorriendo app.routes).
 * El renglón se escribe antes de contestar: si no se pudo anotar, o la ruta no dijo de quién eran, no se entrega.
 * Un 304 no deja renglón: no lleva fichas, el teléfono ya las tenía y eso quedó anotado cuando las bajó.
 */
const lee = () => Object.assign(createMiddleware<Entorno>(async (c, next) => {
  const ruta = rutaDe(c);
  await next();
  if (c.res.status >= 300) return;
  const leido = c.get('lectura');
  if (!leido) throw new Error(`[lecturas] ${ruta} entregó datos sin decir de quién eran`);
  // De una lista de varias comunidades, primero se quita lo ajeno (alcance.ts): el renglón dice solo lo que se entregó.
  const quitadas = await c.get('alcance')?.soloLoSuyo(c);
  if (c.res.status >= 300) return;
  if (quitadas?.size) leido.pacientes = leido.pacientes.filter((id) => !quitadas.has(id));
  if (leido.anotada || (!leido.pacientes.length && !leido.enVivo)) return;
  if (!(await anotarLectura(ruta, c.get('cuenta'), leido))) { c.res = undefined; c.res = SIN_ANOTAR(c); }
}), { lectura: true as const });
/**
 * Las rutas que no llevan `lee()`, y por qué. Una ruta nueva que no esté aquí tiene que llevarlo.
 * Las que escriben ya dejan su renglón en la bitácora de cambios.
 */
export const SIN_LECTURA: Record<string, string> = {
  'GET /api/organizacion': 'datos de la organización',
  'GET /api/salud': 'estado del servidor',
  'POST /api/sesion': 'entrar', 'GET /api/sesion': 'la cuenta propia', 'DELETE /api/sesion': 'salir',
  'POST /api/sync': 'escribe: cada evento queda en la bitácora de cambios; de las parecidas solo devuelve ids',
  'POST /api/duplicados/resolver': 'escribe: queda en la bitácora de cambios',
  'GET /api/decisiones': 'solo ids de fichas unidas o separadas, sin datos de nadie',
  'POST /api/seguimiento/:estudioId/atendido': 'escribe: queda en la bitácora de cambios',
  'GET /api/jornada/:comunidad': 'conteos del día, sin fichas',
  'POST /api/conflictos/:id/resolver': 'escribe: queda en la bitácora de cambios',
  'POST /api/estudios/:id/interpretacion': 'escribe: queda en la bitácora de cambios; devuelve lo que se acaba de capturar',
  'POST /api/estudios/:id/avisado': 'escribe: queda en la bitácora de cambios',
  'GET /api/resumen': 'cifras agregadas, sin fichas',
  'GET /api/estadisticas': 'totales, sin fichas',
  'POST /api/jornadas': 'jornadas programadas, sin pacientes', 'GET /api/jornadas': 'jornadas y conteos, sin fichas', 'DELETE /api/jornadas/:id': 'jornadas programadas, sin pacientes',
};

app.get('/organizacion', (c) => c.json(publica(ORGANIZACION)));
const sinComunidades: { n: number | null; visto: number } = { n: null, visto: -Infinity };
/** Cuántas cuentas activas (no suspendidas) no tienen comunidades ni alcance total. Recorre las cuentas: no va en cada petición. */
let contando: Promise<number> | null = null; // una cuenta a la vez, aunque la pidan varias peticiones
export function contarSinComunidades(): Promise<number> {
  return contando ??= (async () => {
    sinComunidades.visto = performance.now();
    const n = (await listarCuentas(valkey)).filter((cu) => !cu.suspendida && !sinLimite(cu as Cuenta) && !(Array.isArray(cu.comunidades) && cu.comunidades.length)).length;
    sinComunidades.n = n;
    return n;
  })().finally(() => { contando = null; });
}
/** El aviso del arranque: quien actualiza un servidor ve por qué su personal no ve pacientes. Sin nombres. */
export const avisoSinComunidades = (n: number) => n > 0
  ? `[alcance] ${n} cuenta(s) activa(s) sin comunidades asignadas: no ven a ninguna paciente. Míralas con «usuario lista» y asígnalas con «usuario comunidades <login> "<Comunidad>"» (docs/despliegue.md, «Comunidades de cada cuenta»).`
  : null;
// `lecturas.ok` en false: la bitácora de lecturas no se puede escribir (casi siempre, Valkey sin memoria) y no se están entregando fichas.
// `cuentasSinComunidades`: cuántas cuentas activas no ven a ninguna paciente porque no tienen comunidades asignadas
// (ver alcance.ts). Solo el número: /salud es pública. La primera vez se espera a contarlas; después se sirve lo último
// y se vuelve a contar, sin esperar, a lo más cada minuto. null: no se pudieron contar.
app.get('/salud', async (c) => {
  if (sinComunidades.n === null) await contarSinComunidades().catch(() => {});
  else if (performance.now() - sinComunidades.visto > 60_000) void contarSinComunidades().catch(() => {});
  return c.json({ ok: true, valkey: await valkey.ping(), cifrado: cifradoActivo(), lecturas: estadoLecturas, cuentasSinComunidades: sinComunidades.n, version: process.env.VERSION ?? 'desarrollo' });
});

const segura = () => ({ httpOnly: true, sameSite: 'Strict', secure: process.env.NODE_ENV === 'production' }) as const;
const cookieSesion = () => ({ ...segura(), path: '/api', maxAge: DIAS_SESION * 86400 });
const Entrar = z.object({ usuario: z.string().trim().min(1).max(80), contrasena: z.string().min(1).max(200) });
app.post('/sesion', async (c) => {
  // Un formulario de otro sitio puede mandar text/plain, pero no JSON: así no le abre a nadie una sesión ajena.
  if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) return c.json({ error: 'Manda el usuario y la contraseña como JSON.' }, 415);
  const body = Entrar.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'Escribe tu usuario y tu contraseña.' }, 400);
  const origen = origenDe(c.env?.incoming?.socket.remoteAddress, c.req.header('x-forwarded-for'));
  const r = await entrar(valkey, body.data.usuario, body.data.contrasena, origen, getCookie(c, cookieDispositivo(body.data.usuario)));
  // Coordinación se entera en la bitácora. Ni la IP ni lo que teclearon: solo qué cuenta.
  if (!r.ok && r.bloqueada) await bitacora({ tipo: 'cuenta-bloqueada', cuenta: r.bloqueada });
  if (!r.ok && r.motivo === 'ocupado') return c.json({ error: 'Hay muchas personas entrando a la vez. Inténtalo otra vez en un momento.' }, 503);
  if (!r.ok) return r.motivo === 'demasiados-intentos'
    ? c.json({ error: 'Demasiados intentos. Espera 15 minutos o pídele a coordinación que revise tu cuenta.' }, 429)
    : c.json({ error: 'El usuario o la contraseña no coinciden.' }, 401);
  setCookie(c, COOKIE, r.token, cookieSesion());
  // Sigue ahí después de salir: solo sirve para tener un límite de intentos propio, no para entrar.
  setCookie(c, cookieDispositivo(r.cuenta.login), r.dispositivo, { ...segura(), path: '/api/sesion', maxAge: DIAS_DISPOSITIVO * 86400 });
  return c.json({ token: r.token, cuenta: r.cuenta, venceEnDias: DIAS_SESION });
});
app.get('/sesion', (c) => {
  // El navegador renueva la suya igual que la de Valkey, o a los 7 días saldría aunque se use a diario.
  if (getCookie(c, COOKIE) === c.get('token')) setCookie(c, COOKIE, c.get('token'), cookieSesion());
  return c.json(c.get('cuenta'));
});
app.delete('/sesion', async (c) => {
  await salir(valkey, c.get('token'));
  deleteCookie(c, COOKIE, { path: '/api' });
  return c.json({ ok: true });
});

// El teléfono manda todo lo que juntó sin señal. Cada evento trae una llave
// única: si el envío se corta y se repite, Valkey lo detecta y no duplica. Cada evento
// queda entero o no queda (ver aplicarUnidad), así que ante un error se reenvía el lote.
type Parecida = { pacienteId: string; con: string; puntaje: number; razones: string[] };
type Aplicado = { estado: 'aplicado' | 'repetido'; marca: Marca; parecidas: Parecida[] };
async function aplicarEvento(ev: TEvento, base: Origen, rol: Rol): Promise<Aplicado> {
  if (ev.tipo === 'alta') {
    const r = await aplicarAlta(ev.paciente, base);
    return { estado: r.estado as Aplicado['estado'], marca: r.marca, parecidas: r.candidatas.map((d) => ({ pacienteId: ev.paciente.id, con: d.id, puntaje: d.puntaje, razones: d.razones })) };
  }
  const r = ev.tipo === 'estudio' ? await aplicarEstudio(ev.estudio, base, rol)
    : ev.tipo === 'visita' ? await aplicarVisita(ev.visita, base)
      : ev.tipo === 'consentimiento' ? await aplicarConsentimiento(ev.consentimiento, base)
        : await aplicarActualizacion(ev.actualizacion, base);
  return { estado: r.estado as Aplicado['estado'], marca: r.marca, parecidas: [] };
}
/** Un evento de la app instalada, como lo mandaría una de hoy. */
function alDia(ev: z.infer<typeof Evento>): TEvento {
  if (ev.tipo === 'alta') return { ...ev, paciente: conNombreDeHoy(ev.paciente) };
  if (ev.tipo === 'actualizacion') return { ...ev, actualizacion: { ...ev.actualizacion, campos: conNombreDeHoy(ev.actualizacion.campos) } };
  return ev;
}
const pacienteDe = (ev: TEvento) => (ev.tipo === 'estudio' ? ev.estudio : ev.tipo === 'visita' ? ev.visita : ev.tipo === 'consentimiento' ? ev.consentimiento : ev.tipo === 'actualizacion' ? ev.actualizacion : null)?.pacienteId;

type Resultado = { llave: string | null } & (
  | { estado: 'aplicado' | 'repetido'; redirigidoA?: string; porConfirmar?: true }
  | { estado: 'conflicto'; conflictoId: string; redirigidoA?: string }
  | { estado: 'rechazado'; motivo: string; reintentable: boolean });
/** Lo que afirmó el teléfono de un papanicolaou no se tomó por bueno: lo tiene que leer patología. */
async function esperaConfirmar({ id, tipo }: TEstudio) {
  const e = tipo === 'papanicolaou' ? (await ubicarEstudio(id))?.e : undefined;
  return !!e && (porConfirmar(e) || (e.etapa === 'en-laboratorio' && !!(e.declarado?.resultado || e.declarado?.clasificacion)));
}
async function aplicarV1(crudo: unknown, base: Omit<Origen, 'llave'>, rol: Rol, parecidas: Parecida[]): Promise<Resultado> {
  const leido = EventoV1.safeParse(crudo);
  if (!leido.success) {
    const llave = (crudo as { llave?: unknown } | null)?.llave;
    return { llave: typeof llave === 'string' ? llave : null, estado: 'rechazado', motivo: motivoDe(leido.error), reintentable: false };
  }
  const ev = leido.data, { llave } = ev, pacienteId = pacienteDe(ev);
  try {
    // Una paciente nunca se borra: si ya está aquí, seguirá estando al escribir.
    if (pacienteId && !(await valkey.hexists(K.paciente(pacienteId), 'id'))) return { llave, estado: 'rechazado', motivo: 'paciente-pendiente', reintentable: true };
    const r = await aplicarEvento(ev, { ...base, llave }, rol);
    parecidas.push(...r.parecidas);
    const nombrada = ev.tipo === 'alta' ? ev.paciente.id : pacienteId!;
    const viva = (await fichaViva(nombrada)).id;
    const destino = viva !== nombrada ? { redirigidoA: viva } : {};
    // También en un reintento: si la primera respuesta se perdió, el teléfono se entera aquí.
    return r.marca.conflictoId ? { llave, estado: 'conflicto', conflictoId: r.marca.conflictoId, ...destino }
      : { llave, estado: r.estado, ...destino, ...(ev.tipo === 'estudio' && await esperaConfirmar(ev.estudio) ? { porConfirmar: true as const } : {}) };
  } catch (e) {
    await valkey.ping(); // sin Valkey fallan todos: se contesta 500 y el teléfono reintenta el lote
    console.error('[sync] un evento no se pudo guardar:', ev.tipo, (e as Error).name);
    return { llave, estado: 'rechazado', motivo: 'error-interno', reintentable: true };
  }
}

/**
 * Los posibles duplicados que el teléfono puede ver. De una ficha de otra comunidad no se le entrega ni el id ni
 * por qué se parece: solo cuántas hay (`duplicadosFuera`), para que avise a coordinación. El par queda igual en
 * la cola de duplicados, que es de coordinación.
 */
async function duplicadosVisibles(alcance: Alcance, parecidas: Parecida[]) {
  const posiblesDuplicados: Parecida[] = [];
  for (const p of parecidas) if (await alcance.entraAPaciente(p.con)) posiblesDuplicados.push(p);
  const fuera = parecidas.length - posiblesDuplicados.length;
  return { posiblesDuplicados, ...(fuera ? { duplicadosFuera: fuera } : {}) };
}

app.post('/sync', solo(...BRIGADA), async (c) => {
  const cuerpo = await c.req.json().catch(() => null);
  if (cuerpo === null || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return c.json({ error: 'El cuerpo no es JSON válido.' }, 400);
  // El autor de cada evento es el que capturó (sin señal, en el teléfono); quien lo subió sale de la cuenta.
  const { login: sincronizo, rol } = c.get('cuenta'), alcance = c.get('alcance');
  const posiblesDuplicados: Parecida[] = [];
  if (cuerpo?.protocolo !== undefined) {
    if (cuerpo.protocolo !== PROTOCOLO) return c.json({ error: 'Actualiza la app para poder sincronizar.', minimo: PROTOCOLO, maximo: PROTOCOLO }, 426);
    const lote = SyncV1.safeParse(cuerpo);
    if (!lote.success) return c.json({ error: lote.error.issues }, 400);
    const { dispositivo, eventos } = lote.data, resultados: Resultado[] = [], epoca = await leerEpoca();
    // Se restauró un respaldo: el teléfono tiene que mandar primero lo que esta base perdió. Una corrección hecha
    // encima de otra que ya no está quedaría en conflicto sin que nadie se hubiera contradicho.
    if (lote.data.epoca && lote.data.epoca !== epoca) return c.json({ error: 'El servidor se restauró de un respaldo.', epoca }, 409);
    // Lo de una paciente de otra comunidad no se guarda: se rechaza ese evento y lo demás del lote entra.
    for (const [i, ev] of eventos.entries()) resultados.push(alcance.ajenas.has(i)
      ? { llave: typeof (ev as { llave?: unknown } | null)?.llave === 'string' ? (ev as { llave: string }).llave : null, ...RECHAZO_AJENO }
      : await aplicarV1(ev, { dispositivo, sincronizo }, rol, posiblesDuplicados));
    return c.json({ protocolo: PROTOCOLO, epoca, resultados, ...await duplicadosVisibles(alcance, posiblesDuplicados) });
  }
  const body = Sync.safeParse(cuerpo);
  if (!body.success) return c.json({ error: body.error.issues }, 400);
  const eventos = body.data.eventos.map(alDia);
  let aplicados = 0, repetidos = 0;
  const conflictos: { pacienteId: string; campos: string[] }[] = [];
  for (const ev of eventos) {
    const { estado, marca, parecidas } = await aplicarEvento(ev, { dispositivo: body.data.dispositivo, llave: ev.llave, sincronizo }, rol);
    posiblesDuplicados.push(...parecidas);
    if (marca.conflictoId) conflictos.push({ pacienteId: ev.tipo === 'alta' ? ev.paciente.id : pacienteDe(ev)!, campos: (marca.campos ?? []).map((k) => (k === 'idExterno' ? 'idEira' : k)) });
    if (estado === 'aplicado') aplicados++; else repetidos++;
  }
  return c.json({ aplicados, repetidos, ...await duplicadosVisibles(alcance, posiblesDuplicados), conflictos });
});

// Antes de salir a la jornada: el teléfono baja las pacientes de esa comunidad
// para poder reconocerlas sin señal.
// Quien baja sabe así de qué base es, aunque la hayan restaurado entre una petición y otra.
const conEpoca = async (c: Context) => c.header('X-Epoca', await leerEpoca());
app.get('/pacientes', solo(...BRIGADA), lee(), etag({ retainedHeaders: [...RETAINED_304_HEADERS, 'x-epoca'] }), sinUnionEnMedio(async (c) => {
  const comunidad = c.req.query('comunidad')?.trim();
  // Todas de un golpe, nadie: con 60,000 son 75 MB y tumban la API. Las cifras del panel salen de /resumen.
  if (!comunidad) return c.json({ error: 'Elige una comunidad para bajar a sus pacientes.' }, 400);
  await conEpoca(c);
  const ids = await valkey.smembers(K.comunidad(comunidad));
  const pacientes = [];
  const leidas: string[] = [];
  for (const lote of enLotes(ids)) for (const p of await leerFichas(lote)) { leidas.push(p.id); pacientes.push(ver(c, 'paciente', p)); }
  leyo(c, leidas, { comunidad: claveComunidad(comunidad) });
  return c.json(pacientes);
}));

app.get('/pacientes/:id', solo(...TODOS), lee(), sinUnionEnMedio(async (c) => {
  await conEpoca(c);
  const p = await leerPaciente(c.req.param('id')!);
  if (!p) return c.json({ error: 'no existe' }, 404);
  leyo(c, [p.id]);
  return c.json(ver(c, 'paciente', { ...p, ...(await resumenConsentimiento(p.id)), ...(await leerHistorial(p.id)) }));
}));

// Las firmas, solo para coordinación, y queda anotado que las vio. De una ficha unida, las de la que quedó.
app.get('/pacientes/:id/consentimientos', solo(...COORD), lee(), async (c) => {
  const id = c.req.param('id');
  if (!(await valkey.hexists(K.paciente(id), 'id'))) return c.json({ error: 'no existe' }, 404);
  const leido = await leerSinUnion(async () => { const viva = await fichaViva(id); return { viva, firmas: await leerConsentimientos(viva.id) }; });
  if (!leido) return UNIENDO();
  // Primero la lectura y luego el aviso en la bitácora de cambios: si la lectura no se pudo anotar, no se entrega y tampoco queda dicho que las vio.
  leyo(c, [leido.viva.id], { anotada: true });
  if (!(await anotarLectura(rutaDe(c), c.get('cuenta'), c.get('lectura')!))) return SIN_ANOTAR(c);
  await bitacora({ tipo: 'consentimiento-consultado', ...deQuien(leido.viva, id), ...firma(c) });
  return c.json(leido.firmas);
});

// Cola de revisión para la coordinadora: ella decide, nunca el sistema solo.
const Paginado = z.object({ limite: z.coerce.number().int().min(1).max(500).default(50), cursor: z.string().max(2000).optional() });
app.get('/duplicados', solo(...COORD), lee(), async (c) => {
  const q = Paginado.safeParse(c.req.query());
  if (!q.success) return c.json({ error: q.error.issues }, 400);
  const cursor = q.data.cursor ? deCursor(q.data.cursor) : undefined;
  if (cursor === null) return c.json({ error: 'Ese cursor no sirve. Vuelve a empezar desde la primera página.' }, 400);
  const pagina = await paginaDuplicados(valkey, K.duplicados, q.data.limite, cursor);
  const fichas = (await leerHashes(pagina.pares.flatMap(({ a, b }) => [K.paciente(a), K.paciente(b)]))).map(abrirPaciente);
  const pares = pagina.pares.map(({ a: _a, b: _b, ...par }, i) => {
    const [a, b] = [fichas[2 * i], fichas[2 * i + 1]];
    return { ...par, a: a && ver(c, 'paciente', a), b: b && ver(c, 'paciente', b) };
  });
  leyo(c, fichas.map((p) => p?.id));
  return c.json({ ...pagina, pares });
});

const Resolver = z.object({ a: Id, b: Id, decision: z.enum(['unir', 'separar']),
  versiones: z.object({ a: z.number().int().min(1), b: z.number().int().min(1) }).optional() }); // las que vio quien decide
app.post('/duplicados/resolver', solo(...COORD), async (c) => {
  const body = Resolver.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.issues }, 400);
  const { a, b, decision, versiones } = body.data;
  if (a === b) return c.json({ error: 'Elige dos fichas distintas.' }, 400);
  const estado = decision === 'separar' ? await separar(a, b, firma(c), versiones) : await unir(a, b, firma(c), versiones);
  if (estado === 'cambio') return c.json({ error: 'Una de las dos fichas cambió desde que la viste. Revísalas otra vez.', motivo: estado }, 409);
  if (estado === 'no-existe') return c.json({ error: 'No encontramos una de las dos fichas.' }, 404);
  if (estado === 'ya-unida') return c.json({ error: 'Una de las dos fichas ya se había unido.', motivo: estado }, 409);
  if (estado === 'distintas') return c.json({ error: 'Alguien ya marcó estas dos fichas como distintas.', motivo: estado }, 409);
  return c.json({ ok: true });
});

// Lo que decidió coordinación, para que cada teléfono lo aplique a las fichas que tiene. Solo ids:
// la puede leer enfermería. Cada cuenta recibe las decisiones cuyas dos fichas son de sus comunidades (la de la
// ficha viva): las demás se saltan, y el cursor avanza igual para que el teléfono no las vuelva a pedir.
const CURSOR = /^\d{1,19}-\d{1,19}$/;
const Decisiones = z.object({ desde: z.string().default('0-0'), limite: z.coerce.number().int().min(1).max(500).default(500) });
app.get('/decisiones', solo(...BRIGADA), async (c) => {
  const q = Decisiones.safeParse(c.req.query());
  if (!q.success) return c.json({ error: q.error.issues }, 400);
  const { desde, limite } = q.data;
  // Un cursor que esta lista no dio, o de un renglón que un respaldo restaurado ya no tiene: el teléfono empieza de cero.
  const reiniciar = () => c.json({ error: 'Ese cursor no es de esta lista.', reiniciar: true }, 400);
  if (!CURSOR.test(desde)) return reiniciar();
  const epoca = await leerEpoca();
  // Juntos: si algo entrara entre una lectura y la otra, un cursor bueno parecería malo.
  const [[falla, leidas], [, este]] = (await valkey.multi().xrange(K.decisiones, `(${desde}`, '+', 'COUNT', limite + 1).xrange(K.decisiones, desde, desde).exec())!;
  if (falla) throw falla;
  const filas = leidas as [string, string[]][];
  if (desde !== '0-0' && !(este as unknown[] | null)?.length) return reiniciar();
  const pagina = filas.slice(0, limite).map(([cursor, plano]) => {
    const { tipo, a, b, cuando } = Object.fromEntries(chunk2(plano)) as Record<string, string>;
    return { cursor, tipo, a, b, cuando: cuando ?? new Date(Number(cursor.split('-')[0])).toISOString() };
  });
  const { comunidades, entraAPaciente } = c.get('alcance');
  let decisiones = pagina;
  if (comunidades) { // con límite por comunidad: cada ficha se consulta una vez
    const entra = new Map<string, boolean>();
    for (const lote of enLotes([...new Set(pagina.flatMap((d) => [d.a, d.b]))])) await Promise.all(lote.map(async (id) => { entra.set(id, typeof id === 'string' && await entraAPaciente(id)); }));
    decisiones = pagina.filter((d) => entra.get(d.a) && entra.get(d.b));
  }
  return c.json({ epoca, decisiones, cursor: pagina.at(-1)?.cursor ?? desde, hayMas: filas.length > limite });
});

const identificar = (p: TPaciente) => ({ id: p.id, folio: p.folio, nombre: p.nombre, apellidoPaterno: p.apellidoPaterno, apellidoMaterno: p.apellidoMaterno, comunidad: p.comunidad });

// Lo que enfermería tiene que avisar: todo lo interpretado, normal o anormal. Si solo salieran los
// anormales, estar en la lista ya sería el resultado. Va por fecha de toma, que tampoco lo dice.
async function porAvisar(comunidad?: string) {
  const toca = tocaAvisar, out = [];
  for await (const x of conEstudio(await candidatas(K.idxAvisar, comunidad), toca))
    for (const e of x.estudios.filter(toca)) out.push({ estudioId: e.id, tipo: e.tipo, fecha: e.fecha, etapa: e.etapa, paciente: identificar(x.p) });
  return out.sort((a, b) => fechaMs(a.fecha) - fechaMs(b.fecha) || (a.estudioId < b.estudioId ? -1 : 1));
}

// C1: lo anormal tiene que llegar a tratamiento. Vencidos primero.
app.get('/seguimiento', solo(...BRIGADA), lee(), sinUnionEnMedio(async (c) => {
  const comunidad = c.req.query('comunidad');
  const filtro = comunidad ? { comunidad: claveComunidad(comunidad) } : {};
  if (c.get('cuenta').rol === 'enfermeria') {
    const filas = await porAvisar(comunidad);
    leyo(c, filas.map((f) => f.paciente.id), filtro);
    return c.json(filas.map((f) => ver(c, 'seguimiento', f)));
  }
  const ahora = Date.now();
  const filas = await valkey.zrange(K.seguimiento, 0, -1, 'WITHSCORES');
  const infos = await leerHashes(chunk2(filas).map(([id]) => K.segEstudio(id)));
  const donde = await ubicarEstudios(chunk2(filas).map(([id]) => id)), estudios = chunk2(filas).map(([id]) => donde.get(id));
  // De quién es lo dice la ficha donde está el estudio. Lo anotado en `info` solo vale si el estudio ya no aparece.
  const pacientes: (TPaciente | null)[] = [];
  for (const lote of enLotes(infos.map((x, i) => K.paciente(estudios[i]?.pacienteId ?? x.pacienteId ?? '')))) pacientes.push(...(await leerHashes(lote)).map(abrirPaciente));
  const out: unknown[] = [], ilegibles: unknown[] = [], leidas: string[] = [];
  for (const [i, [estudioId, puntaje]] of chunk2(filas).entries()) {
    const info = infos[i], estudio = estudios[i]?.e, p = pacientes[i];
    if (!p) continue;
    // Un plazo ilegible (dato viejo) no tumba la lista ni saca a la paciente de ella: un anormal no desaparece.
    // Se muestra como vencido, marcado para que alguien lo revise y al principio: los clientes no reordenan la lista.
    const ilegible = !Number.isFinite(Number(puntaje)), limite = ilegible ? ahora : Number(puntaje);
    if (ilegible) console.warn('seguimiento: un estudio tiene un plazo ilegible; se muestra como vencido');
    if (comunidad && claveComunidad(p.comunidad) !== claveComunidad(comunidad)) continue;
    leidas.push(p.id);
    (ilegible ? ilegibles : out).push(ver(c, 'seguimiento', {
      estudioId, tipo: info.tipo ?? estudio?.tipo, fecha: info.fecha ?? estudio?.fecha, motivo: info.motivo ?? (estudio && decidirSeguimiento(estudio)?.motivo) ?? 'resultado anormal',
      fechaLimite: new Date(limite).toISOString(), resultado: estudio?.resultado, interpretadoEn: estudio?.interpretadoEn,
      vencido: ilegible || limite < ahora,
      diasRestantes: Math.ceil((limite - ahora) / DIA_MS),
      paciente: identificar(p),
      ...(ilegible ? { revisar: 'plazo-ilegible' } : {}),
      ...(estudio?.avisadoEn ? { avisadoEn: estudio.avisadoEn } : {}), // avisar no lo cierra: falta que la atiendan
    }));
  }
  leyo(c, leidas, filtro);
  return c.json([...ilegibles, ...out]);
}));

/** Los demás conflictos no se abren: una firma pesa hasta 240 KB. */
async function* conflictosDeEstudio() {
  for (const lote of enLotes((await valkey.zrange(K.conflictos, 0, -1)).map(K.conflicto))) {
    const tipos = await leerJuntas<string | null>(lote, (k) => ['hget', k, 'tipo']);
    yield* await leerHashes(lote.filter((_, i) => tipos[i] === 'estudio'));
  }
}
// Imagen incompleta (BI-RADS 0) sin otra imagen después. No lleva fecha límite: ver reglas.ts.
/** Un teléfono lo marcó anormal, pero patología todavía no lo lee: no tiene plazo, y tampoco se queda callado. */
const porConfirmar = (e: TEstudioGuardado) => e.etapa === 'en-laboratorio' && !!e.declarado
  && !!decidirSeguimiento({ tipo: e.tipo, resultado: 'pendiente', ...e.declarado });
app.get('/seguimiento/incompletos', solo('medico', 'coordinacion'), lee(), sinUnionEnMedio(async (c) => {
  const comunidad = c.req.query('comunidad');
  const esImagen = (e: TEstudio) => e.tipo === 'mastografia' || e.tipo === 'ultrasonido';
  const plazos = await valkey.zrange(K.seguimiento, 0, -1, 'WITHSCORES');
  const conPlazo = new Map(plazos.flatMap((id, i) => (i % 2 ? [] : [[id, Number(plazos[i + 1])] as const])));
  // El id de un estudio puede haber llegado a nombre de dos señoras: se cuenta por las dos cosas.
  const deQuienEs = (p: TPaciente, e: TEstudio) => `${p.id}|${e.id}`;
  const fila = (p: TPaciente, e: TEstudio, motivo: string) => ({
    estudioId: e.id, tipo: e.tipo, fecha: e.fecha, motivo,
    paciente: { id: p.id, folio: p.folio, nombre: p.nombre, apellidoPaterno: p.apellidoPaterno, apellidoMaterno: p.apellidoMaterno, comunidad: p.comunidad },
  });
  const enConflicto = new Map<string, { limite: number; fila: ReturnType<typeof fila> }>();
  // Un resultado que chocó con otro no entra a seguimiento hasta que coordinación decida, pero alguien lo tiene que ver.
  for await (const h of conflictosDeEstudio()) {
    const e = h.tipo === 'estudio' ? abrirJson(h.propuesto) as TEstudio | null : null;
    const regla = e && decidirSeguimiento(e);
    if (!e || !(regla || estaIncompleto(e))) continue;
    const p = await leerPaciente((await fichaViva(h.pacienteId)).id);
    if (!p || (comunidad && claveComunidad(p.comunidad) !== claveComunidad(comunidad))) continue;
    // A ella ya la está siguiendo alguien, y no para más tarde de lo que pide este resultado.
    const limite = regla ? limiteSeguimiento(regla, e.fecha) : Infinity, previa = enConflicto.get(deQuienEs(p, e));
    if (previa && previa.limite <= limite) continue; // de varias propuestas, la que urge más
    if (conPlazo.has(e.id) && regla && conPlazo.get(e.id)! <= limite && (await ubicarEstudio(e.id))?.pacienteId === p.id) continue;
    enConflicto.set(deQuienEs(p, e), { limite, fila: fila(p, e, 'en-conflicto') });
  }
  const out = [...enConflicto.values()].map((x) => x.fila);
  for await (const { p, estudios } of conEstudio(await candidatas(K.idxIncompletos), (e) => porConfirmar(e) || estaIncompleto(e))) {
    if (comunidad && claveComunidad(p.comunidad) !== claveComunidad(comunidad)) continue;
    for (const e of estudios) {
      if (conPlazo.has(e.id) || enConflicto.has(deQuienEs(p, e))) continue;
      const motivo = porConfirmar(e) ? 'por-confirmar' : estaIncompleto(e) ? 'birads-0' : null;
      if (!motivo) continue;
      if (motivo === 'birads-0' && estudios.some((o) => esImagen(o) && o.resultado !== 'pendiente' && !estaIncompleto(o) && Date.parse(o.fecha) > Date.parse(e.fecha))) continue;
      out.push(fila(p, e, motivo));
    }
  }
  leyo(c, out.map((f) => f.paciente.id), comunidad ? { comunidad: claveComunidad(comunidad) } : {});
  return c.json(out.sort((a, b) => Date.parse(a.fecha) - Date.parse(b.fecha)));
}));
// Se quita solo lo que se leyó: patología pudo escribir otro resultado en medio.
const SCRIPT_ATENDER = `${LUA_COMANDOS}
if redis.call('ZSCORE', KEYS[1], ARGV[1]) ~= ARGV[2] or (redis.call('HGET', KEYS[2], 'pacienteId') or '') ~= ARGV[3] then return 'releer' end
if ARGV[4] ~= '' and not redis.call('LPOS', KEYS[3], ARGV[4]) then return 'releer' end
revisar(5, #ARGV)
correr(5, #ARGV)
return 'aplicado'`;
app.post('/seguimiento/:estudioId/atendido', solo('medico', 'coordinacion'), async (c) => {
  // Lo que se vio en la lista: de quién era, con qué plazo, qué resultado y cuándo lo interpretó patología. Los dos últimos, si la lista los traía.
  const body = z.object({ pacienteId: z.string().min(1), fechaLimite: z.string().min(1), resultado: Estudio.shape.resultado.optional(), interpretadoEn: z.string().optional() }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.issues }, 400);
  const id = c.req.param('estudioId'), visto = body.data;
  const { estado } = await hastaQueQuede(async () => {
    const limite = await valkey.zscore(K.seguimiento, id);
    if (limite == null) return { estado: 'no-esta' as const };
    const anotada = await valkey.hget(K.segEstudio(id), 'pacienteId') ?? '', u = await ubicarEstudio(id), pacienteId = u?.pacienteId || anotada; // como en la lista
    // Con un plazo ilegible la lista mandó la hora de ese momento: no hay fecha que comparar, y el script sí compara el puntaje.
    // Si el estudio ya no aparece, la lista no traía resultado y el esquema pone «pendiente»: tampoco se compara.
    const legible = Number.isFinite(Number(limite));
    if (visto.pacienteId !== pacienteId || (legible && Date.parse(visto.fechaLimite) !== Number(limite)) || (u && visto.resultado !== u.e.resultado) || visto.interpretadoEn !== u?.e.interpretadoEn) return CAMBIO;
    return { estado: (await valkey.eval(SCRIPT_ATENDER, 3, K.seguimiento, K.segEstudio(id), K.estudios(u?.pacienteId ?? ''), id, limite, anotada, u?.crudo ?? '', ...aplanar([
      ['zrem', K.seguimiento, id], ['del', K.segEstudio(id)],
      comandoBitacora({ tipo: 'seguimiento-atendido', pacienteId, estudioId: id, ...firma(c) }),
    ]))) as 'aplicado' | 'releer' };
  });
  if (estado === 'no-esta') return c.json({ error: 'no está en seguimiento' }, 404);
  if (estado === 'cambio') return c.json({ error: 'cambió mientras lo revisabas', motivo: 'cambio' }, 409);
  return c.json({ ok: true });
});

// C2: tablero de la jornada. Foto del día y, en vivo, cada alta/estudio/duplicado.
app.get('/jornada/:comunidad', solo(...BRIGADA), async (c) => {
  const dia = c.req.query('dia') ?? hoy();
  if (!diaValido(dia)) return c.json({ error: 'dia: fecha AAAA-MM-DD inválida' }, 400);
  return c.json(ver(c, 'conteo', await leerConteo(c.req.param('comunidad'), dia)));
});

app.get('/jornada/:comunidad/en-vivo', solo(...BRIGADA), lee(), (c) => {
  const comunidad = c.req.param('comunidad');
  // Abrir el tablero, o reconectarlo, no entrega fichas: trae conteos. Los avisos sí traen el id y el folio de una paciente,
  // así que el renglón se escribe antes del primero que se manda en esta conexión: uno por conexión, y solo si hubo avisos.
  leyo(c, []);
  const ruta = rutaDe(c);
  let anotada = false;
  return streamSSE(c, async (stream) => {
    const cola: string[] = [];
    let despertar: (() => void) | null = null;
    const soltar = await escuchar(K.canal(comunidad), (msg) => { cola.push(msg); despertar?.(); });
    let abierto = true;
    stream.onAbort(() => { abierto = false; despertar?.(); });
    const conteo = await leerConteo(comunidad);
    // La cuenta se relee antes de cada mensaje: si le cambiaron el rol con el tablero abierto, manda el nuevo;
    // y si le quitaron esta comunidad, se cierra. Sale de la misma lectura de la cuenta: no cuesta otra consulta.
    const rolAhora = async () => { const cuenta = (await autenticar(c, false))?.cuenta; return cuenta && BRIGADA.includes(cuenta.rol) && entraA(cuenta, comunidad) ? cuenta.rol : null; };
    const alAbrir = await rolAhora();
    if (alAbrir) await stream.writeSSE({ event: 'estado', data: JSON.stringify(vista(alAbrir, 'conteo', conteo)) });
    else abierto = false;
    while (abierto) {
      if (!cola.length) {
        // Espera un mensaje o 15 s para mandar un latido y que el proxy no corte.
        await new Promise<void>((r) => { despertar = r; setTimeout(r, 15_000); });
        despertar = null;
        if (!cola.length && abierto) await stream.writeSSE({ event: 'latido', data: '{}' });
      }
      const rol = abierto ? await rolAhora() : null;
      if (!rol) break; // cerró el tablero, o le cerraron la sesión con él abierto
      if (cola.length && abierto) { // uno por vuelta: la sesión se revisa antes de cada mensaje
        // La comunidad sale de un aviso que alguien publicó ahí, así que existe: lo que venga en la URL de un tablero sin avisos no se anota.
        if (!anotada && !(await anotarLectura(ruta, c.get('cuenta'), { pacientes: [], comunidad: claveComunidad(comunidad), enVivo: true }))) break; // sin renglón no se entrega
        anotada = true;
        const aviso = JSON.parse(cola.shift()!) as { tipo: string };
        await stream.writeSSE({ event: aviso.tipo, data: JSON.stringify(vista(rol, 'aviso', aviso)) });
      }
    }
    await soltar();
  });
});

// C4: buscar sin dar de alta. Con valkey-bundle usa KNN de valkey-search sobre
// vectores de trigramas fonéticos; sin el módulo, los sets de bloque. En los dos
// casos el puntaje final y las razones salen de coincidencias.ts.
let motor: Promise<'valkey-search' | 'bloques'> | null = null;
const obtenerMotor = () => (motor ??= (async () => {
  if (!(await hayModuloSearch(valkey))) return 'bloques' as const;
  await crearIndice(valkey);
  return 'valkey-search' as const;
})().catch((e) => { motor = null; throw e; }));
// Mientras el índice se llena se busca por bloques: un «no hay nadie» falso termina en otra alta de la misma señora.
// Se pregunta cada vez: el índice también se puede perder o rehacer con la API encendida.
async function motorParaBuscar() {
  if ((await obtenerMotor()) === 'bloques') return 'bloques' as const;
  const listo = await indiceListo(valkey).catch(() => { motor = null; return false; }); // sin índice: la siguiente búsqueda lo crea
  return listo ? 'valkey-search' as const : 'bloques' as const;
}

const Buscar = z.object({
  nombre: z.string().min(1), apellidoPaterno: z.string().min(1), apellidoMaterno: z.string().optional(),
  edad: z.coerce.number().int().min(0).max(120).optional(), nacimiento: z.string().optional(),
  comunidad: z.string().optional(), k: z.coerce.number().int().min(1).max(50).default(10),
});
app.get('/buscar', solo(...BRIGADA), lee(), async (c) => {
  const q = Buscar.safeParse(c.req.query());
  if (!q.success) return c.json({ error: q.error.issues }, 400);
  // Las ajenas se apartan antes de cada corte (los vecinos del índice y las k mejores): si no, le quitan el lugar a las propias.
  const { entra, comunidades } = c.get('alcance');
  const { k, ...resto } = q.data, datos = conEdadFechada(resto, hoy()); // la edad que se busca es la de hoy
  let m: 'valkey-search' | 'bloques' = await motorParaBuscar();
  const distancias = new Map<string, number>();
  // Se vuelve a preguntar después: si el índice se perdió o se rehízo en medio, esa respuesta no cuenta.
  const cercanas = m === 'valkey-search' ? await knn(valkey, datos, k * 3, comunidades ?? undefined).catch(() => null) : null;
  if (!cercanas || (await motorParaBuscar()) !== 'valkey-search') m = 'bloques';
  if (m === 'valkey-search') for (const r of cercanas!) distancias.set(r.id, r.distancia);
  else for (const id of await idsDeBloques(llavesBusqueda(datos))) distancias.set(id, NaN);
  const puntajes: { id: string; puntaje: number; razones: string[] }[] = [];
  for (const lote of enLotes([...distancias.keys()])) for (const p of await leerParaComparar(lote)) puntajes.push({ id: p.id, ...comparar(datos, p as DatosPaciente) });
  // Se compara otra vez con la ficha que se va a enseñar: la pudieron corregir o unir desde la primera lectura.
  // Si alguna ya no va o bajó de puntaje, se sigue con las que venían.
  const orden = puntajes.sort((a, b) => b.puntaje - a.puntaje), mejores: { ficha: TPaciente; puntaje: number; razones: string[] }[] = [];
  while (orden.length && !(mejores.length >= k && mejores[k - 1]!.puntaje >= orden[0]!.puntaje)) {
    const lote = orden.splice(0, k), fichas = (await leerHashes(lote.map(({ id }) => K.paciente(id)))).map(abrirPaciente);
    for (const [i, ficha] of fichas.entries()) if (ficha && ficha.id === lote[i]!.id && !(ficha as ReturnType<typeof fichaDe>).fusionadaEn && entra(ficha.comunidad)) mejores.push({ ficha, ...comparar(datos, ficha as DatosPaciente) });
    mejores.sort((a, b) => b.puntaje - a.puntaje);
  }
  leyo(c, mejores.slice(0, k).map(({ ficha }) => ficha.id)); // quiénes salieron; lo que se tecleó para buscar no se guarda
  return c.json({ motor: m, resultados: mejores.slice(0, k).map(({ ficha, puntaje, razones }) => {
    const distancia = distancias.get(ficha.id)!;
    return { paciente: ver(c, 'paciente', ficha), puntaje, razones, posible: puntaje >= UMBRAL_POSIBLE, ...(Number.isNaN(distancia) ? {} : { distancia }) };
  }) });
});

// Fichas de antes de `edadEn` y de `idExterno`. La edad se fecha el día en que se corrigió o, si no, el del alta, que es cuando se
// preguntó; el año estimado deja de recorrerse y las llaves de bloque se rehacen. Cada cambio entra
// solo si la ficha sigue como se leyó, y todo se puede repetir: si se corta, vuelve a empezar. Mientras
// corre, la API ya contesta bien porque `fichaDe` lee igual una ficha migrada que una sin migrar.
const SCRIPT_MIGRAR = `${LUA_COMANDOS}
if fusionada(KEYS[1]) ~= ARGV[1] or version(KEYS[1]) ~= tonumber(ARGV[2]) then return 'releer' end
revisar(3, #ARGV)
correr(3, #ARGV)
return 'aplicado'`;
const migrarFicha = (id: string, cambios: (h: Record<string, string>, p: ReturnType<typeof fichaDe>) => Comando[]) => hastaQueQuede(async () => {
  const h = await valkey.hgetall(K.paciente(id)), p = fichaDe(h);
  const comandos = cambios(h, p);
  if (!comandos.length) return { estado: 'nada' as const };
  return { estado: (await valkey.eval(SCRIPT_MIGRAR, 1, K.paciente(id), h.fusionadaEn ?? '', h.id ? p.version : 0, ...aplanar(comandos))) as 'aplicado' | 'releer' };
});
async function* recorrer(patron: string, tipo: string) {
  let cursor = '0';
  do {
    const [sigue, llaves] = await valkey.scan(cursor, 'MATCH', patron, 'COUNT', 500, 'TYPE', tipo);
    yield* llaves;
    cursor = sigue;
  } while (cursor !== '0');
}
/** El último día en que se corrigió la edad de cada ficha, según la bitácora. */
async function diasDeEdad() {
  const dias = new Map<string, string>();
  for (let desde = '-'; ;) {
    const filas = (await valkey.xrange(K.eventos, desde, '+', 'COUNT', 1000)) as [string, string[]][];
    for (const [sid, plano] of filas) {
      const f = Object.fromEntries(chunk2(plano));
      if (/^(actualizacion|conflicto-aceptar)$/.test(f.tipo ?? '') && f.pacienteId && f.campos?.split(',').includes('edad')) dias.set(f.pacienteId, diaDe(new Date(Number(sid.split('-')[0])).toISOString())!);
    }
    if (filas.length < 1000) return dias;
    desde = `(${filas[filas.length - 1][0]}`;
  }
}
async function migrarEdad() {
  const corregida = await diasDeEdad();
  // También las que ya se unieron: se pueden abrir por su id. Estudios y visitas no son hash.
  for await (const llave of recorrer('paciente:*', 'hash')) {
    await migrarFicha(llave.slice(K.paciente('').length), (h, leida) => {
      if (!h.id || !(h.idEira !== undefined || (h.edad && !h.edadEn))) return [];
      const p = h.edad && !h.edadEn && corregida.has(h.id) ? { ...leida, edadEn: corregida.get(h.id) } : leida;
      return [
        ['hset', llave, ...(p.edadEn ? ['edadEn', p.edadEn] : []), ...(p.idExterno ? ['idExterno', p.idExterno] : []), 'version', p.version],
        ['hdel', llave, 'idEira'],
        ...(p.fusionadaEn ? [] : llavesBloque(p).map((b): Comando => ['sadd', K.bloque(b), h.id])),
      ];
    });
  }
  // La edad sin fecha dejaba a la paciente en el año de cuando se guardó, y al corregirla o unirla
  // otro año se quedaba ahí. Se revisan todos los bloques por año, no solo los de las fichas migradas.
  for await (const llave of recorrer(K.bloque('ap-anio:*'), 'set')) {
    for (const id of await valkey.smembers(llave)) {
      await migrarFicha(id, (h, p) => (h.id && !p.fusionadaEn && llavesBloque(p).some((b) => K.bloque(b) === llave) ? [] : [['srem', llave, id]]));
    }
  }
  // Lo que espera a coordinación, con los mismos nombres: así se ve y se acepta como una corrección de hoy.
  for (const id of await valkey.zrange(K.conflictos, 0, -1)) {
    const h = await valkey.hgetall(K.conflicto(id));
    if (!h.propuesto || (h.tipo ?? 'correccion') !== 'correccion') continue;
    const alDiaDe = (texto: string) => conNombreDeHoy(JSON.parse(texto) ?? {});
    const propuesto = JSON.stringify(conEdadFechada(alDiaDe(h.propuesto) as TCampos, diaDe(h.creado) ?? hoy()));
    if (propuesto !== h.propuesto) await valkey.hset(K.conflicto(id), { propuesto, ...(h.actual && h.actual !== 'null' ? { actual: JSON.stringify(alDiaDe(h.actual)) } : {}) });
  }
}

// Al arrancar: completa lo que se cargó antes de C1/C4 (anormales sin seguimiento,
// pacientes sin vector). Cada migración corre una sola vez.
// La bandera va al final: si se corta, al volver a arrancar se repite completa.
async function unaVez(nombre: string, migrar: () => Promise<unknown>) {
  if (await valkey.exists(`migracion:${nombre}`)) return;
  await migrar();
  await valkey.set(`migracion:${nombre}`, new Date().toISOString());
}
/** La base se cifró con otra CLAVE_DATOS: seguir dejaría la mitad con una llave y la mitad con otra. */
export class LlaveDistinta extends Error {}
async function comprobarLlave() {
  const conocido = await valkey.get(K.testigo), { total, cerrados } = conocido ? { total: 1, cerrados: sePuedeDescifrar(conocido) ? 0 : 1 } : await contarCifrados();
  if (cerrados > total - cerrados) throw new LlaveDistinta(`CLAVE_DATOS no es la que cifró esta base: no abre ${cerrados} de ${total} datos. No se cambió nada: arranca con la llave de antes.`);
  // Ya venía mezclada: con ninguna llave se abre completa, y no arrancar dejaría a todos sin nada. Se queda la que abre al menos la mitad.
  if (cerrados) console.error(`[cifrado] ${cerrados} de ${total} datos cifrados no se abren con esta CLAVE_DATOS: se guardaron con otra. Se verán como ilegibles.`);
  const testigo = cifrar('CLAVE_DATOS');
  if (testigo === 'CLAVE_DATOS') return; // sin llave no hay nada que recordar
  // Si dos servidores arrancan a la vez con llaves distintas, manda el primero.
  if (!(await valkey.set(K.testigo, testigo, 'NX'))) { if (!sePuedeDescifrar((await valkey.get(K.testigo))!)) throw new LlaveDistinta('Otro servidor ya usa esta base con otra CLAVE_DATOS.'); }
}
/** Solo mientras no hay testigo: lo que esta base ya tenga cifrado, sea de la ficha, un estudio, una firma o un conflicto. */
async function contarCifrados() {
  let cursor = '0', total = 0, cerrados = 0;
  do {
    const [sigue, llaves] = await valkey.scan(cursor, 'COUNT', 1000);
    cursor = sigue;
    const suyas = llaves.filter((k) => /^(paciente:[^:]+(:estudios)?|consentimiento:.+|conflicto:.+)$/.test(k));
    if (!suyas.length) continue;
    const lote = valkey.pipeline();
    for (const k of suyas) k.endsWith(':estudios') ? lote.lrange(k, 0, -1) : lote.hvals(k);
    for (const x of cifradosEn(sinErrores(await lote.exec()).flat().join('\n'))) { total++; if (!seAbre(x)) cerrados++; }
  } while (cursor !== '0');
  return { total, cerrados };
}
// De una en una, cada escritura espera su propio fsync y 60,000 tardaban más de diez minutos. Las que van
// juntas comparten uno. Pocas a la vez: lo leído se escribe enseguida.
async function aCadaUna(ids: string[], hacer: (id: string) => Promise<unknown>) {
  for (const lote of enLotes(ids, 50)) await Promise.all(lote.map(hacer));
}
/** Lo que falta anotar de los estudios de una ficha. Si se une a otra en medio, sus estudios se buscan en la que quedó. */
const anotarEstudios = (id: string, comandos: (e: TEstudioGuardado, pacienteId: string) => Promise<Comando[]>) => hastaQueQuede(async () => {
  const anotar = async (pid: string) => {
    for (const crudo of await valkey.lrange(K.estudios(pid), 0, -1)) {
      const cs = await comandos(leerEstudio(crudo), pid);
      if (cs.length && !(await siSigueAhi(pid, crudo, cs))) return false;
    }
    return true;
  };
  if (!(await anotar(id))) return { estado: 'releer' };
  const viva = (await fichaViva(id)).id; // después de leer: así no se escapa lo que se movió antes
  return { estado: viva === id || await anotar(viva) ? 'listo' : 'releer' };
});
/**
 * Una preparación que no es de las demás: si falla se anota, las siguientes corren igual y esta se reintenta
 * sola. Solo para las que tienen camino de respaldo mientras no terminan (los índices de seguimiento y el de
 * la bitácora se contestan recorriendo todo).
 */
export async function aparte(que: string, hacer: () => Promise<unknown>, reintentoMs = 30_000): Promise<boolean> {
  try { await hacer(); return true; } catch (e) {
    console.error(`[preparar] ${que}: falló y lo demás sigue; se reintenta en ${reintentoMs / 1000} s:`, (e as Error).message);
    if (reintentoMs > 0) setTimeout(() => { void aparte(que, hacer, reintentoMs); }, reintentoMs).unref();
    return false;
  }
}
export async function preparar() {
  await comprobarLlave();
  // Brigada: estudios cargados antes de tener etapa → mapa estudio→paciente y cola del patólogo.
  await unaVez('patologia-v1', async () => {
    await aCadaUna(await valkey.smembers(K.todas), async (id) => {
      await anotarEstudios(id, async (e, suya) => [['hset', K.estudioPaciente, e.id, suya], ...(esDePatologia(e) ? [['zadd', K.patologia, 'NX', fechaMs(e.fecha), e.id]] : [])]);
    });
  });
  llave.confirmar();
  await unaVez('seguimiento-v1', async () => {
    await aCadaUna(await valkey.smembers(K.todas), async (id) => {
      await anotarEstudios(id, async (e, suya) => (e.resultado === 'anormal' && (await valkey.zscore(K.seguimiento, e.id)) == null ? comandosSeguimiento({ ...e, pacienteId: suya }, decidirSeguimiento(e)!) : [])); // anormal siempre da plazo
    });
  });
  await unaVez('vectores-v1', async () => {
    await aCadaUna(await valkey.smembers(K.todas), async (id) => {
      const p = await leerPaciente(id);
      if (!p || (p as Record<string, unknown>).fusionadaEn) return;
      const m = valkey.multi(); guardarVector(m, id, p); sinErrores(await m.exec());
    });
  });
  // Comunidades guardadas con acento en la llave.
  await unaVez('comunidades-v1', async () => {
    const anterior = (c: string) => c.toLowerCase().trim();
    for (const id of await valkey.smembers(K.todas)) {
      const c = await valkey.hget(K.paciente(id), 'comunidad');
      if (!c || anterior(c) === claveComunidad(c)) continue;
      await valkey.smove(`pacientes:comunidad:${anterior(c)}`, K.comunidad(c), id);
      // El conteo de hoy. Los de otros días caducan solos.
      if (await valkey.exists(`jornada:${anterior(c)}:${hoy()}`)) await valkey.renamenx(`jornada:${anterior(c)}:${hoy()}`, K.jornada(c, hoy()));
    }
  });
  await leerEpoca();
  await rellenarDecisiones();
  await unaVez('edad-v1', migrarEdad);
  await aparte('índices de seguimiento (mientras, se recorre a todas)', reconstruirIndices);
  // Las sumas del resumen son un atajo: si no se pueden rehacer, la API arranca igual y el resumen recorre a todas.
  await reconstruirResumen().catch((e) => console.error('[resumen] no se pudieron rehacer las sumas; el resumen se contesta con el cálculo completo:', (e as Error).message));
  await aparte('índice de la bitácora (mientras, la bitácora de una paciente se contesta recorriéndola)', async () => {
    try { await indexarBitacora(valkey); indiceDeBitacora.alDia = true; } catch (e) { indiceDeBitacora.alDia = false; throw e; }
  });
  const m = await obtenerMotor();
  // Altas guardadas justo antes de una caída, sin su búsqueda de duplicados.
  for (const id of await valkey.smembers(K.porBuscar)) await completarDuplicados(id);
  return m;
}

// --- Conflictos (Reto 1): la coordinadora decide qué versión queda ----------
/** null si está cifrado con otra llave. */
const abrirJson = (texto: string) => (sePuedeDescifrar(texto) ? JSON.parse(descifrar(texto)) as Record<string, unknown> | null : null);
// Los de antes no traen `tipo` ni la lista de campos: todos eran correcciones.
const camposDe = (h: Record<string, string>) => (h.campos ? JSON.parse(h.campos) as string[] : Object.keys(abrirJson(h.propuesto) ?? {}));
async function leerConflicto(id: string) {
  const h = await valkey.hgetall(K.conflicto(id));
  if (!h.id) return null;
  const tipo = (h.tipo ?? 'correccion') as NuevoConflicto['tipo'];
  const propuesto = abrirJson(h.propuesto), alRecibir = abrirJson(h.actual);
  const viva = await fichaViva(h.pacienteId); // la ficha pudo unirse a otra desde que chocó
  const p = (await leerPaciente(viva.id)) as ConVersion | null;
  const registro = tipo === 'correccion' ? undefined : REGISTROS[tipo], mostrar = (x: object | null) => x && (registro?.mostrar?.(x) ?? x);
  const guardado = registro ? await registro.leer(h.entidad) as Record<string, unknown> | null : null;
  // Un id repetido puede ser de dos señoras: sin esto, lo de una se leería bajo el nombre de la otra.
  const deOtra = tipo !== 'alta' && guardado?.pacienteId ? await leerPaciente((await fichaViva(String(guardado.pacienteId))).id) : null;
  return {
    id: h.id, tipo, pacienteId: viva.id, autor: h.autor, dispositivo: h.dispositivo, creado: h.creado, motivo: h.motivo,
    versionBase: Number(h.versionBase), versionActual: p?.version ?? null,
    // actual = lo que la paciente tiene hoy; alRecibir = lo que tenía cuando llegó el cambio.
    campos: propuesto ? camposDe(h).map((campo) => ({
      campo, propuesto: propuesto[campo] ?? null,
      actual: p ? (p as Record<string, unknown>)[campo] ?? null : null,
      alRecibir: alRecibir ? alRecibir[campo] ?? null : null,
    })) : [],
    // Lo que no se puede corregir campo por campo se compara completo.
    ...(registro ? { propuesto: mostrar(propuesto), actual: mostrar(guardado) } : {}),
    ...(deOtra && deOtra.id !== viva.id ? { pacienteActual: identificar(deOtra) } : {}),
    ...(guardado?.firma && JSON.stringify(guardado.firma) !== JSON.stringify(propuesto?.firma) ? { firmaDistinta: true } : {}),
    paciente: p ? identificar(p) : null,
  };
}

app.get('/conflictos', solo(...COORD), lee(), async (c) => {
  const out = (await Promise.all((await valkey.zrange(K.conflictos, 0, 100)).map(leerConflicto))).filter((cf) => cf !== null);
  leyo(c, out.flatMap((cf) => [cf.paciente?.id, 'pacienteActual' in cf ? cf.pacienteActual?.id : undefined]));
  return c.json(out);
});

// Aceptar escribe en el expediente: hay que decir qué ficha se vio, tal como vino en GET /conflictos.
const Visto = z.object({ pacienteId: z.string().min(1), version: z.number().int().min(0) });
const ResolverConflicto = z.discriminatedUnion('decision', [z.object({ decision: z.literal('aceptar'), visto: Visto }), z.object({ decision: z.literal('rechazar') })]);
/** Lo que ya estaba en otra visita se queda ahí, salvo que sea del mismo día que la que se acepta. */
async function comoOtraVisita(v: TVisita, recibida: string) {
  const viva = await fichaViva(recibida), visitas = await leerVisitas(viva.id), origen = viva.id === recibida ? undefined : recibida;
  const noSon = (await leerEstudios(viva.id)).filter((e) => e.visitaId === v.id && e.fichaOriginal === origen && diaDe(e.fecha) !== diaDe(v.fecha) && suyas(e, visitas).length);
  return { visitaOriginal: v.id, ...(noSon.length ? { noSon: noSon.map((e) => e.id).join(',') } : {}) };
}
app.post('/conflictos/:id/resolver', solo(...COORD), async (c) => {
  const body = ResolverConflicto.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.issues }, 400);
  const id = c.req.param('id'), { decision } = body.data, visto = body.data.decision === 'aceptar' ? body.data.visto : undefined;
  if ((await valkey.zscore(K.conflictos, id)) == null) return c.json({ error: 'no está pendiente' }, 404);
  const h = await valkey.hgetall(K.conflicto(id)) as Record<string, string>;
  const recibida = h.otraPacienteId ?? h.pacienteId; // la que nombró el teléfono
  const campos = camposDe(h);
  // Sin caducidad: lo propuesto se conserva se acepte o no.
  const cierre: Cierre = { conflicto: id, visto, comandos: (de, version) => [
    ['zrem', K.conflictos, id],
    ['hset', K.conflicto(id), 'estado', decision, 'resuelto', new Date().toISOString(), ...(version ? ['version', version] : [])],
    comandoBitacora({ tipo: `conflicto-${decision}`, ...de, conflictoId: id, campos: nombrar(campos).join(','), ...firma(c), version }),
  ] };
  const agregar = h.tipo && h.tipo !== 'correccion' ? REGISTROS[h.tipo as TEvento['tipo']]?.agregar : undefined;
  let r: { estado: string; version?: number };
  // Nadie pudo ver qué se propuso: no hay nada que aceptar.
  const propuesto = decision === 'aceptar' ? abrirJson(h.propuesto) : null;
  if (decision === 'aceptar' && !propuesto) return c.json({ error: 'La CLAVE_DATOS actual no puede abrir lo que se propuso. No se guardó nada.' }, 503);
  if (!propuesto || (!agregar && !campos.length)) r = await cerrarSinCambios(cierre, decision, recibida);
  else {
    // Lo que no traía no se borra: nada más se dejó ver.
    const nuevos = campos.filter((k) => propuesto[k] != null);
    if (agregar && !(await valkey.hexists(K.paciente(recibida), 'id'))) return c.json({ error: 'la paciente no existe' }, 409);
    // El registro nuevo toma el id del conflicto, salvo que un teléfono ya lo haya usado para otra cosa.
    const nuevo = agregar && (await REGISTROS[h.tipo as TEvento['tipo']]!.leer(id)) ? randomUUID() : id;
    r = agregar ? await agregar({ ...propuesto, id: nuevo, ...(h.tipo === 'visita' ? await comoOtraVisita(propuesto as TVisita, recibida) : {}) }, { dispositivo: h.dispositivo, llave: `conflicto:${id}`, sincronizo: h.sincronizo }, h.rol as Rol, cierre)
      : nuevos.length ? await forzarCampos(recibida, Object.fromEntries(nuevos.map((k) => [k, propuesto[k]])) as TCampos, cierre)
        : await cerrarSinCambios(cierre, decision, recibida);
  }
  if (r.estado === 'no-existe') return c.json({ error: 'la paciente no existe' }, 409);
  if (r.estado === 'cerrado') return c.json({ error: 'no está pendiente' }, 404);
  // `repetido`: alguien usó ese id en este instante. Sigue pendiente y no se guardó.
  if (r.estado === 'cambio' || (r.estado === 'repetido' && (await valkey.zscore(K.conflictos, id)) != null)) return c.json({ error: 'la ficha cambió mientras la revisabas', motivo: 'cambio' }, 409);
  return c.json({ ok: true, ...(r.version ? { version: r.version } : {}) });
});

// --- Bitácora (Reto 1): quién, qué, cuándo, de qué paciente. Sin datos clínicos.
// El índice por paciente se usa cuando `preparar` ya lo completó. En las pruebas no corre `preparar`
// y todo lo escribe esta versión, así que está al día desde el principio.
export const indiceDeBitacora = { alDia: process.env.NODE_ENV === 'test' };
const Bitacora = z.object({ limite: z.coerce.number().int().min(1).max(500).default(50), pacienteId: z.string().optional() });
app.get('/bitacora', solo(...COORD), lee(), async (c) => {
  const q = Bitacora.safeParse(c.req.query());
  if (!q.success) return c.json({ error: q.error.issues }, 400);
  const { limite, pacienteId } = q.data;
  const out: Record<string, unknown>[] = [];
  // La respuesta es una lista y así la leen el panel y la app: el aviso de que hay historia fuera de
  // Valkey (archivada y borrada, ver archivado.ts) va en encabezados, no dentro de la lista.
  const archivada = await historiaArchivada(valkey);
  if (archivada) { c.header('X-Bitacora-Archivada-Hasta', archivada.hasta); c.header('X-Bitacora-Archivados', String(archivada.renglones)); }
  /** false cuando ya hay `limite`. */
  const anotar = async (filas: [string, string[]][]) => {
    for (const [sid, plano] of filas) {
      const f: Record<string, string> = {};
      for (let i = 0; i < plano.length; i += 2) f[plano[i]] = plano[i + 1];
      // Entradas viejas (antes del Reto 1) usaban a/b/estudio.
      const fila = {
        id: sid,
        cuando: new Date(Number(sid.split('-')[0])).toISOString(),
        tipo: f.tipo,
        autor: f.autor ?? null,
        ...(f.login ? { login: f.login } : {}),
        ...(f.cuenta ? { cuenta: f.cuenta } : {}),
        dispositivo: f.dispositivo ?? null,
        pacienteId: f.pacienteId ?? f.a ?? null,
        ...(f.otraPacienteId ?? f.b ? { otraPacienteId: f.otraPacienteId ?? f.b } : {}),
        ...(f.estudioId ?? f.estudio ? { estudioId: f.estudioId ?? f.estudio } : {}),
        ...(f.visitaId ? { visitaId: f.visitaId } : {}),
        ...(f.consentimientoId ? { consentimientoId: f.consentimientoId } : {}),
        ...(f.conflictoId ? { conflictoId: f.conflictoId } : {}),
        ...(f.campos ? { campos: f.campos.split(',') } : {}),
        ...(f.version ? { version: Number(f.version) } : {}),
        ...(f.jornadaId ? { jornadaId: f.jornadaId } : {}),
        ...(f.comunidad ? { comunidad: f.comunidad } : {}),
        ...(f.sincronizo ? { sincronizo: f.sincronizo } : {}),
      };
      if (pacienteId && fila.pacienteId !== pacienteId && fila.otraPacienteId !== pacienteId) continue;
      if (fila.pacienteId) (fila as Record<string, unknown>).folio = (await valkey.hget(K.paciente(fila.pacienteId), 'folio')) ?? null;
      out.push(fila);
      if (out.length >= limite) return false;
    }
    return true;
  };
  // De una paciente: por su índice, sin recorrer la bitácora. Mientras el índice no está al día, como antes.
  if (pacienteId && indiceDeBitacora.alDia) {
    await anotar(await renglonesDe(valkey, pacienteId, limite));
  } else for (let fin = '+'; ;) {
    const filas = (await valkey.xrevrange(K.eventos, fin, '-', 'COUNT', 500)) as [string, string[]][];
    if (!(await anotar(filas)) || filas.length < 500) break;
    fin = '(' + filas[filas.length - 1][0];
  }
  leyo(c, out.flatMap((f) => [f.pacienteId, f.otraPacienteId] as (string | null | undefined)[]));
  return c.json(out);
});

// Quién leyó qué. Solo coordinación, como la bitácora de cambios; y consultarla también queda anotado.
// De una lista de más de MAX_IDS_LECTURA fichas solo se sabe cuántas eran y, si se pidió por comunidad, de cuál.
// `antes` es el `id` del último renglón recibido: así se pagina hacia atrás, por ejemplo para exportarla antes de que se recorte.
const Lecturas = z.object({ limite: z.coerce.number().int().min(1).max(500).default(50), pacienteId: z.string().optional(), login: z.string().optional(), antes: z.string().regex(/^\d+-\d+$/).optional() });
app.get('/bitacora/lecturas', solo(...COORD), lee(), async (c) => {
  const q = Lecturas.safeParse(c.req.query());
  if (!q.success) return c.json({ error: q.error.issues }, 400);
  const { limite, pacienteId, login, antes } = q.data, out = [], vistas: string[] = [];
  for (let fin = antes ? `(${antes}` : '+'; out.length < limite;) {
    const filas = (await valkey.xrevrange(K.lecturas, fin, '-', 'COUNT', 500)) as [string, string[]][];
    for (const [sid, plano] of filas) {
      const f = Object.fromEntries(chunk2(plano)) as Record<string, string>, pacientes = f.pacienteId ? [f.pacienteId] : f.pacientes?.split(',') ?? [];
      if ((pacienteId && !pacientes.includes(pacienteId)) || (login && f.login !== login)) continue;
      vistas.push(...pacientes);
      out.push({
        id: sid, cuando: new Date(Number(sid.split('-')[0])).toISOString(), ruta: f.ruta, autor: f.autor ?? null, login: f.login ?? null, rol: f.rol ?? null,
        pacienteId: f.pacienteId ?? null, ...(f.pacientes ? { pacientes } : {}), n: f.n ? Number(f.n) : null,
        ...(f.comunidad ? { comunidad: f.comunidad } : {}), ...(f.enVivo ? { enVivo: true } : {}),
      });
      if (out.length >= limite) break;
    }
    if (filas.length < 500) break;
    fin = `(${filas[filas.length - 1]![0]}`;
  }
  leyo(c, vistas);
  return c.json(out);
});

// --- Brigada: estado de la jornada, patología y resumen al regresar ----------
// Estado efectivo = estado de la visita; si no hay, lo que va después de la última
// coma en el municipio («San Martín Peras, Oaxaca» → «Oaxaca»); si no, «Sin estado».
export const SIN_ESTADO = 'Sin estado';
export function estadoDeMunicipio(municipio?: string) {
  if (!municipio || !municipio.includes(',')) return undefined;
  return municipio.slice(municipio.lastIndexOf(',') + 1).trim() || undefined;
}

type Expediente = { p: TPaciente; estudios: TEstudioGuardado[]; visitas: TVisita[]; estado: string; /** El id con el que se pidió. */ llave: string };

/** Pacientes con estudios y visitas, un lote en memoria a la vez: 60,000 juntas no caben en la API. Las fusionadas no cuentan. */
async function* expedientes(ids: string[], ilegibles: 'truena' | 'salta' = 'truena') { for (const lote of enLotes(ids)) yield* await cargarLote(lote, ilegibles); }
/** Solo las que tienen algún estudio que cumple `cual`: de las demás se leen nada más los estudios. */
async function* conEstudio(ids: string[], cual: (e: TEstudioGuardado) => boolean) {
  for (const todas of enLotes(ids, 500)) {
    const lote = await soloVivas(todas);
    const listas = await leerJuntas<string[]>(lote, (id) => ['lrange', K.estudios(id), 0, -1]);
    yield* expedientes(lote.filter((_, i) => listas[i].some((s) => cual(conEtapa(JSON.parse(s) as TEstudioGuardado)))));
  }
}
/** Con `salta`, un renglón de estudio que no se puede leer (una escritura cortada) no cuenta, en vez de tronar: así lee el resumen. */
async function cargarLote(ids: string[], ilegibles: 'truena' | 'salta' = 'truena'): Promise<Expediente[]> {
  // Igual con una fecha que no es fecha (entró antes de que se validara): se salta y se avisa cuántas, sin decir de quién.
  let sinFecha = 0;
  const leer = (s: string): TEstudioGuardado[] => {
    try {
      const e = conEtapa(JSON.parse(s) as TEstudioGuardado);
      if (ilegibles === 'salta' && Number.isNaN(Date.parse(e.fecha))) { sinFecha++; return []; }
      return [e];
    } catch (e) { if (ilegibles === 'salta') return []; throw e; }
  };
  const p1 = valkey.pipeline();
  for (const id of ids) p1.hgetall(K.paciente(id)).lrange(K.estudios(id), 0, -1).zrange(K.visitas(id), 0, -1);
  const r1 = sinErrores(await p1.exec());
  const crudos = ids.map((llave, i) => ({ llave, h: r1[3 * i] as Record<string, string>, est: r1[3 * i + 1] as string[], vids: r1[3 * i + 2] as string[] }))
    .filter((x) => x.h?.id && !x.h.fusionadaEn);
  const p2 = valkey.pipeline();
  for (const x of crudos) for (const v of x.vids) p2.hgetall(K.visita(v));
  const visitas = sinErrores(await p2.exec()) as Record<string, string>[];
  let i = 0;
  const salida = crudos.map((x) => {
    const vs = x.vids.map(() => visitas[i++]).filter((v) => v?.id) as unknown as TVisita[];
    const p = fichaDe(x.h);
    // La paciente queda en el estado de su visita más reciente que lo diga.
    const ultima = [...vs].reverse().find((v) => v.estado?.trim());
    const estado = ultima?.estado?.trim() || estadoDeMunicipio(p.municipio) || SIN_ESTADO;
    return { p, llave: x.llave, visitas: vs, estado, estudios: enlazar(x.est.flatMap(leer), vs) };
  });
  if (sinFecha) console.warn('[resumen] estudios guardados con una fecha ilegible, no se cuentan:', sinFecha);
  return salida;
}

// Estado y comunidad de un estudio: los de su visita; si no, los de la paciente.
function lugarEstudio(x: Expediente, e: TEstudio) {
  const v = e.visitaId ? x.visitas.find((v) => v.id === e.visitaId) : undefined;
  return { estado: v?.estado?.trim() || x.estado, comunidad: v?.comunidad || x.p.comunidad };
}
function lugarVisita(x: Expediente, v: TVisita) {
  return { estado: v.estado?.trim() || estadoDeMunicipio(x.p.municipio) || SIN_ESTADO, comunidad: v.comunidad || x.p.comunidad };
}

const Filtros = z.object({ estado: z.string().trim().min(1).optional(), comunidad: z.string().trim().min(1).optional() });
type TFiltros = z.infer<typeof Filtros>;
const coincide = (f: TFiltros, l: { estado: string; comunidad: string }) =>
  (!f.estado || clave(f.estado) === clave(l.estado)) && (!f.comunidad || claveComunidad(f.comunidad) === claveComunidad(l.comunidad));

type Ubicado = { pacienteId: string; crudo: string; e: TEstudioGuardado };
// Hace algo con un estudio solo si sigue, tal como se leyó, en la lista de esa ficha: una unión lo pudo mover.
const SCRIPT_SI_SIGUE = `${LUA_COMANDOS}
if not redis.call('LPOS', KEYS[1], ARGV[1]) then return 0 end
revisar(2, #ARGV)
correr(2, #ARGV)
return 1`;
const siSigueAhi = (pacienteId: string, crudo: string, comandos: Comando[]) => valkey.eval(SCRIPT_SI_SIGUE, 1, K.estudios(pacienteId), crudo, ...aplanar(comandos));

// Busca en qué lista vive cada estudio. Primero el mapa; los que no estén ahí (datos viejos) se buscan
// todos juntos en un solo recorrido, un lote a la vez, y se corrige el mapa.
async function ubicarEstudios(ids: string[]): Promise<Map<string, Ubicado>> {
  const hallados = new Map<string, Ubicado>();
  if (!ids.length) return hallados;
  const buscarEn = async (lote: string[], esEl: (id: string, pacienteId: string) => boolean) => {
    const listas = await leerJuntas<string[]>(lote, (pid) => ['lrange', K.estudios(pid), 0, -1]);
    for (const [i, lista] of listas.entries()) for (const crudo of lista) {
      const e = JSON.parse(crudo) as TEstudioGuardado;
      if (!hallados.has(e.id) && esEl(e.id, lote[i]!)) hallados.set(e.id, { pacienteId: lote[i]!, crudo, e: conEtapa(e) });
    }
  };
  const guardado = new Map<string, string>();
  for (const lote of enLotes(ids)) for (const [i, pid] of (await valkey.hmget(K.estudioPaciente, ...lote)).entries()) if (pid) guardado.set(lote[i]!, pid);
  for (const lote of enLotes([...new Set(guardado.values())])) await buscarEn(lote, (id, pid) => guardado.get(id) === pid);
  const faltan = new Set(ids.filter((id) => !hallados.has(id)));
  if (!faltan.size) return hallados;
  const buscados = [...faltan];
  for (const lote of enLotes(await valkey.smembers(K.todas))) {
    await buscarEn(lote, (id) => faltan.delete(id));
    if (!faltan.size) break;
  }
  await aCadaUna(buscados.filter((id) => hallados.has(id)), (id) => { const { pacienteId, crudo } = hallados.get(id)!; return siSigueAhi(pacienteId, crudo, [['hset', K.estudioPaciente, id, pacienteId]]); });
  return hallados;
}
const ubicarEstudio = async (id: string) => (await ubicarEstudios([id])).get(id) ?? null;

// Cambia un estudio dentro de la lista solo si sigue igual que cuando se leyó
// (compare-and-swap por valor en Lua): dos patólogos a la vez no se pisan.
// En el mismo script van la cola de patología, el seguimiento y la bitácora. Si ya está el
// valor nuevo, la conexión reenvió un comando que sí se aplicó.
// ARGV: el estudio leído, el nuevo, cuántos estudios tenía la ficha al leerla, esos estudios, el largo de lo que
// se hace solo si la ficha sigue con esos mismos (sacarla de un índice), eso, y lo que se hace siempre.
const SCRIPT_CAMBIAR_ESTUDIO = `${LUA_COMANDOS}
local lista, n = redis.call('LRANGE', KEYS[1], 0, -1), tonumber(ARGV[3])
local poda = 4 + n
local resto = poda + ARGV[poda] + 1
for i, v in ipairs(lista) do
  if v == ARGV[2] then return 1 end
  if v == ARGV[1] then
    revisar(poda + 1, #ARGV)
    local igual = #lista == n
    for j, x in ipairs(lista) do if x ~= ARGV[3 + j] then igual = false end end
    ensuciar(KEYS[1])
    redis.call('LSET', KEYS[1], i - 1, ARGV[2])
    if igual then correr(poda + 1, resto - 1) end
    correr(resto, #ARGV)
    return 1
  end
end
return 0`;

type Cambio = { error: 'no-existe' | 'conflicto' | 'llave'; etapa?: TEtapa | 'cambio' } | { estudio: TEstudioGuardado };
/** `fn` dice qué campos cambian. La nota guardada no se descifra: si no viene otra, se queda byte por byte. */
async function cambiarEstudio(id: string, fn: (e: TEstudioGuardado) => Partial<TEstudioGuardado> | { conflicto: TEtapa | 'cambio' } | null, ademas: (e: TEstudioGuardado) => Comando[]): Promise<Cambio> {
  for (let intento = 0; intento < 5; intento++) {
    const u = await ubicarEstudio(id);
    if (!u) return { error: 'no-existe' };
    const cambios = fn(u.e);
    if (!cambios) return { error: 'no-existe' };
    if ('conflicto' in cambios) return { error: 'conflicto', etapa: cambios.conflicto };
    // Una nota nueva reemplaza a la anterior, pero no a una que esta llave no puede abrir.
    if (cambios.nota && u.e.nota && !sePuedeDescifrar(u.e.nota)) return { error: 'llave' };
    // Lo que decía quien tomó la muestra no se pierde: pasa a `declarado`. La nota, tal como está cifrada.
    const reemplaza = { nota: !!cambios.nota, clasificacion: 'clasificacion' in cambios };
    const suyo = Object.fromEntries((['nota', 'clasificacion'] as const).filter((k) => reemplaza[k] && u.e[k] && !u.e.declarado?.[k]).map((k) => [k, u.e[k]]));
    const anterior = Object.keys(suyo).length ? { declarado: { ...u.e.declarado, ...suyo } } : {};
    const nuevo = JSON.stringify({ ...u.e, ...cambios, ...anterior, ...(cambios.nota ? { nota: cifrar(cambios.nota) } : {}) });
    const estudio = leerEstudio(nuevo);
    // Con el cambio la ficha puede dejar de tener algo por avisar o incompleto: sale del índice si nadie más la tocó.
    const lista = await valkey.lrange(K.estudios(u.pacienteId), 0, -1), queda = lista.map((s) => (s === u.crudo ? nuevo : s));
    const poda = aplanar(INDICES.filter((x) => !queda.some((s) => cumple(s, x.toca))).map((x): Comando => ['srem', x.llave, u.pacienteId]));
    const ok = await valkey.eval(SCRIPT_CAMBIAR_ESTUDIO, 1, K.estudios(u.pacienteId), u.crudo, nuevo, lista.length, ...lista, poda.length, ...poda,
      ...aplanar([['zrem', K.patologia, id], ...comandosPendientes(u.pacienteId, [estudio]), ...ademas(estudio)]));
    if (ok === 1) return { estudio };
  }
  return { error: 'conflicto', etapa: 'cambio' };
}

// Cola del patólogo: papanicolaous en laboratorio, el que más espera primero.
app.get('/patologia', solo('patologia', 'coordinacion'), lee(), sinUnionEnMedio(async (c) => {
  const f = Filtros.safeParse(c.req.query());
  if (!f.success) return c.json({ error: f.error.issues }, 400);
  const filas = chunk2(await valkey.zrange(K.patologia, 0, -1, 'WITHSCORES'));
  const suyos = new Map<string, number[]>(); // de cada paciente, sus lugares en la cola
  const donde = await ubicarEstudios(filas.map(([id]) => id));
  for (const [i, [id]] of filas.entries()) { const pid = donde.get(id)?.pacienteId; if (pid) suyos.set(pid, [...(suyos.get(pid) ?? []), i]); }
  donde.clear();
  const ahora = Date.now();
  const out: object[] = [];
  // De cada expediente queda solo su renglón: juntos no caben si la cola es larga.
  for await (const x of expedientes([...suyos.keys()])) for (const i of suyos.get(x.p.id) ?? []) {
    const [id, score] = filas[i]!, e = x.estudios.find((e) => e.id === id);
    if (!e || !esDePatologia(e)) continue;
    const lugar = lugarEstudio(x, e);
    if (!coincide(f.data, lugar)) continue;
    out[i] = {
      estudio: { id: e.id, tipo: e.tipo, fecha: e.fecha, etapa: e.etapa },
      paciente: vista('patologia', 'paciente', x.p), // también a coordinación: la fila es la del patólogo
      estado: lugar.estado,
      diasEsperando: Math.max(0, Math.floor((ahora - Number(score)) / DIA_MS)),
    };
  }
  leyo(c, (out.filter(Boolean) as { paciente: { id?: string } }[]).map((f) => f.paciente.id));
  return c.json(out.filter(Boolean));
}));

const Interpretacion = z.object({
  pacienteId: z.string().min(1), // de quién era, según lo que estaba viendo
  resultado: z.enum(['normal', 'anormal']),
  clasificacion: z.string().trim().min(1).max(100).optional(),
  nota: z.string().max(500).optional(),
});
app.post('/estudios/:id/interpretacion', solo('patologia'), async (c) => {
  const body = Interpretacion.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.issues }, 400);
  const { pacienteId, resultado, clasificacion, nota } = body.data;
  // Quién interpreta y su cédula salen de la cuenta de patología.
  const patologo = quien(c), cedula = c.get('cuenta').cedula;
  const ahora = new Date().toISOString();
  // Si pide seguimiento, el plazo cuenta desde hoy. La conducta ya se aplicó al sincronizar.
  const regla = decidirSeguimiento({ tipo: 'papanicolaou', resultado, clasificacion });
  const r = await cambiarEstudio(c.req.param('id'), (e) => {
    if (e.tipo !== 'papanicolaou') return null; // para patología no existe
    if (e.pacienteId !== pacienteId) return { conflicto: 'cambio' };
    if (e.etapa === 'interpretado' || e.etapa === 'avisado') return { conflicto: e.etapa };
    return {
      resultado, etapa: 'interpretado', interpretadoPor: patologo, interpretadoEn: ahora,
      clasificacion, ...(nota ? { nota } : {}), ...(cedula ? { cedula } : {}),
    };
  }, (e) => [
    ...(regla ? comandosSeguimiento(e, regla, ahora) : []),
    comandoBitacora({ tipo: 'interpretacion', pacienteId: e.pacienteId, estudioId: e.id, ...firma(c) }),
  ]);
  if ('error' in r) return r.error === 'no-existe'
    ? c.json({ error: 'no existe' }, 404)
    : r.error === 'llave' ? c.json({ error: 'Este estudio ya tiene una nota que la CLAVE_DATOS actual no puede abrir. No se guardó nada.' }, 503)
    : r.etapa === 'cambio' ? c.json({ error: 'cambió mientras lo revisabas', motivo: 'cambio' }, 409)
    : c.json({ error: 'ya estaba interpretado', etapa: r.etapa }, 409);
  // El que ya tenía por lo que mandó el teléfono no se cierra solo: lo decide una persona.
  const seguimiento = (await valkey.zscore(K.seguimiento, r.estudio.id)) != null;
  return c.json({ ok: true, seguimiento, estudio: ver(c, 'estudio', r.estudio) });
});

app.post('/estudios/:id/avisado', solo(...BRIGADA), async (c) => {
  // A quién se le avisó, según la lista que estaba viendo.
  const body = z.object({ pacienteId: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.issues }, 400);
  const autor = quien(c);
  const r = await cambiarEstudio(c.req.param('id'), (e) => {
    if (e.pacienteId !== body.data.pacienteId) return { conflicto: 'cambio' };
    if (e.etapa !== 'interpretado' || e.resultado === 'pendiente') return { conflicto: e.etapa ?? etapaDe(e) };
    return { etapa: 'avisado', avisadoPor: autor, avisadoEn: new Date().toISOString() };
  }, (e) => [comandoBitacora({ tipo: 'avisado', pacienteId: e.pacienteId, estudioId: e.id, ...firma(c) })]);
  if ('error' in r) return r.error === 'no-existe'
    ? c.json({ error: 'no existe' }, 404)
    : r.etapa === 'cambio' ? c.json({ error: 'cambió mientras lo revisabas', motivo: 'cambio' }, 409)
    : c.json({ error: r.etapa === 'avisado' ? 'ya estaba avisado' : 'todavía no hay resultado', etapa: r.etapa }, 409);
  return c.json({ ok: true, estudio: ver(c, 'estudio', r.estudio) });
});

// Dos cálculos que dan lo mismo. El rápido lee las sumas por lugar, que se mantienen al escribir. El completo
// recorre a todas, como siempre: queda para comprobar al otro (`?completo=1`, y test/resumen-rapido.test.ts).
type Conteo = { personas: number; estudios: number; anormales: number; pendientesPatologia: number };
type TResumen = {
  personasUnicas: number; visitas: number; anormales: number; pendientesPatologia: number; seguimientoVencido: number; duplicadosPendientes: number;
  estudios: { total: number; porTipo: Record<string, number>; porResultado: Record<string, number>; porEtapa: Record<string, number> };
  porEstado: ({ estado: string } & Conteo)[]; porComunidad: ({ comunidad: string; estado: string } & Conteo)[];
};
const cuentasEnCero = () => ({
  tipos: { mastografia: 0, ultrasonido: 0, papanicolaou: 0, exploracion: 0 } as Record<string, number>,
  resultados: { normal: 0, anormal: 0, pendiente: 0 } as Record<string, number>,
  etapas: { tomado: 0, 'en-laboratorio': 0, interpretado: 0, avisado: 0 } as Record<string, number>,
});
/** Vencidos y pares de las pacientes que entran en el filtro. */
async function pendientesDeEstas(esDeAqui: (ids: string[]) => Promise<Set<string>>) {
  const venc = await valkey.zrangebyscore(K.seguimiento, '-inf', Date.now());
  const duenas = (await leerJuntas<string | null>(venc, (id) => ['hget', K.segEstudio(id), 'pacienteId'])).map(String);
  const pares = await leerJuntas<string[]>(await valkey.zrange(K.duplicados, 0, -1), (llave) => ['hmget', llave, 'a', 'b']);
  const personas = await esDeAqui([...new Set([...duenas, ...pares.flat()].filter(Boolean))]);
  return { seguimientoVencido: duenas.filter((id) => personas.has(id)).length, duplicadosPendientes: pares.filter((ab) => ab.some((id) => personas.has(id))).length };
}

// --- El rápido ---
/** Lo que una paciente suma en cada lugar: `p` ella, `v` visitas, `e` estudios y, de estos, `t:` tipo, `r:` resultado y `g:` etapa. */
type Aporte = [estado: string, comunidad: string, cuentas: Record<string, number>][];
function aporteDe(x: Expediente): string {
  const lugares = new Map<string, Aporte[number]>();
  const sumar = (l: { estado: string; comunidad: string }, ...cuentas: string[]) => {
    const estado = String(l.estado ?? ''), comunidad = String(l.comunidad ?? ''), k = JSON.stringify([estado, comunidad]);
    if (!lugares.has(k)) lugares.set(k, [estado, comunidad, {}]);
    const c = lugares.get(k)![2];
    for (const cuenta of cuentas) c[cuenta] = (c[cuenta] ?? 0) + 1;
  };
  sumar({ estado: x.estado, comunidad: x.p.comunidad }, 'p');
  for (const v of x.visitas) sumar(lugarVisita(x, v), 'v');
  for (const e of x.estudios) sumar(lugarEstudio(x, e), 'e', `t:${e.tipo}`, `r:${e.resultado ?? 'pendiente'}`, `g:${e.etapa}`);
  // Siempre en el mismo orden: si no cambió, se reconoce sin sumar ni restar.
  return JSON.stringify([...lugares.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, [estado, comunidad, c]]) => [estado, comunidad, Object.fromEntries(Object.entries(c).sort(([a], [b]) => (a < b ? -1 : 1)))]));
}
// Quita lo que la paciente sumaba y pone lo de ahora, solo si nadie le escribió desde que se leyó (su marca
// sigue igual). Si le escribieron, se queda anotada y entra en la siguiente vuelta.
const SCRIPT_RESUMEN_SUMAR = `
local function sumar(aporte, signo)
  for _, l in ipairs(cjson.decode(aporte)) do
    for cuenta, n in pairs(l[3]) do
      local campo = cjson.encode({l[1], l[2], cuenta})
      if redis.call('HINCRBY', KEYS[3], campo, signo * n) == 0 then redis.call('HDEL', KEYS[3], campo) end
    end
  end
end
for _, k in ipairs(KEYS) do
  local t = redis.call('TYPE', k).ok
  if t ~= 'none' and t ~= 'hash' then error('se esperaba hash y la clave es ' .. t) end
end
local hechas = 0
for i = 1, #ARGV, 3 do
  local id, marca, nuevo = ARGV[i], ARGV[i + 1], ARGV[i + 2]
  if redis.call('HGET', KEYS[1], id) == marca then
    local viejo = redis.call('HGET', KEYS[2], id) or ''
    if viejo ~= nuevo then
      if viejo ~= '' then sumar(viejo, -1) end
      if nuevo ~= '' then
        sumar(nuevo, 1)
        redis.call('HSET', KEYS[2], id, nuevo)
      else
        redis.call('HDEL', KEYS[2], id)
      end
    end
    redis.call('HDEL', KEYS[1], id)
    hechas = hechas + 1
  end
end
return hechas`;
/** Vuelve a sumar a las anotadas. Dice si quedaron al día: con escrituras llegando sin parar, tres vueltas pueden no alcanzar. */
async function resumenAlDia() {
  for (let vuelta = 0; ; vuelta++) {
    const sucias = Object.entries(await valkey.hgetall(K.resumenSucias));
    if (!sucias.length) return true;
    if (vuelta === 3) return false;
    for (const lote of enLotes(sucias)) {
      const aportes = new Map((await cargarLote(lote.map(([id]) => id), 'salta')).map((x) => [x.llave, aporteDe(x)]));
      await valkey.eval(SCRIPT_RESUMEN_SUMAR, 3, K.resumenSucias, K.resumenAporte, K.resumenLugares, ...lote.flatMap(([id, marca]) => [id, marca, aportes.get(id) ?? '']));
    }
  }
}
// Tira las sumas y anota a todas, de un golpe: lo que se estuviera sumando con una marca de antes ya no entra.
const SCRIPT_RESUMEN_REHACER = `
for _, k in ipairs({KEYS[1], KEYS[2], KEYS[3]}) do
  local t = redis.call('TYPE', k).ok
  if t ~= 'none' and t ~= 'hash' then error('se esperaba hash y la clave es ' .. t) end
end
redis.call('DEL', KEYS[2], KEYS[3])
local ids = redis.call('SMEMBERS', KEYS[5])
for _, id in ipairs(ids) do redis.call('HSET', KEYS[1], id, redis.call('INCR', KEYS[4])) end
return #ids`;
/**
 * Rehace las sumas del resumen desde los expedientes. Se puede repetir y correr con la API atendiendo. Corre en cada
 * arranque: así da igual que la base venga de antes de las sumas, de una carga directa o de una versión anterior de la
 * API, que escribe sin anotar.
 */
export async function reconstruirResumen() {
  sumasResumen.listas = false;
  const n = await valkey.eval(SCRIPT_RESUMEN_REHACER, 5, K.resumenSucias, K.resumenAporte, K.resumenLugares, K.resumenReloj, K.todas);
  await resumenAlDia();
  sumasResumen.listas = true;
  return n as number;
}
/** Sin respuesta si las sumas no quedaron al día: se contesta con el cálculo completo, nunca con cuentas atrasadas. */
async function resumenRapido(f: TFiltros): Promise<TResumen | null> {
  if (!sumasResumen.listas || !await resumenAlDia()) return null;
  const { tipos, resultados, etapas } = cuentasEnCero();
  let personasUnicas = 0, visitas = 0, total = 0;
  // De cada grupo, sus cuentas y cuánto pesa cada forma de escribirlo: se enseña la más usada.
  type Grupo<T> = { cuenta: Conteo; nombres: Map<string, { fila: T; peso: number }> };
  const porEstado = new Map<string, Grupo<{ estado: string }>>(), porComunidad = new Map<string, Grupo<{ comunidad: string; estado: string }>>();
  const grupo = <T>(m: Map<string, Grupo<T>>, k: string, fila: T, nombre: string) => {
    if (!m.has(k)) m.set(k, { cuenta: { personas: 0, estudios: 0, anormales: 0, pendientesPatologia: 0 }, nombres: new Map() });
    const g = m.get(k)!;
    if (!g.nombres.has(nombre)) g.nombres.set(nombre, { fila, peso: 0 });
    return { cuenta: g.cuenta, nombre: g.nombres.get(nombre)! };
  };
  for (const [campo, valor] of Object.entries(await valkey.hgetall(K.resumenLugares))) {
    const [estado, comunidad, cuenta] = JSON.parse(campo) as [string, string, string], n = Number(valor);
    if (!coincide(f, { estado, comunidad })) continue;
    const ke = clave(estado);
    const grupos = [grupo(porEstado, ke, { estado }, estado), grupo(porComunidad, `${claveComunidad(comunidad)}|${ke}`, { comunidad, estado }, JSON.stringify([comunidad, estado]))];
    const [letra, cual] = [cuenta.slice(0, 1), cuenta.slice(2)];
    if (cuenta === 'p') { personasUnicas += n; for (const g of grupos) { g.cuenta.personas += n; g.nombre.peso += n; } }
    else if (cuenta === 'v') visitas += n;
    else if (cuenta === 'e') { total += n; for (const g of grupos) { g.cuenta.estudios += n; g.nombre.peso += n; } }
    else if (letra === 't') tipos[cual] = (tipos[cual] ?? 0) + n;
    else if (letra === 'r') { resultados[cual] = (resultados[cual] ?? 0) + n; if (cual === 'anormal') for (const g of grupos) g.cuenta.anormales += n; }
    else if (letra === 'g') { etapas[cual] = (etapas[cual] ?? 0) + n; if (cual === 'en-laboratorio') for (const g of grupos) g.cuenta.pendientesPatologia += n; }
  }
  const filas = <T>(m: Map<string, Grupo<T>>) => [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, g]) => {
    const [mas] = [...g.nombres.entries()].sort(([a, x], [b, y]) => y.peso - x.peso || (a < b ? -1 : 1));
    return { ...mas![1].fila, ...g.cuenta };
  });
  const pendientes = f.estado || f.comunidad
    ? await pendientesDeEstas(async (ids) => {
      const aqui = new Set<string>();
      for (const lote of enLotes(ids)) for (const [i, a] of (await valkey.hmget(K.resumenAporte, ...lote)).entries()) {
        const suyo = a ? (JSON.parse(a) as Aporte).find(([, , c]) => c.p) : undefined;
        if (suyo && coincide(f, { estado: suyo[0], comunidad: suyo[1] })) aqui.add(lote[i]!);
      }
      return aqui;
    })
    : { seguimientoVencido: await valkey.zcount(K.seguimiento, '-inf', Date.now()), duplicadosPendientes: await valkey.zcard(K.duplicados) };
  return {
    personasUnicas, visitas, estudios: { total, porTipo: tipos, porResultado: resultados, porEtapa: etapas },
    anormales: resultados.anormal!, pendientesPatologia: etapas['en-laboratorio']!, ...pendientes,
    porEstado: filas(porEstado), porComunidad: filas(porComunidad),
  };
}

// --- El completo ---
async function resumenCompleto(f: TFiltros): Promise<TResumen> {
  const hayFiltro = !!(f.estado || f.comunidad);
  const cero = () => ({ personas: 0, estudios: 0, anormales: 0, pendientesPatologia: 0 });
  const porEstado = new Map<string, { estado: string } & ReturnType<typeof cero>>();
  const porComunidad = new Map<string, { comunidad: string; estado: string } & ReturnType<typeof cero>>();
  const fila = (estado: string, comunidad: string) => {
    const ke = clave(estado), kc = `${claveComunidad(comunidad)}|${ke}`;
    if (!porEstado.has(ke)) porEstado.set(ke, { estado, ...cero() });
    if (!porComunidad.has(kc)) porComunidad.set(kc, { comunidad, estado, ...cero() });
    return [porEstado.get(ke)!, porComunidad.get(kc)!];
  };
  const { tipos, resultados, etapas } = cuentasEnCero();
  let personasUnicas = 0, visitas = 0, total = 0, anormales = 0;
  const personas = new Set<string>();

  for await (const x of expedientes(await valkey.smembers(K.todas), 'salta')) {
    const lugarP = { estado: x.estado, comunidad: x.p.comunidad };
    if (coincide(f, lugarP)) {
      personasUnicas++; personas.add(x.p.id);
      for (const g of fila(lugarP.estado, lugarP.comunidad)) g.personas++;
    }
    for (const v of x.visitas) if (coincide(f, lugarVisita(x, v))) visitas++;
    for (const e of x.estudios) {
      const l = lugarEstudio(x, e);
      if (!coincide(f, l)) continue;
      total++;
      tipos[e.tipo]!++;
      resultados[e.resultado ?? 'pendiente']!++;
      etapas[e.etapa!]!++;
      const anormal = e.resultado === 'anormal';
      if (anormal) anormales++;
      for (const g of fila(l.estado, l.comunidad)) {
        g.estudios++;
        if (anormal) g.anormales++;
        if (e.etapa === 'en-laboratorio') g.pendientesPatologia++;
      }
    }
  }

  // Seguimiento vencido y duplicados: sin filtro, el conteo directo; con filtro,
  // solo los de las pacientes que entran.
  const pendientes = hayFiltro
    ? await pendientesDeEstas(async () => personas)
    : { seguimientoVencido: await valkey.zcount(K.seguimiento, '-inf', Date.now()), duplicadosPendientes: await valkey.zcard(K.duplicados) };
  return {
    personasUnicas, visitas, estudios: { total, porTipo: tipos, porResultado: resultados, porEtapa: etapas },
    anormales, pendientesPatologia: etapas['en-laboratorio']!, ...pendientes,
    porEstado: [...porEstado.values()], porComunidad: [...porComunidad.values()],
  };
}

// Lo que la brigada ve al regresar: personas, estudios y pendientes por estado y comunidad.
app.get('/resumen', solo(...COORD), sinUnionEnMedio(async (c) => {
  const q = Filtros.safeParse(c.req.query());
  if (!q.success) return c.json({ error: q.error.issues }, 400);
  const f = q.data, r = (c.req.query('completo') === '1' ? null : await resumenRapido(f)) ?? await resumenCompleto(f);
  const orden = <T extends { personas: number; estudios: number }>(xs: T[]) => xs.filter((g) => g.personas || g.estudios).sort((a, b) => b.personas - a.personas || b.estudios - a.estudios);
  return c.json({
    corte: new Date().toISOString(),
    filtros: { ...(f.estado ? { estado: f.estado } : {}), ...(f.comunidad ? { comunidad: f.comunidad } : {}) },
    personasUnicas: r.personasUnicas,
    visitas: r.visitas,
    estudios: r.estudios,
    anormales: r.anormales,
    pendientesPatologia: r.pendientesPatologia,
    seguimientoVencido: r.seguimientoVencido,
    duplicadosPendientes: r.duplicadosPendientes,
    porEstado: orden(r.porEstado),
    porComunidad: orden(r.porComunidad),
  });
}));

// Las fichas unidas antes de que unir las sacara de los índices siguen en `pacientes`: no cuentan.
async function contarPacientes() {
  let n = 0;
  for (const lote of enLotes(await valkey.smembers(K.todas))) n += (await leerJuntas<number>(lote, (id) => ['hexists', K.paciente(id), 'fusionadaEn'])).filter((unida) => unida === 0).length;
  return n;
}
app.get('/estadisticas', solo(...COORD), async (c) => c.json({
  pacientes: await contarPacientes(),
  duplicadosPendientes: await valkey.zcard(K.duplicados),
  eventos: await valkey.xlen(K.eventos),
  seguimientoPendiente: await valkey.zcard(K.seguimiento),
  seguimientoVencido: await valkey.zcount(K.seguimiento, '-inf', Date.now()),
  conflictosPendientes: await valkey.zcard(K.conflictos),
}));

// --- Jornadas programadas: coordinación dice a qué comunidad va la brigada y cuándo;
// los teléfonos bajan antes de salir a las pacientes de esa comunidad.
const DIA_RE = /^\d{4}-\d{2}-\d{2}$/;
const diaValido = (s: string) => DIA_RE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
// Medianoche de la CDMX (UTC−6 todo el año desde 2022) del día AAAA-MM-DD, en epoch ms.
const epochDia = (dia: string) => Date.parse(`${dia}T00:00:00-06:00`);
const Dia = z.string().refine(diaValido, 'fecha AAAA-MM-DD inválida');

const NuevaJornada = z.object({
  comunidad: z.string().trim().min(1).max(80),
  estado: z.string().trim().min(1).max(60),
  municipio: z.string().trim().min(1).max(120).optional(),
  fecha: Dia,
  equipo: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  nota: z.string().trim().max(300).optional(),
});

type TJornada = { id: string; comunidad: string; estado: string; municipio: string | null; fecha: string; equipo: string[]; nota: string | null; autor: string | null; creada: string | null };
function aJornada(h: Record<string, string>): TJornada {
  let equipo: string[] = [];
  try { equipo = JSON.parse(h.equipo ?? '[]'); } catch { /* vacío */ }
  return { id: h.id, comunidad: h.comunidad, estado: h.estado, municipio: h.municipio || null, fecha: h.fecha, equipo, nota: h.nota || null, autor: h.autor || null, creada: h.creada || null };
}

app.post('/jornadas', solo(...COORD), async (c) => {
  const body = NuevaJornada.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.issues }, 400);
  const { comunidad, estado, municipio, fecha, equipo = [], nota } = body.data;
  // La misma comunidad (con su estado y municipio) el mismo día ya está programada: se contesta con esa en vez de
  // dejar dos. Una comunidad del mismo nombre en otro estado o municipio es otra jornada.
  const delDia = await valkey.zrangebyscore(K.jornadas, epochDia(fecha), epochDia(fecha));
  const yaEstan = delDia.length ? await leerHashes(delDia.map(K.jornadaProgramada)) : [];
  const repetida = yaEstan.find((h) => h.id && claveComunidad(h.comunidad ?? '') === claveComunidad(comunidad)
    && claveComunidad(h.estado ?? '') === claveComunidad(estado) && claveComunidad(h.municipio ?? '') === claveComunidad(municipio ?? ''));
  if (repetida) return c.json({ ...aJornada(repetida), repetida: true }, 200);
  const autor = quien(c);
  const j: TJornada = { id: randomUUID(), comunidad, estado, municipio: municipio ?? null, fecha, equipo, nota: nota || null, autor, creada: new Date().toISOString() };
  const campos: Record<string, string> = { id: j.id, comunidad, estado, fecha, equipo: JSON.stringify(equipo), autor, creada: j.creada! };
  if (municipio) campos.municipio = municipio;
  if (nota) campos.nota = nota;
  sinErrores(await valkey.multi().hset(K.jornadaProgramada(j.id), campos).zadd(K.jornadas, epochDia(fecha), j.id).exec());
  // Bitácora: quién programó y a dónde. Ni pacientes ni datos clínicos.
  await bitacora({ tipo: 'jornada-programada', ...firma(c), jornadaId: j.id, comunidad });
  return c.json(j, 201);
});

const ListaJornadas = z.object({ desde: Dia.optional(), dias: z.coerce.number().int().min(1).max(366).default(30) });
app.get('/jornadas', solo(...TODOS), sinUnionEnMedio(async (c) => {
  const q = ListaJornadas.safeParse(c.req.query());
  if (!q.success) return c.json({ error: q.error.issues }, 400);
  const inicio = epochDia(q.data.desde ?? hoy());
  const ids = await valkey.zrangebyscore(K.jornadas, inicio, `(${inicio + q.data.dias * DIA_MS}`);
  if (!ids.length) return c.json([]);
  const p = valkey.pipeline();
  for (const id of ids) p.hgetall(K.jornadaProgramada(id));
  const jornadas = (sinErrores(await p.exec()) as Record<string, string>[]).filter((h) => h.id).map(aJornada);
  // Por comunidad (sin acentos ni mayúsculas): pacientes no fusionadas y estudios
  // pendientes, que no son los mismos para todos los roles (ver estaPendiente). Una sola lectura para todas las jornadas.
  const quiero = new Set(jornadas.map((j) => claveComunidad(j.comunidad)));
  const enSeguimiento = new Set(await valkey.zrange(K.seguimiento, 0, -1));
  const previas = new Map<string, number>(), pendientes = new Map<string, number>();
  // El índice por comunidad solo dice a quién mirar: manda la comunidad de la ficha. Y hasta que se pongan al día las llaves viejas, se mira a todas.
  const alDia = await valkey.exists('migracion:comunidades-v1');
  const candidatas = alDia ? new Set((await leerJuntas<string[]>([...quiero], (x) => ['smembers', K.comunidad(x)])).flat()) : await valkey.smembers(K.todas);
  for (const lote of enLotes([...candidatas], 500)) {
    const fichas = await leerJuntas<(string | null)[]>(lote, (id) => ['hmget', K.paciente(id), 'id', 'fusionadaEn', 'comunidad']);
    const suyas = lote.flatMap((id, i) => { const [hay, unida, c] = fichas[i]!, comunidad = claveComunidad(c ?? ''); return hay && !unida && quiero.has(comunidad) ? [{ id, comunidad }] : []; });
    const estudios = await leerJuntas<string[]>(suyas.map((x) => x.id), (id) => ['lrange', K.estudios(id), 0, -1]);
    for (const [i, { comunidad }] of suyas.entries()) {
      const n = estudios[i]!.filter((s) => { const e = conEtapa(JSON.parse(s) as TEstudioGuardado); return estaPendiente(c.get('cuenta').rol, e, enSeguimiento.has(e.id)); }).length;
      previas.set(comunidad, (previas.get(comunidad) ?? 0) + 1);
      pendientes.set(comunidad, (pendientes.get(comunidad) ?? 0) + n);
    }
  }
  return c.json(jornadas.map((j) => ({ ...j, pacientesPrevias: previas.get(claveComunidad(j.comunidad)) ?? 0, estudiosPendientes: pendientes.get(claveComunidad(j.comunidad)) ?? 0 })));
}));

app.delete('/jornadas/:id', solo(...COORD), async (c) => {
  const id = c.req.param('id');
  const comunidad = await valkey.hget(K.jornadaProgramada(id), 'comunidad');
  const [quitado] = sinErrores(await valkey.multi().zrem(K.jornadas, id).del(K.jornadaProgramada(id)).exec());
  if (!quitado && !comunidad) return c.json({ error: 'no existe' }, 404);
  await bitacora({ tipo: 'jornada-cancelada', ...firma(c), jornadaId: id, comunidad: comunidad ?? undefined });
  return c.json({ ok: true });
});

// --- Asistente de coordinación ------------------------------------------------
// Las cifras y la redacción fija salen de asistente.ts. Con ASISTENTE_MODELO=1, el modelo
// de Apple, en la Mac, las redacta; si falla o cambia algo, responde la redacción fija.
export const ASISTENTE_BIN = process.env.ASISTENTE_BIN
  ? resolve(process.env.ASISTENTE_BIN)
  : resolve(dirname(fileURLToPath(import.meta.url)), '../../asistente/.build/release/asistente');

export async function fuenteAsistente(): Promise<Fuente> {
  // Lo que se repite miles de veces (comunidad, fecha, quién) se guarda una sola.
  const vistos = new Map<string, string>();
  const una = <T extends string | null | undefined>(x: T): T => { if (!x) return x; const ya = vistos.get(x); if (ya === undefined) vistos.set(x, x); return (ya ?? x) as T; };
  const pacientes: Fuente['pacientes'] = [], dueña = new Map<string, string>();
  for await (const x of expedientes(await valkey.smembers(K.todas))) {
    pacientes.push({
      id: x.p.id, folio: x.p.folio, nombre: una(x.p.nombre), apellidoPaterno: una(x.p.apellidoPaterno), apellidoMaterno: una(x.p.apellidoMaterno),
      comunidad: una(x.p.comunidad), estado: una(x.estado), edad: edadMostrada(x.p),
      visitas: x.visitas.map((v) => ({ fecha: una(v.fecha), comunidad: una(v.comunidad), estado: una(v.estado), jornada: una(v.jornada) })),
      estudios: x.estudios.map((e) => ({ id: e.id, tipo: una(e.tipo), fecha: una(e.fecha), resultado: una(e.resultado), clasificacion: una(e.clasificacion), etapa: una(e.etapa) })),
    });
    for (const e of x.estudios) dueña.set(e.id, x.p.id);
  }
  const porId = new Map(pacientes.map((p) => [p.id, p]));

  const seg = chunk2(await valkey.zrange(K.seguimiento, 0, -1, 'WITHSCORES'));
  const ps = valkey.pipeline();
  for (const [id] of seg) ps.hgetall(K.segEstudio(id));
  const infos = sinErrores(await ps.exec()) as Record<string, string>[];
  const seguimiento = seg.map(([estudioId, score], i) => {
    const h = infos[i] ?? {};
    return { estudioId, pacienteId: dueña.get(estudioId) ?? h.pacienteId ?? '', tipo: h.tipo, fecha: h.fecha, motivo: h.motivo, limite: Number(score) };
  }).filter((s) => porId.has(s.pacienteId));

  const pat = chunk2(await valkey.zrange(K.patologia, 0, -1, 'WITHSCORES'));
  const patologia = pat.map(([estudioId, score]) => ({ estudioId, pacienteId: dueña.get(estudioId) ?? '', desde: Number(score) }))
    .filter((x) => porId.get(x.pacienteId)?.estudios.some((e) => e.id === x.estudioId && e.etapa === 'en-laboratorio'));

  // Lo de hoy va completo: con un tope, muchas consultas al asistente sacarían el trabajo del día.
  const inicio = epochDia(hoy());
  // Por páginas, y de cada renglón solo lo que se usa: un día de carga son cientos de miles.
  const bitacora: BitacoraA[] = [];
  const anotar = (filas: [string, string[]][]) => {
    for (const [sid, plano] of filas) {
      const f: Record<string, string> = Object.fromEntries(chunk2(plano));
      if (f.tipo === 'cuenta-bloqueada' || f.tipo === 'consulta-asistente') continue; // el asistente habla del trabajo de las brigadas
      const p = porId.get(f.pacienteId ?? f.a ?? '');
      bitacora.push({
        cuando: new Date(Number(sid.split('-')[0])).toISOString(), tipo: una(f.tipo!), autor: una(f.autor ?? f.dispositivo ?? null),
        pacienteId: p?.id ?? una(f.pacienteId ?? f.a ?? null), estudioId: f.estudioId ?? f.estudio ?? null, comunidad: una(f.comunidad ?? null), folio: p?.folio ?? null,
      });
    }
  };
  for (let hasta = '+'; ;) {
    const filas = (await valkey.xrevrange(K.eventos, hasta, inicio, 'COUNT', 1000)) as [string, string[]][];
    anotar(filas);
    if (filas.length < 1000) break;
    hasta = `(${filas[filas.length - 1]![0]}`;
  }
  anotar((await valkey.xrevrange(K.eventos, `(${inicio}`, '-', 'COUNT', 500)) as [string, string[]][]);

  const ids = await valkey.zrangebyscore(K.jornadas, inicio, `(${inicio + 30 * DIA_MS}`);
  const pj = valkey.pipeline();
  for (const id of ids) pj.hgetall(K.jornadaProgramada(id));
  const jornadas = (sinErrores(await pj.exec()) as Record<string, string>[]).filter((h) => h.id).map(aJornada)
    .map((j) => ({ fecha: j.fecha, comunidad: j.comunidad, estado: j.estado, equipo: j.equipo }));

  return { ahora: Date.now(), pacientes, seguimiento, patologia, bitacora, jornadas };
}

const PreguntaAsistente = z.object({
  pregunta: z.string().trim().min(1).max(500),
  comunidad: z.string().trim().max(80).optional(),
});
app.post('/asistente', solo(...COORD), lee(), async (c) => {
  const body = PreguntaAsistente.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.issues }, 400);
  const { pregunta, comunidad } = body.data;
  const fuente = await leerSinUnion(fuenteAsistente);
  if (!fuente) return UNIENDO();
  const a = armar(pregunta, fuente, comunidad || undefined);
  const r = await usarModelo(ASISTENTE_BIN, { pregunta, contexto: a.contexto, organizacion: ORGANIZACION.nombreLegal ?? ORGANIZACION.nombre });
  let respuesta = a.sinModelo, motor: 'apple' | 'sin-modelo' = 'sin-modelo', motivo: string | undefined;
  if (r?.ok) {
    const rev = revisar(r.respuesta, a.sinModelo);
    if (rev.ok) { respuesta = r.respuesta; motor = 'apple'; }
    else { motivo = `la redacción del modelo no coincide con los datos (${rev.motivo})`; console.warn('[asistente] descartada:', rev.motivo); }
  } else if (r) {
    motivo = r.codigo === 3 || r.error === 'sin binario' ? 'sin Apple Intelligence en este servidor'
      : r.codigo === 4 ? 'el modelo no quiso responder' : r.error === 'tiempo agotado' ? 'el modelo tardó más de 45 s' : `el modelo falló (${r.error})`;
  }
  // Bitácora: quién consultó. Nunca la pregunta ni la respuesta.
  if (process.env.ASISTENTE_BITACORA !== '0') await bitacora({ tipo: 'consulta-asistente', ...firma(c) });
  // De quién habla lo que se le entregó: las fichas cuyos folios entraron a la respuesta. Ni la pregunta ni la respuesta.
  const deFolio = new Map(fuente.pacientes.map((p) => [p.folio, p.id]));
  leyo(c, Object.keys(a.datos.folios).map((folio) => deFolio.get(folio)));
  return c.json({ respuesta, motor, ...(motivo ? { motivo } : {}), ms: r?.ms ?? 0, datosUsados: a.datos });
});

export async function cerrar() {
  await suscriptor?.quit();
  suscriptor = null;
  await valkey.quit();
}

// --- Panel web estático (carpeta panel/ en la raíz del repo) -----------------
// /panel redirige a /panel/ para que las rutas relativas del panel funcionen.
const PANEL_DIR = process.env.PANEL_DIR ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../panel');
const raiz = new Hono();
raiz.use('*', secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], objectSrc: ["'none'"], baseUri: ["'none'"], formAction: ["'self'"], frameAncestors: ["'none'"],
    styleSrc: ["'self'", "'unsafe-inline'"], // el panel pone medidas con style="…"; los scripts, solo de archivo
  },
  xFrameOptions: 'DENY',
  // La pone el proxy, que es quien tiene https. HSTS=1 es para un proxy que no agrega cabeceras (un túnel).
  strictTransportSecurity: process.env.HSTS === '1' ? 'max-age=31536000' : false,
}));
// Son expedientes: ni el navegador ni un proxy guardan copia. El ETag lo recuerda cada cliente.
raiz.use('/api/*', async (c, next) => { await next(); c.header('Cache-Control', 'no-store'); });
raiz.route('/', app);
raiz.get('/panel', (c) => c.redirect('/panel/'));
raiz.use('/panel/*', serveStatic({ root: PANEL_DIR, rewriteRequestPath: (p) => p.replace(/^\/panel/, '') }));

if (process.env.NODE_ENV !== 'test') {
  let procesos = 1;
  try { procesos = procesosDe(process.env); } catch (e) { console.error(`[config] ${(e as Error).message}`); process.exit(1); }
  // Con PROCESOS mayor que 1 el principal prepara la base y los trabajadores atienden. Lo que se hace una
  // sola vez (avisos, llave, migraciones, calentar el modelo) queda en el principal; con uno solo, él hace todo.
  const trabajador = esTrabajador(procesos), atiende = trabajador || procesos === 1;
  esperarLlave();
  if (trabajador) alConfirmarPrincipal(llave.confirmar);
  else {
    if (!process.env.ORGANIZACION) console.warn(`[organizacion] falta ORGANIZACION: se atiende como ${ORGANIZACION.nombre}, que es de ejemplo`);
    for (const p of pendientesDe(ORGANIZACION)) console.warn(`[organizacion] NO USAR CON PACIENTES REALES: ${p}`);
    cifradoActivo(); // carga la llave al arrancar: avisa en el log si falta CLAVE_DATOS
    // Si Valkey no contestó antes de confirmar la llave, se vuelve a intentar: hasta entonces todo responde 503.
    const arrancar = () => { preparar().then((m) => { console.log(`[busqueda] motor: ${m}`); void contarSinComunidades().then((n) => { const aviso = avisoSinComunidades(n); if (aviso) console.warn(aviso); }).catch((e) => console.error('[alcance] no se pudieron contar las cuentas sin comunidades:', (e as Error).message)); }).catch((e) => { console.error('[preparar]', e); if (e instanceof LlaveDistinta) process.exit(1); if (!llave.confirmada) setTimeout(arrancar, 5000); }); };
    arrancar();
    // Si el modelo está activado, lo precalienta en segundo plano: la primera respuesta en frío tarda ~20–30 s.
    usarModelo(ASISTENTE_BIN, { calentar: true }, 60_000).then((r) => console.log(
      !r ? '[asistente] responde con cifras directas (ASISTENTE_MODELO=1 activa el modelo de Apple)'
        : r.ok ? `[asistente] modelo de Apple listo (${r.ms} ms)`
          : `[asistente] sin modelo: ${r.error}${r.error === 'sin binario' ? ` en ${ASISTENTE_BIN}` : ''}`));
  }
  if (!atiende) repartir(procesos, llave.espera, cerrar);
  else {
    const servidor = serve({ fetch: raiz.fetch, port: Number(process.env.PORT ?? 8787), hostname: process.env.ESCUCHA ?? '::' }, (i) => console.log(`API en http://localhost:${i.port}/api · panel en /panel`));
    // `docker stop` manda SIGTERM: se terminan las peticiones en curso y se cierra Valkey.
    // El tablero en vivo deja conexiones abiertas para siempre, así que hay un tope.
    const apagar = () => {
      servidor.close(() => { cerrar().finally(() => process.exit(0)); });
      setTimeout(() => { if ('closeAllConnections' in servidor) servidor.closeAllConnections(); }, 3000).unref();
    };
    process.once('SIGTERM', apagar);
    process.once('SIGINT', apagar);
  }
}
/** Solo las rutas de /api, con sus handlers tal cual: las pruebas las recorren. */
export { app as api };
export default raiz;
