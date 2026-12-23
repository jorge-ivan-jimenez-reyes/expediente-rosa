// Qué recibe cada rol. Único lugar donde se decide: toda ruta que devuelve pacientes, estudios,
// seguimiento o conteos pasa por `vista`. Son listas de lo permitido: un campo nuevo no le llega a
// enfermería ni a patología hasta que alguien lo agregue aquí.
import type { TEstudioGuardado } from './estudio';
import type { Rol } from './sesion';

type Clase = 'paciente' | 'visita' | 'estudio' | 'seguimiento' | 'conteo' | 'aviso';
const TODO = 'todo';
type Permitido = Record<Clase, readonly string[] | typeof TODO>;

const IDENTIFICACION = ['id', 'folio', 'nombre', 'apellidoPaterno', 'apellidoMaterno', 'edad', 'comunidad'];
const MUESTRA = ['id', 'pacienteId', 'tipo', 'fecha', 'registradoPor', 'visitaId', 'etapa', 'avisadoPor', 'avisadoEn'];
const COMPLETO: Permitido = { paciente: TODO, visita: TODO, estudio: TODO, seguimiento: TODO, conteo: TODO, aviso: TODO };

const PERMITIDO: Record<Rol, Permitido> = {
  medico: COMPLETO,
  coordinacion: COMPLETO,
  enfermeria: {
    paciente: [...IDENTIFICACION, 'nacimiento', 'municipio', 'entidadNacimiento', 'idEira', 'consentimiento', 'creadaPor', 'creada', 'version', 'fusionadaEn', 'estudios', 'visitas'],
    visita: ['id', 'pacienteId', 'fecha', 'comunidad', 'motivo', 'registradaPor', 'estado', 'jornada'],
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
const hoyCDMX = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
function edadEn(dia: string, nacimiento: string): number | undefined {
  const edad = Number(dia.slice(0, 4)) - Number(nacimiento.slice(0, 4)) - (dia.slice(5) < nacimiento.slice(5) ? 1 : 0);
  return edad >= 0 ? edad : undefined;
}

export function vista(rol: Rol, clase: Clase, dato: object, hoy = hoyCDMX()): Dato {
  const permitido = PERMITIDO[rol][clase], d = dato as Dato;
  if (permitido === TODO) return d;
  const out: Dato = {};
  for (const campo of permitido) {
    let valor = d[campo];
    // A quien no ve la fecha de nacimiento se le manda la edad ya calculada.
    if (campo === 'edad' && valor === undefined && typeof d.nacimiento === 'string' && !permitido.includes('nacimiento')) valor = edadEn(hoy, d.nacimiento);
    if (valor === undefined) continue;
    const otra = DENTRO[campo];
    if (otra && Array.isArray(valor)) {
      const lista = rol === 'patologia' && otra === 'estudio' ? valor.filter((e) => e.tipo === 'papanicolaou') : valor;
      out[campo] = lista.map((x) => vista(rol, otra, x, hoy));
    } else out[campo] = otra && typeof valor === 'object' && valor ? vista(rol, otra, valor, hoy) : valor;
  }
  return out;
}

/**
 * Si un estudio cuenta en `estudiosPendientes` de GET /jornadas. Enfermería cuenta los que faltan por
 * avisar, normales o no; con los de seguimiento, el número le diría dónde hay anormales.
 */
export const estaPendiente = (rol: Rol, e: TEstudioGuardado, enSeguimiento: boolean) =>
  e.etapa === 'en-laboratorio' || (rol === 'enfermeria' ? e.etapa === 'interpretado' : enSeguimiento);
