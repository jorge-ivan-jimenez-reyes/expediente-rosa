// Qué recibe cada rol. Único lugar donde se decide: toda ruta que devuelve pacientes, estudios,
// seguimiento o conteos pasa por `vista`. Son listas de lo permitido: un campo nuevo no le llega a
// enfermería ni a patología hasta que alguien lo agregue aquí.
import { edadMostrada, hoy, type ConEdad } from './edad';
import type { TEstudioGuardado } from './estudio';
import type { Rol } from './sesion';

type Clase = 'paciente' | 'visita' | 'estudio' | 'seguimiento' | 'conteo' | 'aviso';
const TODO = 'todo';
type Permitido = Record<Clase, readonly string[] | typeof TODO>;

const IDENTIFICACION = ['id', 'folio', 'nombre', 'apellidoPaterno', 'apellidoMaterno', 'edad', 'comunidad'];
const MUESTRA = ['id', 'pacienteId', 'tipo', 'fecha', 'registradoPor', 'visitaId', 'etapa', 'avisadoPor', 'avisadoEn', 'fichaOriginal'];
const COMPLETO: Permitido = { paciente: TODO, visita: TODO, estudio: TODO, seguimiento: TODO, conteo: TODO, aviso: TODO };

const PERMITIDO: Record<Rol, Permitido> = {
  medico: COMPLETO,
  coordinacion: COMPLETO,
  enfermeria: {
    paciente: [...IDENTIFICACION, 'nacimiento', 'edadEn', 'municipio', 'entidadNacimiento', 'idExterno', 'consentimiento', 'consentimientoVersion', 'firmaGuardada', 'creadaPor', 'creada', 'version', 'fusionadaEn', 'estudios', 'visitas'],
    visita: ['id', 'pacienteId', 'fecha', 'comunidad', 'motivo', 'registradaPor', 'estado', 'jornada', 'fichaOriginal'],
    estudio: MUESTRA,
    // Ni motivo ni plazos: un límite de 15 días ya dice que salió anormal.
    seguimiento: ['estudioId', 'tipo', 'fecha', 'etapa', 'paciente'],
    // Sin anormales: si sube junto con el aviso de una paciente, se sabe de quién es.
    conteo: ['comunidad', 'dia', 'altas', 'estudios', 'porTipo', 'duplicados'],
    aviso: ['tipo', 'pacienteId', 'folio', 'duplicados', 'estudio', 'conteo'],
  },
  patologia: {
    paciente: [...IDENTIFICACION, 'estudios'],
    visita: [],
    estudio: [...MUESTRA, 'resultado', 'clasificacion', 'conducta', 'nota', 'interpretadoPor', 'interpretadoEn', 'cedula'],
    seguimiento: [],
    conteo: [],
    aviso: [],
  },
};

// Campos que traen dentro otro dato con su propia lista.
const DENTRO: Record<string, Clase> = { paciente: 'paciente', estudios: 'estudio', visitas: 'visita', conteo: 'conteo' };

type Dato = Record<string, unknown>;

export function vista(rol: Rol, clase: Clase, dato: object, dia = hoy()): Dato {
  const permitido = PERMITIDO[rol][clase], d = dato as Dato;
  if (permitido === TODO) return d;
  const out: Dato = {};
  for (const campo of permitido) {
    let valor = d[campo];
    // A quien no recibe con qué calcularla (nacimiento ni edadEn) se le manda la edad de hoy.
    if (campo === 'edad' && !permitido.includes('edadEn')) valor = edadMostrada(d as ConEdad, dia);
    if (valor === undefined) continue;
    const otra = DENTRO[campo];
    if (otra && Array.isArray(valor)) {
      const lista = rol === 'patologia' && otra === 'estudio' ? valor.filter((e) => e.tipo === 'papanicolaou') : valor;
      out[campo] = lista.map((x) => vista(rol, otra, x, dia));
    } else out[campo] = otra && typeof valor === 'object' && valor ? vista(rol, otra, valor, dia) : valor;
  }
  return out;
}

/**
 * Si un estudio cuenta en `estudiosPendientes` de GET /jornadas. Enfermería cuenta los que faltan por
 * avisar, normales o no; con los de seguimiento, el número le diría dónde hay anormales.
 */
export const estaPendiente = (rol: Rol, e: TEstudioGuardado, enSeguimiento: boolean) =>
  e.etapa === 'en-laboratorio' || (rol === 'enfermeria' ? e.etapa === 'interpretado' : enSeguimiento);
