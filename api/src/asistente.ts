// Asistente de coordinación. Regla de oro: las cifras las calcula la API; el modelo
// de Apple (en la Mac, binario `asistente/`) es opcional y solo redacta. Aquí todo es puro y se
// prueba sin Valkey: index.ts junta los datos y llama a armar().
import { clave, claveComunidad } from './texto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

// --- Datos de entrada (los junta index.ts) ----------------------------------
export type EstudioA = { id: string; tipo: string; fecha: string; resultado?: string; clasificacion?: string; etapa?: string };
export type VisitaA = { fecha: string; comunidad?: string; estado?: string; jornada?: string };
export type PacienteA = {
  id: string; folio: string; nombre: string; apellidoPaterno: string; apellidoMaterno?: string;
  comunidad: string; estado: string; edad?: number; visitas: VisitaA[]; estudios: EstudioA[];
};
export type SeguimientoCrudo = { estudioId: string; pacienteId: string; tipo: string; fecha: string; motivo?: string; limite: number };
export type PatologiaCruda = { estudioId: string; pacienteId: string; desde: number };
export type BitacoraA = { cuando: string; tipo: string; autor?: string | null; pacienteId?: string | null; estudioId?: string | null; folio?: string | null; comunidad?: string | null };
export type JornadaA = { fecha: string; comunidad: string; estado: string; equipo?: string[] };

export type Fuente = {
  ahora: number;
  pacientes: PacienteA[];      // sin fusionadas
  seguimiento: SeguimientoCrudo[];
  patologia: PatologiaCruda[];
  bitacora: BitacoraA[];       // más nueva primero
  jornadas: JornadaA[];        // desde hoy, por fecha
};

// --- Utilidades ---------------------------------------------------------------
const DIA_MS = 24 * 60 * 60 * 1000;
const TZ = 'America/Mexico_City';
export const LIMITE_CONTEXTO = 6000;
const aFecha = (iso: string) => new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00-06:00` : iso);
export const diaDe = (iso: string | number) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(typeof iso === 'number' ? new Date(iso) : aFecha(iso));
const fechaTxt = (iso: string) => new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ }).format(aFecha(iso)).replace(/\./g, '').replace(/ de /g, ' ');
const horaTxt = (iso: string) => new Intl.DateTimeFormat('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ }).format(new Date(iso));
const TIPO: Record<string, string> = { mastografia: 'mastografía', ultrasonido: 'ultrasonido', papanicolaou: 'papanicolaou', exploracion: 'exploración' };
const tipoTxt = (t: string) => TIPO[t] ?? t;
const nombreDe = (p: Pick<PacienteA, 'nombre' | 'apellidoPaterno' | 'apellidoMaterno'>) => [p.nombre, p.apellidoPaterno, p.apellidoMaterno].filter(Boolean).join(' ');
const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;
// «A», «A y B», «A, B y C»
export const enumerar = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);
// «vencida» habla de la paciente; «vencido», del estudio.
const plazoTxt = (dias: number, o = 'a') => (dias < 0 ? `vencid${o} hace ${plural(-dias, 'día', 'días')}` : dias === 0 ? 'vence hoy' : `quedan ${plural(dias, 'día', 'días')}`);

// --- Filas ya calculadas (lo que ve el modelo y la tabla «Datos usados») -----
export type FilaSeguimiento = { folio: string; pacienteId: string; nombre: string; comunidad: string; estado: string; tipo: string; clasificacion: string | null; motivo: string; diasRestantes: number; vencido: boolean };
export type FilaPatologia = { folio: string; pacienteId: string; nombre: string; comunidad: string; estado: string; diasEsperando: number };
export type FilaBitacora = { cuando: string; tipo: string; autor: string; folio: string | null };
export type FilaJornada = { fecha: string; comunidad: string; estado: string; pacientesPrevias: number; estudiosPendientes: number };
export type Resumen = { personas: number; visitas: number; estudios: number; anormales: number; pendientesPatologia: number; enSeguimiento: number; seguimientoVencido: number };
export type LineaDeTiempo = {
  folio: string; nombre: string; comunidad: string; estado: string; edad: number | null;
  visitas: { fecha: string; comunidad: string; jornada: string | null }[];
  estudios: { tipo: string; fecha: string; resultado: string; clasificacion: string | null; etapa: string | null }[];
  seguimiento: { tipo: string; motivo: string; plazo: string }[];
  bitacora: FilaBitacora[];
};
export type Intencion = 'paciente' | 'seguimiento' | 'patologia' | 'hoy' | 'jornadas' | 'general';
export type Filtros = { comunidad?: string; estado?: string; tipo?: string; clasificacion?: string; soloVencidos?: boolean };

export type DatosUsados = {
  intencion: Intencion;
  filtros: Filtros;
  calculada: string | null;
  resumen: Resumen;
  seguimiento: FilaSeguimiento[];
  patologia: FilaPatologia[];
  jornadas: FilaJornada[];
  bitacora: FilaBitacora[];
  pacientes: LineaDeTiempo[];
  // A qué vista del panel lleva cada folio que aparece aquí.
  folios: Record<string, 'seguimiento' | 'patologia' | null>;
  caracteres: number;
};

// --- Leer la pregunta (sin modelo: reglas) -------------------------------------
const PALABRAS_COMUNES = new Set(('cuantas cuantos cuales quien quienes que paso pasa paciente pacientes mujeres senora senoras tiene tienen ' +
  'estan esta estudios estudio sobre todas todos para desde hasta hace dias resume resumen jornada jornadas papanicolaou papanicolaous ' +
  'mastografia ultrasonido exploracion seguimiento atender atendida atendidas vencida vencidas tiempo llevan lleva esperando patologo ' +
  'laboratorio anormal anormales birads bethesda comunidad estado proxima proximas programadas hola dime decir sabes hubo cual donde ' +
  'cuando como mucho mucha muchos muchas mas menos alguna alguno ninguna ninguno entre avisar avisada avisadas pendiente pendientes ' +
  'brigada brigadas registro registros ultima ultimo historia historial recorrido').split(' '));
// Lo que puede ir tras «de», «en» o «con» sin ser un lugar, una persona ni una fecha que falte atender.
const NO_ES_LUGAR = new Set(('hoy total todo mama resultado resultados clasificacion alta visita visitas expediente rads asc hsil lsil agc carcinoma patologia citologia que una uno sin ' +
  'sigue siguen falta faltan necesita necesitan hay han hicieron hizo fueron registraron registradas ayuda favor').split(' '));

// Fechas y edades: el asistente no filtra por ellas.
const NO_FILTRA = /\b(ayer|antier|semana|mes|ano|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|mayores|menores)\b/g;

/** Lo que la pregunta pide y no se pudo usar: «san martin peraz» tras «de», «en» o «con», o una fecha. */
function sinReconocer(q: string, conocidas: Set<string>): string[] {
  const xs = q.match(/[a-z0-9]+|[^\sa-z0-9]/g) ?? [];
  const extrana = (x?: string) => !!x && /^[a-z]{3,}$/.test(x) && !conocidas.has(x) && !PALABRAS_COMUNES.has(x) && !NO_ES_LUGAR.has(x);
  const salida: string[] = [];
  for (let i = 0; i < xs.length; i++) {
    if (!/^(de|del|en|con)$/.test(xs[i])) continue;
    let j = i + 1;
    while (/^(la|el|los|las)$/.test(xs[j] ?? '')) j++;
    const seguidas: string[] = [];
    while (extrana(xs[j])) seguidas.push(xs[j++]);
    if (seguidas.length) salida.push(seguidas.join(' '));
  }
  const sueltas = (q.match(NO_FILTRA) ?? []).filter((x) => !salida.some((s) => s.split(' ').includes(x)));
  return [...new Set([...salida, ...sueltas])];
}

export function interpretar(pregunta: string, f: Fuente, comunidadElegida?: string) {
  const q = clave(pregunta);
  const filtros: Filtros = {};
  // Comunidad: la elegida en el panel, o la que se nombre (la más larga gana).
  const comunidades = new Map<string, string>();
  for (const p of f.pacientes) if (!comunidades.has(claveComunidad(p.comunidad)) || /^\p{Lu}/u.test(p.comunidad)) comunidades.set(claveComunidad(p.comunidad), p.comunidad);
  for (const j of f.jornadas) if (!comunidades.has(claveComunidad(j.comunidad))) comunidades.set(claveComunidad(j.comunidad), j.comunidad);
  const nombradas = [...comunidades.keys()].filter((c) => c.length >= 4 && new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(q)).sort((a, b) => b.length - a.length);
  const nombrada = nombradas[0];
  if (comunidadElegida?.trim()) filtros.comunidad = comunidades.get(claveComunidad(comunidadElegida)) ?? comunidadElegida.trim();
  else if (nombrada) filtros.comunidad = comunidades.get(nombrada);
  const estados = [...new Set(f.pacientes.map((p) => p.estado).concat(f.jornadas.map((j) => j.estado)))].filter((e) => e && e !== 'Sin estado');
  const estado = estados.find((e) => new RegExp(`\\b${clave(e)}\\b`).test(q));
  if (estado && !filtros.comunidad) filtros.estado = estado;

  if (/mastograf/.test(q)) filtros.tipo = 'mastografia';
  else if (/ultrason/.test(q)) filtros.tipo = 'ultrasonido';
  else if (/papanicol|\bpap\b|citolog/.test(q)) filtros.tipo = 'papanicolaou';
  else if (/exploraci/.test(q)) filtros.tipo = 'exploracion';
  const birads = q.match(/bi-?\s?rads\s*:?\s*([0-6])/)?.[1];
  const bethesda = q.match(/\b(asc-?us|asc-?h|lsil|hsil|agc|carcinoma)\b/)?.[1];
  if (birads) filtros.clasificacion = `BI-RADS ${birads}`;
  else if (bethesda) filtros.clasificacion = bethesda.toUpperCase().replace(/^ASC-?/, 'ASC-');
  // «¿Cuántas no están vencidas?» no pide las vencidas: van todas, con cuántas lo están.
  if (/vencid/.test(q) && !/\b(no|sin)\s+(\w+\s+){0,2}vencid/.test(q)) filtros.soloVencidos = true;

  // Paciente: por folio o por nombre. Las palabras de la comunidad no cuentan como nombre.
  const ignorar = new Set([...(filtros.comunidad ? claveComunidad(filtros.comunidad).split(/\s+/) : []), ...(estado ? [clave(estado)] : [])]);
  // «JUX-007», «jux007» y «jux 007» son el mismo folio.
  const pedazos = q.split(/[^a-z0-9]+/).filter(Boolean);
  const pegados = new Set(pedazos.flatMap((x, i) => [x, x + (pedazos[i + 1] ?? '')]));
  const junto = (folio: string) => clave(folio).replace(/[^a-z0-9]/g, '');
  const palabras = q.split(/[^a-z0-9ñ]+/).filter((w) => w.length >= 4 && !PALABRAS_COMUNES.has(w) && !ignorar.has(w));
  let mencionadas = f.pacientes.filter((p) => junto(p.folio).length >= 3 && pegados.has(junto(p.folio)));
  // Un folio que no existe se dice: contestar otra cosa parecería la respuesta de esa paciente.
  const encontrados = new Set(mencionadas.map((p) => junto(p.folio)));
  const sinFolio = [...new Set(q.match(/\b[a-z]{1,4}-(?=[a-z]*\d)[a-z0-9]{3,8}\b|\ber-[a-z2-9]{6}\b/g) ?? [])].filter((x) => !/^bi-rads/.test(x) && !encontrados.has(junto(x))).map((x) => x.toUpperCase());
  if (!mencionadas.length && !sinFolio.length && palabras.length) {
    const puntos = f.pacientes.map((p) => {
      const suyas = new Set([...clave(p.nombre).split(/\s+/), clave(p.apellidoPaterno), clave(p.apellidoMaterno ?? '')].filter(Boolean));
      return { p, n: palabras.filter((w) => suyas.has(w)).length };
    }).filter((x) => x.n > 0);
    const mejor = Math.max(0, ...puntos.map((x) => x.n));
    mencionadas = puntos.filter((x) => x.n === mejor).map((x) => x.p);
  }

  let intencion: Intencion = 'general';
  const habla = (re: RegExp) => re.test(q);
  if (sinFolio.length || (mencionadas.length && mencionadas.length <= 5)) intencion = 'paciente';
  else if (filtros.clasificacion || habla(/seguimiento|sin atender|anormal|vencid|avisar|sin avisar/)) intencion = 'seguimiento';
  else if (habla(/patolog|laboratorio|esperando|interpretar|sin leer/) || (filtros.tipo === 'papanicolaou' && habla(/esper|tiempo|llevan|pendient/))) intencion = 'patologia';
  else if (habla(/\bhoy\b|resum|que paso|actividad/)) intencion = 'hoy';
  else if (habla(/proxim|programad|siguiente|jornadas|cuando (va|sale|vamos)/)) intencion = 'jornadas';
  // Muchas con el mismo nombre: «¿qué pasó con Rosa?» habla de ellas, no del día.
  if (mencionadas.length > 5 && (intencion === 'general' || (intencion === 'hoy' && !habla(/\bhoy\b|resum|actividad/)))) intencion = 'paciente';

  // Lo que se preguntó y la respuesta no toma en cuenta se dice; si no, la cifra parece de eso.
  const avisos: string[] = [];
  if (intencion !== 'paciente') {
    const usada = filtros.comunidad ? claveComunidad(filtros.comunidad) : '';
    if (nombradas.some((c) => !usada.includes(c))) avisos.push(`Solo tomé en cuenta ${filtros.comunidad}.`);
    if (birads && /rads\s*:?\s*[0-6]\s*(y|o|e|u|,)\s*(bi-?\s?rads\s*:?\s*)?[0-6]\b/.test(q)) avisos.push(`Solo tomé en cuenta BI-RADS ${birads}.`);
    const conocidas = new Set([...ignorar, ...nombradas.flatMap((c) => c.split(' ')), ...estados.flatMap((e) => clave(e).split(/\s+/)), 'birads', 'bethesda', 'papanicolaou', 'pap']);
    const extranas = sinReconocer(q, conocidas);
    if (extranas.length) avisos.push(`No reconocí ${enumerar(extranas.map((x) => `«${x}»`))} y la respuesta no lo toma en cuenta.`);
  }
  return { intencion, filtros, mencionadas: mencionadas.slice(0, 3), total: mencionadas.length, sinFolio, avisos };
}

// --- Calcular -------------------------------------------------------------------
function coincide(fl: Filtros, l: { comunidad: string; estado: string }) {
  return (!fl.comunidad || claveComunidad(fl.comunidad) === claveComunidad(l.comunidad)) && (!fl.estado || clave(fl.estado) === clave(l.estado));
}

export function calcular(f: Fuente, fl: Filtros) {
  const porId = new Map(f.pacientes.map((p) => [p.id, p]));
  const estudio = new Map<string, EstudioA>();
  for (const p of f.pacientes) for (const e of p.estudios) estudio.set(e.id, e);
  const lugar = { comunidad: fl.comunidad, estado: fl.estado };

  const seguimiento: FilaSeguimiento[] = [];
  for (const s of [...f.seguimiento].sort((a, b) => a.limite - b.limite)) {
    const p = porId.get(s.pacienteId);
    if (!p || !coincide(lugar, p)) continue;
    const dias = Math.ceil((s.limite - f.ahora) / DIA_MS);
    seguimiento.push({
      folio: p.folio, pacienteId: p.id, nombre: nombreDe(p), comunidad: p.comunidad, estado: p.estado,
      tipo: s.tipo, clasificacion: estudio.get(s.estudioId)?.clasificacion ?? null, motivo: s.motivo ?? 'resultado anormal',
      diasRestantes: dias, vencido: s.limite < f.ahora,
    });
  }
  const patologia: FilaPatologia[] = [];
  for (const x of [...f.patologia].sort((a, b) => a.desde - b.desde)) {
    const p = porId.get(x.pacienteId);
    if (!p || !coincide(lugar, p)) continue;
    patologia.push({ folio: p.folio, pacienteId: p.id, nombre: nombreDe(p), comunidad: p.comunidad, estado: p.estado, diasEsperando: Math.max(0, Math.floor((f.ahora - x.desde) / DIA_MS)) });
  }
  const dentro = f.pacientes.filter((p) => coincide(lugar, p));
  const resumen: Resumen = {
    personas: dentro.length,
    visitas: dentro.reduce((a, p) => a + p.visitas.length, 0),
    estudios: dentro.reduce((a, p) => a + p.estudios.length, 0),
    anormales: dentro.reduce((a, p) => a + p.estudios.filter((e) => e.resultado === 'anormal').length, 0),
    pendientesPatologia: patologia.length,
    enSeguimiento: seguimiento.length,
    seguimientoVencido: seguimiento.filter((s) => s.vencido).length,
  };
  const enSeg = new Set(f.seguimiento.map((s) => s.estudioId));
  const jornadas: FilaJornada[] = f.jornadas.filter((j) => coincide(lugar, j)).map((j) => {
    const ps = f.pacientes.filter((p) => claveComunidad(p.comunidad) === claveComunidad(j.comunidad));
    return {
      fecha: j.fecha, comunidad: j.comunidad, estado: j.estado, pacientesPrevias: ps.length,
      estudiosPendientes: ps.reduce((a, p) => a + p.estudios.filter((e) => e.etapa === 'en-laboratorio' || enSeg.has(e.id)).length, 0),
    };
  });
  const bitacora: FilaBitacora[] = f.bitacora
    .filter((b) => b.tipo !== 'consulta-asistente')
    .filter((b) => !fl.comunidad || (b.pacienteId ? (porId.get(b.pacienteId) && coincide(lugar, porId.get(b.pacienteId)!)) : (!b.comunidad || claveComunidad(b.comunidad) === claveComunidad(fl.comunidad))))
    .slice(0, 40)
    .map((b) => ({ cuando: b.cuando, tipo: b.tipo, autor: b.autor || 'sin registro', folio: b.folio ?? null }));
  return { seguimiento, patologia, resumen, jornadas, bitacora };
}

export function lineaDeTiempo(p: PacienteA, f: Fuente): LineaDeTiempo {
  const porEstudio = new Map(p.estudios.map((e) => [e.id, e]));
  return {
    folio: p.folio, nombre: nombreDe(p), comunidad: p.comunidad, estado: p.estado, edad: p.edad ?? null,
    visitas: [...p.visitas].sort((a, b) => aFecha(a.fecha).getTime() - aFecha(b.fecha).getTime()).map((v) => ({ fecha: v.fecha, comunidad: v.comunidad ?? p.comunidad, jornada: v.jornada ?? null })),
    estudios: [...p.estudios].sort((a, b) => aFecha(a.fecha).getTime() - aFecha(b.fecha).getTime()).map((e) => ({ tipo: e.tipo, fecha: e.fecha, resultado: e.resultado ?? 'pendiente', clasificacion: e.clasificacion ?? null, etapa: e.etapa ?? null })),
    seguimiento: f.seguimiento.filter((s) => s.pacienteId === p.id).sort((a, b) => a.limite - b.limite).map((s) => ({
      tipo: s.tipo, motivo: porEstudio.get(s.estudioId)?.clasificacion ?? s.motivo ?? 'resultado anormal', plazo: plazoTxt(Math.ceil((s.limite - f.ahora) / DIA_MS), 'o'),
    })),
    bitacora: f.bitacora.filter((b) => b.pacienteId === p.id && b.tipo !== 'consulta-asistente').slice(0, 8)
      .map((b) => ({ cuando: b.cuando, tipo: b.tipo, autor: b.autor || 'sin registro', folio: b.folio ?? null })),
  };
}

// --- Redactar sin modelo (también es la RESPUESTA CALCULADA que recibe el modelo) ---
const QUE: Record<string, [string, string]> = {
  alta: ['dio de alta a 1 paciente', 'dio de alta a {n} pacientes'],
  visita: ['registró 1 visita', 'registró {n} visitas'],
  estudio: ['registró 1 estudio', 'registró {n} estudios'],
  actualizacion: ['corrigió datos 1 vez', 'corrigió datos {n} veces'],
  conflicto: ['envió 1 cambio en conflicto', 'envió {n} cambios en conflicto'],
  'conflicto-aceptar': ['aceptó 1 cambio en conflicto', 'aceptó {n} cambios en conflicto'],
  'conflicto-rechazar': ['rechazó 1 cambio en conflicto', 'rechazó {n} cambios en conflicto'],
  'duplicado-unir': ['unió 1 par de fichas duplicadas', 'unió {n} pares de fichas duplicadas'],
  'duplicado-separar': ['separó 1 par de fichas', 'separó {n} pares de fichas'],
  'seguimiento-atendido': ['marcó 1 paciente como avisada', 'marcó {n} pacientes como avisadas'],
  avisado: ['marcó 1 paciente como avisada', 'marcó {n} pacientes como avisadas'],
  interpretacion: ['interpretó 1 papanicolaou', 'interpretó {n} papanicolaous'],
  'jornada-programada': ['programó 1 jornada', 'programó {n} jornadas'],
  'jornada-cancelada': ['canceló 1 jornada', 'canceló {n} jornadas'],
};
const quien = (autor: string) => (/^ios-/.test(autor) ? `el teléfono ${autor}` : autor);

function describirFiltro(fl: Filtros) {
  return [fl.comunidad ? `de ${fl.comunidad}` : fl.estado ? `de ${fl.estado}` : '', fl.clasificacion ? `con ${fl.clasificacion}` : fl.tipo ? `con ${tipoTxt(fl.tipo)}` : ''].filter(Boolean).join(' ');
}

function textoSeguimiento(filas: FilaSeguimiento[], fl: Filtros) {
  const filtradas = filas.filter((s) =>
    (!fl.soloVencidos || s.vencido) &&
    (!fl.tipo || s.tipo === fl.tipo) &&
    (!fl.clasificacion || clave(`${s.clasificacion ?? ''} ${s.motivo}`).replace(/\s+/g, ' ').includes(clave(fl.clasificacion))));
  // Una línea por paciente, con su plazo más urgente (las filas ya vienen por límite).
  const porPaciente = new Map<string, FilaSeguimiento>();
  for (const s of filtradas) if (!porPaciente.has(s.pacienteId)) porPaciente.set(s.pacienteId, s);
  const ps = [...porPaciente.values()];
  const desc = describirFiltro(fl);
  const sujeto = `${plural(ps.length, 'paciente', 'pacientes')}${desc ? ' ' + desc : ''}`;
  const que = fl.soloVencidos ? 'con seguimiento vencido' : 'sin atender en seguimiento';
  if (!ps.length) return `0 pacientes${desc ? ' ' + desc : ''} ${que}.`;
  const vencidas = ps.filter((s) => s.vencido).length;
  const cuenta = fl.soloVencidos || !vencidas ? '' : ` (${vencidas} ${vencidas === 1 ? 'vencida' : 'vencidas'})`;
  const lista = ps.slice(0, 8).map((s) => `${s.folio} (${plazoTxt(s.diasRestantes)})`);
  const resto = ps.length - lista.length;
  return `${sujeto} ${que}${cuenta}: ${enumerar(resto > 0 ? [...lista, `${resto} más`] : lista)}.`;
}

function textoPatologia(filas: FilaPatologia[], fl: Filtros) {
  const desc = fl.comunidad ? ` de ${fl.comunidad}` : fl.estado ? ` de ${fl.estado}` : '';
  if (!filas.length) return `0 papanicolaous${desc} esperan al patólogo.`;
  const grupos = new Map<number, string[]>();
  for (const x of [...filas].sort((a, b) => b.diasEsperando - a.diasEsperando)) grupos.set(x.diasEsperando, [...(grupos.get(x.diasEsperando) ?? []), x.folio]);
  const [primero, segundo] = [...grupos.entries()];
  const dias = (d: number) => plural(d, 'día', 'días');
  let t = `${plural(filas.length, 'papanicolaou espera', 'papanicolaous esperan')} al patólogo${desc}. ${primero[1].length === 1 ? 'El que más espera es' : 'Los que más esperan son'} ${enumerar(primero[1])}, con ${dias(primero[0])}`;
  if (segundo) t += `; ${segundo[1].length === 1 ? 'le sigue' : 'les siguen'} ${enumerar(segundo[1])}, con ${dias(segundo[0])}`;
  return t + '.';
}

function textoHoy(f: Fuente, c: ReturnType<typeof calcular>, fl: Filtros) {
  const hoy = diaDe(f.ahora);
  const porId = new Map(f.pacientes.map((p) => [p.id, p]));
  const lugar = fl.comunidad ?? fl.estado;
  const deAqui = (pacienteId?: string | null) => { const p = porId.get(pacienteId ?? ''); return !lugar || (!!p && coincide({ comunidad: fl.comunidad, estado: fl.estado }, p)); };
  const deHoy = f.bitacora.filter((b) => b.tipo !== 'consulta-asistente' && diaDe(b.cuando) === hoy)
    .filter((b) => deAqui(b.pacienteId) || (fl.comunidad && b.comunidad && claveComunidad(b.comunidad) === claveComunidad(fl.comunidad)));
  const pend = c.resumen.pendientesPatologia;
  const cola = `${pend === 1 ? 'Queda' : 'Quedan'} ${plural(pend, 'papanicolaou', 'papanicolaous')} esperando al patólogo.`;
  if (!deHoy.length) return `Hoy no hay movimientos en la bitácora${lugar ? ` de ${lugar}` : ''}. ${cola}`;
  const porAutor = new Map<string, Map<string, number>>();
  for (const b of deHoy) {
    const a = b.autor || 'sin registro';
    const m = porAutor.get(a) ?? new Map<string, number>();
    m.set(b.tipo, (m.get(b.tipo) ?? 0) + 1);
    porAutor.set(a, m);
  }
  // La bitácora viene de la más nueva a la más vieja: quien actuó más reciente va primero.
  const autores = [...porAutor.entries()].slice(0, 2);
  const frases = autores.map(([a, m]) => {
    const todos = [...m.entries()].filter(([t]) => QUE[t]).map(([t, n]) => (n === 1 ? QUE[t][0] : QUE[t][1].replace('{n}', String(n))));
    // «registró 2 estudios y 2 visitas» en vez de repetir el verbo.
    const registros = todos.filter((x) => x.startsWith('registró ')).map((x) => x.slice('registró '.length));
    const hechos = [...(registros.length ? [`registró ${enumerar(registros)}`] : []), ...todos.filter((x) => !x.startsWith('registró '))];
    return hechos.length ? `${quien(a)} ${enumerar(hechos)}` : '';
  }).filter(Boolean);
  // Estudios registrados o interpretados hoy que quedaron en seguimiento.
  const idsHoy = new Set(f.bitacora.filter((b) => diaDe(b.cuando) === hoy && (b.tipo === 'estudio' || b.tipo === 'interpretacion')).map((b) => b.estudioId).filter(Boolean));
  const nuevos = f.seguimiento.filter((s) => idsHoy.has(s.estudioId) && deAqui(s.pacienteId)).length;
  const seg = nuevos ? `${plural(nuevos, 'estudio anormal entró', 'estudios anormales entraron')} a seguimiento.` : '';
  return [frases.length ? `${lugar ? `Movimientos de hoy de ${lugar}` : 'Hoy'}: ${frases.join('; ')}.` : '', seg, cola].filter(Boolean).join(' ');
}

function textoPaciente(ls: LineaDeTiempo[], total: number) {
  if (total > 1) return `Coinciden ${total} pacientes: ${enumerar([...ls.map((l) => `${l.folio} (${l.nombre}, ${l.comunidad})`), ...(total > ls.length ? [`${total - ls.length} más`] : [])])}.`;
  const l = ls[0];
  if (!l) return '';
  const ultimaV = l.visitas[l.visitas.length - 1];
  const partes = [`${l.nombre} (${l.folio}, ${l.comunidad}) tiene ${plural(l.visitas.length, 'visita', 'visitas')}${ultimaV ? `, la última el ${fechaTxt(ultimaV.fecha)}` : ''}, y ${plural(l.estudios.length, 'estudio', 'estudios')}.`];
  const ultimoE = l.estudios[l.estudios.length - 1];
  if (ultimoE) partes.push(`El más reciente es ${tipoTxt(ultimoE.tipo)} del ${fechaTxt(ultimoE.fecha)}, ${ultimoE.etapa === 'en-laboratorio' ? 'en laboratorio' : ultimoE.resultado}${ultimoE.clasificacion ? ` (${ultimoE.clasificacion})` : ''}.`);
  // Un anormal anterior no se calla porque el más reciente salga normal.
  const anteriores = l.estudios.slice(0, -1).filter((e) => e.resultado === 'anormal').length;
  if (anteriores) partes.push(`Tiene ${plural(anteriores, 'estudio anormal anterior', 'estudios anormales anteriores')}.`);
  const vencidos = l.seguimiento.filter((s) => s.plazo.startsWith('vencido')).length;
  partes.push(l.seguimiento.length ? `Tiene ${plural(l.seguimiento.length, 'estudio', 'estudios')} en seguimiento sin atender${vencidos ? `, ${vencidos} ${vencidos === 1 ? 'vencido' : 'vencidos'}` : ''}.` : 'No tiene estudios en seguimiento.');
  return partes.join(' ');
}

function textoJornadas(js: FilaJornada[], fl: Filtros) {
  const lugar = fl.comunidad ?? fl.estado;
  if (!js.length) return `No hay jornadas programadas${lugar ? ` en ${lugar}` : ''} en los próximos 30 días.`;
  const t = js.slice(0, 3).map((j) => `${j.comunidad} (${j.estado}) el ${fechaTxt(j.fecha)}, con ${plural(j.pacientesPrevias, 'paciente', 'pacientes')} con expediente y ${plural(j.estudiosPendientes, 'estudio pendiente', 'estudios pendientes')}`);
  return `${js.length === 1 ? 'Próxima jornada' : 'Próximas jornadas'}: ${t.join('; ')}.`;
}

function textoResumen(r: Resumen, fl: Filtros) {
  const desc = fl.comunidad ? ` en ${fl.comunidad}` : fl.estado ? ` en ${fl.estado}` : '';
  return `${plural(r.personas, 'persona', 'personas')}${desc}, ${plural(r.estudios, 'estudio', 'estudios')} y ${plural(r.anormales, 'anormal', 'anormales')}. ${plural(r.pendientesPatologia, 'papanicolaou espera', 'papanicolaous esperan')} al patólogo y ${plural(r.seguimientoVencido, 'seguimiento está vencido', 'seguimientos están vencidos')}.`;
}

// --- Contexto compacto para el modelo -------------------------------------------
function contextoTexto(f: Fuente, d: Omit<DatosUsados, 'caracteres' | 'folios'>): string {
  const hoy = new Intl.DateTimeFormat('es-MX', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ }).format(new Date(f.ahora));
  const filtro = describirFiltro({ comunidad: d.filtros.comunidad, estado: d.filtros.estado });
  const r = d.resumen;
  // Secciones en orden de prioridad: si no cabe, se recorta desde el final.
  const fijas: string[] = [`Hoy es ${hoy}, hora de la CDMX.${filtro ? ` Datos solo ${filtro}.` : ''}`];
  fijas.push(`RESUMEN: ${r.personas} personas, ${r.visitas} visitas, ${r.estudios} estudios, ${r.anormales} anormales, ${r.pendientesPatologia} papanicolaous esperando al patólogo, ${r.enSeguimiento} estudios en seguimiento sin atender (${r.seguimientoVencido} vencidos).`);
  for (const l of d.pacientes) {
    fijas.push([
      `PACIENTE ${l.folio}: ${l.nombre}, ${l.comunidad} (${l.estado})${l.edad != null ? `, ${l.edad} años` : ''}.`,
      `Visitas: ${l.visitas.map((v) => `${fechaTxt(v.fecha)} en ${v.comunidad}${v.jornada ? ` (${v.jornada})` : ''}`).join('; ') || 'ninguna'}.`,
      `Estudios: ${l.estudios.map((e) => `${tipoTxt(e.tipo)} ${fechaTxt(e.fecha)}, resultado ${e.resultado}${e.clasificacion ? `, ${e.clasificacion}` : ''}${e.etapa ? `, etapa ${e.etapa}` : ''}`).join('; ') || 'ninguno'}.`,
      `Seguimiento: ${l.seguimiento.map((s) => `${tipoTxt(s.tipo)} por ${s.motivo}, ${s.plazo}`).join('; ') || 'nada pendiente'}.`,
      `Bitácora de ella: ${l.bitacora.map((b) => `${fechaTxt(b.cuando)} ${horaTxt(b.cuando)} ${b.tipo} por ${b.autor}`).join('; ') || 'sin movimientos'}.`,
    ].join('\n'));
  }
  const listas: [string, string[]][] = [
    ['SEGUIMIENTO SIN ATENDER (folio | estudio | clasificación | plazo | comunidad):',
      d.seguimiento.map((s) => `${s.folio} | ${tipoTxt(s.tipo)} | ${s.clasificacion ?? s.motivo} | ${plazoTxt(s.diasRestantes, 'o')} | ${s.comunidad}`)],
    ['PAPANICOLAOUS ESPERANDO AL PATÓLOGO (folio | días esperando | comunidad):',
      d.patologia.map((x) => `${x.folio} | ${x.diasEsperando} | ${x.comunidad}`)],
    ['JORNADAS PROGRAMADAS (fecha | comunidad | estado | pacientes con expediente | estudios pendientes):',
      d.jornadas.map((j) => `${fechaTxt(j.fecha)} | ${j.comunidad} | ${j.estado} | ${j.pacientesPrevias} | ${j.estudiosPendientes}`)],
    ['BITÁCORA, MÁS NUEVA PRIMERO (cuándo | qué | quién | folio):',
      d.bitacora.map((b) => `${fechaTxt(b.cuando)} ${horaTxt(b.cuando)} | ${b.tipo} | ${b.autor} | ${b.folio ?? '-'}`)],
  ];
  // La RESPUESTA CALCULADA va al final, junto a la pregunta: el modelo chico le hace más caso ahí.
  const final = d.calculada ? [`RESPUESTA CALCULADA: ${d.calculada}`] : [];
  const armar = () => [...fijas, ...listas.map(([t, xs]) => `${t}\n${xs.length ? xs.join('\n') : '(ninguno)'}`), ...final].join('\n\n');
  let texto = armar();
  // Recorta primero la bitácora, luego jornadas, patología y seguimiento.
  for (let i = listas.length - 1; i >= 0 && texto.length > LIMITE_CONTEXTO; i--) {
    while (listas[i][1].length && texto.length > LIMITE_CONTEXTO) { listas[i][1].pop(); texto = armar(); }
  }
  return texto.length > LIMITE_CONTEXTO ? texto.slice(0, LIMITE_CONTEXTO) : texto;
}

export type Armado = { contexto: string; datos: DatosUsados; sinModelo: string };

export function armar(pregunta: string, f: Fuente, comunidad?: string): Armado {
  const { intencion, filtros, mencionadas, total, sinFolio, avisos } = interpretar(pregunta, f, comunidad);
  const c = calcular(f, filtros);
  const pacientes = intencion === 'paciente' ? mencionadas.map((p) => lineaDeTiempo(p, f)) : [];
  let calculada: string | null = null;
  if (intencion === 'seguimiento') calculada = textoSeguimiento(c.seguimiento, filtros);
  else if (intencion === 'patologia') calculada = textoPatologia(c.patologia, filtros);
  else if (intencion === 'hoy') calculada = textoHoy(f, c, filtros);
  else if (intencion === 'paciente') calculada = [textoPaciente(pacientes, total), ...sinFolio.map((x) => `No encontré el folio ${x}.`)].filter(Boolean).join(' ');
  else if (intencion === 'jornadas') calculada = textoJornadas(c.jornadas, filtros);
  // Un aviso obliga a la respuesta calculada también en `general`: el modelo no lo puede perder.
  if (avisos.length) calculada = [...avisos, calculada ?? textoResumen(c.resumen, filtros)].join(' ');
  const base = { intencion, filtros, calculada, ...c, pacientes };
  const contexto = contextoTexto(f, base);
  const folios: DatosUsados['folios'] = {};
  for (const x of c.patologia) folios[x.folio] = 'patologia';
  for (const s of c.seguimiento) if (!(s.folio in folios) || intencion !== 'patologia') folios[s.folio] = 'seguimiento';
  for (const l of pacientes) if (!(l.folio in folios)) folios[l.folio] = null;
  for (const b of c.bitacora) if (b.folio && !(b.folio in folios)) folios[b.folio] = null;
  return { contexto, datos: { ...base, folios, caracteres: contexto.length }, sinModelo: calculada ?? textoResumen(c.resumen, filtros) };
}

// --- Revisar lo que redactó el modelo ------------------------------------------
// Se compara con la respuesta calculada (sinModelo), nunca con el contexto: ahí hay fechas,
// horas y bitácora donde cualquier número aparece. La calculada se corta en trozos (en la
// puntuación y en «y») y la redacción tiene que ser esos mismos trozos, completos y en orden,
// unidos solo por puntuación y unas pocas palabras de enlace. Así cada cifra sigue pegada a lo
// que cuenta y a su folio, y lo que no se reconoce se rechaza. Todo es obligatorio salvo tres
// detalles: los días que quedan entre paréntesis, la comunidad junto al folio de la paciente
// y el encabezado de una lista de folios. Si falta algún plazo, los demás van entre paréntesis:
// en «SMP-014 y JUX-007, quedan 15 días» el plazo parecería de las dos.
type Trozo = {
  t: string[];
  grupo: boolean;       // iba entre paréntesis: dato del trozo anterior
  oracion: number;
  union: string;        // lo que había entre el trozo anterior y este
  opcional: boolean;    // la redacción lo puede omitir
  plazo: boolean;       // días de la paciente cuyo folio va justo antes
  lista: boolean;       // encabezado con conteo de una lista de folios: «2 pacientes de X con BI-RADS 4…:»
};
const FOLIO = /^[A-Z]{1,4}-[A-Z0-9]{3,8}$/;
const NO_FOLIO = /^(BI-RADS|ASC-US|ASC-H)$/;
const esFolio = (x: string) => FOLIO.test(x) && !NO_FOLIO.test(x);
const CLASIFICACION = /^(bi-rads \w+|asc-us|asc-h|lsil|hsil|agc|carcinoma)$/;
const CORTE = /^[.,;:()y]$/;

const UNIDADES = ('cero uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciseis diecisiete dieciocho ' +
  'diecinueve veinte veintiuno veintidos veintitres veinticuatro veinticinco veintiseis veintisiete veintiocho veintinueve').split(' ');
const DECENAS = 'treinta cuarenta cincuenta sesenta setenta ochenta noventa cien'.split(' ');
const NUMERO = new Map<string, number>([
  ...UNIDADES.map((w, i) => [w, i] as const), ...DECENAS.map((w, i) => [w, 30 + i * 10] as const), ['un', 1], ['una', 1], ['veintiun', 21], ['veintiuna', 21],
]);

// Palabras sin acentos, con los números en cifra. Los folios se quedan en mayúsculas.
// Cualquier otro signo (¿, %, comillas) es una palabra más: si no está en la calculada, no pasa.
function palabras(texto: string): string[] {
  const crudas = texto.match(/BI-RADS \d\w*|\d+(?:[.,]\d+)+|[\p{L}\p{M}\d]+(?:-[\p{L}\p{M}\d]+)*|[^\s]/giu) ?? [];
  // La ñ no es un acento: «Peña» y «Pena» son dos apellidos.
  const xs = crudas.map((x) => (esFolio(x) ? x : x.normalize('NFC').split(/ñ/i).map(clave).join('ñ')));
  const salida: string[] = [];
  for (let i = 0; i < xs.length; i++) {
    let n = NUMERO.get(xs[i]);
    if (n === undefined) { salida.push(xs[i]); continue; }
    const u = NUMERO.get(xs[i + 2]);
    if (n >= 30 && n < 100 && xs[i + 1] === 'y' && u !== undefined && u >= 1 && u <= 9) { n += u; i += 2; }
    salida.push(String(n));
  }
  return salida;
}

function trozos(calculada: string[]): Trozo[] {
  const salida: Trozo[] = [];
  let dentro = false, oracion = 0, union: string[] = [], actual: Trozo | null = null;
  for (const x of calculada) {
    if (!CORTE.test(x)) {
      if (!actual) { actual = { t: [], grupo: dentro, oracion, union: union.join(' '), opcional: false, plazo: false, lista: false }; salida.push(actual); union = []; }
      actual.t.push(x);
      continue;
    }
    actual = null;
    union.push(x);
    if (x === '(') dentro = true;
    else if (x === ')') dentro = false;
    else if (!dentro && /[.;:]/.test(x)) oracion++;
  }
  salida.forEach((z, k) => {
    const lista = salida.slice(k + 1).find((s) => !s.grupo);
    z.lista = !z.grupo && /^\d+$/.test(z.t[0]) && !!lista && lista.oracion === z.oracion + 1 && lista.union.endsWith(':') && esFolio(lista.t[0]);
    const anterior = salida[k - 1];
    z.plazo = z.grupo && !!anterior && !anterior.grupo && esFolio(anterior.t[0]);
    // La comunidad se omite entera o nada: «San Pedro y San Pablo Ayutla» son dos trozos.
    const comunidad = z.union === ',' && !!anterior?.grupo && esFolio(anterior.t[0]) && !(salida[k + 1]?.grupo && !salida[k + 1].union.includes('('));
    z.opcional = z.lista || (z.grupo && ((z.plazo && z.t[0] === 'quedan') || comunidad));
  });
  return salida;
}

// ¿Se puede usar el trozo j después del último usado (k - 1)?
function alcanza(zs: Trozo[], k: number, j: number) {
  // Un paréntesis no cambia de dueño: solo se llega a él saltando otros paréntesis.
  return zs.slice(k, j).every((z) => z.opcional && (z.grupo || !zs[j]?.grupo));
}

// ¿Son un enlace válido las palabras que quedaron entre dos trozos?
function enlaza(zs: Trozo[], k: number, j: number, entre: string) {
  const z = zs[j];
  if (j === k && entre === z.union) return true;
  if (z.grupo) return /^[,(]? ?(le|con|esta|tiene)?$/.test(entre);
  const abre = '(es|son|hay|tiene|tienen|a)?';
  if (k === 0) return new RegExp(`^${abre}$`).test(entre);
  // Dentro de una oración solo hay comas y «y»; entre dos, un corte de verdad y obligatorio. Si no,
  // «SMP-014. Con 3 días le sigue MET-004» le da a una los días de la otra. Los dos puntos, donde iban.
  const nueva = z.oracion !== zs[k - 1].oracion;
  const separa = nueva ? (z.union.endsWith(':') ? '[.:]' : '([.;]|[.,;]? ?y)') : /y$/.test(z.union) ? '([,;]|,? ?y)' : ',';
  // Antes de un folio hace falta un corte: si no, la cifra anterior parecería suya.
  const falta = nueva || esFolio(z.t[0]);
  return new RegExp(`^\\)? ?(${separa})${falta ? '' : '?'} ?${abre}$`).test(entre);
}

function mismaInformacion(r: string[], zs: Trozo[]): boolean {
  const en = (i: number, t: string[]) => t.length > 0 && t.every((x, n) => r[i + n] === x);
  // i: palabra de la redacción; k: siguiente trozo. La clasificación por la que se filtró la
  // lista vale para todos sus folios, así que puede ir después de cualquiera.
  // falta: hay pacientes sin su plazo (omitido, o contadas en «y 8 más»); suelto: hay un plazo
  // sin paréntesis. Las dos cosas juntas se rechazan.
  const seguir = (i: number, k: number, falta: boolean, suelto: boolean): boolean => {
    const omite = (j: number) => falta || zs.slice(k, j).some((z) => z.plazo) || /^\d+ mas$/.test(zs[j]?.t.join(' ') ?? '');
    if (k > 0 && alcanza(zs, k, zs.length) && !(suelto && omite(zs.length)) && /^[).]*$/.test(r.slice(i).join(''))) return true;
    const ultimo = zs[k - 1];
    const encabezado = ultimo && zs.find((z) => z.lista && (z.oracion === ultimo.oracion || z.oracion + 1 === ultimo.oracion));
    for (let n = 0; n <= 4 && i + n < r.length; n++) {
      const entre = r.slice(i, i + n).join(' ');
      if (encabezado?.t.includes(r[i + n]) && CLASIFICACION.test(r[i + n]) && /^\)? ?,? ?(con|tiene|tienen)$/.test(entre) && seguir(i + n + 1, k, falta, suelto)) return true;
      for (let j = k; j < zs.length; j++) {
        if (!alcanza(zs, k, j) || !enlaza(zs, k, j, entre)) continue;
        const { t, lista, plazo } = zs[j];
        const f = omite(j), s = suelto || (plazo && !entre.startsWith('('));
        if (f && s) continue;
        // De una lista basta el conteo («Son 2: …»): los folios que siguen son obligatorios.
        for (const forma of lista ? [t, t.slice(0, 2), t.slice(0, 1)] : [t]) if (en(i + n, forma) && seguir(i + n + forma.length, j + 1, f, s)) return true;
      }
    }
    return false;
  };
  return seguir(0, 0, false, false);
}

export function revisar(respuesta: string, calculada: string): { ok: boolean; motivo?: string } {
  // Copió un renglón de tabla en vez de redactar.
  if (respuesta.includes('|')) return { ok: false, motivo: 'copió una tabla' };
  const r = palabras(respuesta), c = palabras(calculada);
  const nuevas = r.filter((x) => !c.includes(x));
  // Primero lo que se puede nombrar; el motivo nunca lleva el texto del modelo.
  const folio = nuevas.find(esFolio);
  if (folio) return { ok: false, motivo: `folio ${folio}` };
  const clasificacion = nuevas.find((x) => CLASIFICACION.test(x));
  if (clasificacion) return { ok: false, motivo: `clasificación ${clasificacion.toUpperCase()}` };
  const numero = nuevas.find((x) => /^\d+$/.test(x));
  if (numero) return { ok: false, motivo: `número ${numero}` };
  return mismaInformacion(r, trozos(c)) ? { ok: true } : { ok: false, motivo: 'agregó, cambió o quitó algo' };
}

// --- Binario de Apple -------------------------------------------------------------
export type ResultadoModelo = { ok: true; respuesta: string; ms: number } | { ok: false; codigo: number | null; error: string; ms: number };
let cola: Promise<unknown> = Promise.resolve();

// Única puerta al modelo, para responder y para precalentar. Está apagado salvo que
// ASISTENTE_MODELO valga exactamente «1»; apagado devuelve null y no ejecuta nada.
export async function usarModelo(bin: string, entrada: object, timeoutMs?: number): Promise<ResultadoModelo | null> {
  return process.env.ASISTENTE_MODELO === '1' ? llamarModelo(bin, entrada, timeoutMs) : null;
}

// Una llamada a la vez: el modelo del sistema rechaza peticiones simultáneas.
function llamarModelo(bin: string, entrada: object, timeoutMs = 45_000): Promise<ResultadoModelo> {
  const tarea = cola.then(() => correr(bin, entrada, timeoutMs));
  cola = tarea.catch(() => undefined);
  return tarea;
}

function correr(bin: string, entrada: object, timeoutMs: number): Promise<ResultadoModelo> {
  const t0 = Date.now();
  if (!existsSync(bin)) return Promise.resolve({ ok: false, codigo: null, error: 'sin binario', ms: 0 });
  return new Promise((listo) => {
    const hijo = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', fin = false;
    const terminar = (r: ResultadoModelo) => { if (!fin) { fin = true; clearTimeout(reloj); listo(r); } };
    const reloj = setTimeout(() => { hijo.kill('SIGKILL'); terminar({ ok: false, codigo: null, error: 'tiempo agotado', ms: Date.now() - t0 }); }, timeoutMs);
    hijo.stdout.on('data', (d) => { out += d; });
    hijo.stderr.on('data', (d) => { err += d; });
    hijo.on('error', (e) => terminar({ ok: false, codigo: null, error: e.message, ms: Date.now() - t0 }));
    hijo.on('close', (codigo) => {
      if (codigo === 0) {
        try {
          const r = JSON.parse(out) as { respuesta?: string };
          if (r.respuesta?.trim()) return terminar({ ok: true, respuesta: r.respuesta.trim(), ms: Date.now() - t0 });
        } catch { /* cae abajo */ }
        return terminar({ ok: false, codigo, error: 'salida inválida', ms: Date.now() - t0 });
      }
      let error = err.trim();
      try { error = (JSON.parse(err) as { error: string }).error; } catch { /* texto */ }
      terminar({ ok: false, codigo, error: error || `código ${codigo}`, ms: Date.now() - t0 });
    });
    hijo.stdin.on('error', () => { /* el proceso pudo salir antes de leer */ });
    hijo.stdin.end(JSON.stringify(entrada));
  });
}
