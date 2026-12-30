// Lo que manda un teléfono a POST /api/sync. De aquí salen contrato/sync.schema.json (la app instalada)
// y contrato/sync-v1.schema.json (protocolo 1), con `pnpm contrato`.
// JSON Schema no sabe de `refine`: donde hay uno, `meta` lo dice para los clientes que no son TypeScript.
import { z } from 'zod';
import { hoy } from './edad';

// Un id entra tal cual a una llave de Valkey (`paciente:<id>:visitas`): con «:» pisaría la llave de otra ficha.
// Caben los UUID de iOS y Android, los del seed y los de contrato/ejemplos; no empieza con guion bajo ni punto.
const ID = (minimo: number) => `^[A-Za-z0-9][A-Za-z0-9._-]{${minimo - 1},63}$`;
const RESERVADOS = new Set(['constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']);
const id = (minimo = 1) => z.string().regex(new RegExp(ID(minimo))).refine((s) => !RESERVADOS.has(s), 'id reservado');
export const Id = id();
/** Si un texto que llegó por la ruta o por un cuerpo sin validar puede ser un id. */
export const esId = (s: unknown): s is string => Id.safeParse(s).success;
// Texto que se guarda y se muestra: con algo escrito, sin caracteres de control y con tope.
const SIN_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
const texto = (max: number) => z.string().max(max).regex(SIN_CONTROL);
const conAlgo = (max: number) => texto(max).regex(/\S/);

// Date.parse convierte el 31 de febrero en 3 de marzo.
const existe = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`).getUTCDate() === Number(s.slice(8, 10));
const manana = () => new Date(Date.parse(`${hoy()}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
const fechaDia = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/).refine(existe, 'fecha que no existe');
// Datos mínimos: lo justo para reconocer a la paciente y seguir sus estudios.
export const Paciente = z.object({
  id: id(8),
  folio: texto(60),
  nombre: conAlgo(120),
  apellidoPaterno: conAlgo(120),
  apellidoMaterno: texto(120).optional(),
  // Nadie nació antes de 1900 ni después de mañana (el teléfono puede ir un huso adelante).
  nacimiento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(existe, 'fecha que no existe')
    .refine((s) => s >= '1900-01-01' && s <= manana(), 'nacimiento imposible')
    .meta({ description: 'AAAA-MM-DD, de 1900 a hoy' }).optional(),
  edad: z.number().int().min(0).max(120).optional(),
  edadEn: fechaDia.optional(), // el día en que tenía esa edad; si falta, lo pone el servidor
  comunidad: conAlgo(120),
  municipio: texto(120).optional(),
  consentimiento: texto(60), // fecha ISO en que la paciente aceptó
  creadaPor: texto(120),
  creada: texto(60),
  entidadNacimiento: texto(80).min(1).optional(),
  idExterno: texto(120).min(1).optional(), // cómo la identifica la organización
});
// Así se llamaba `idExterno`, y así lo manda la app ya instalada, que no usa `protocolo`.
const NombreAnterior = { idEira: Paciente.shape.idExterno };
/** Lo que mandó la app instalada, con el nombre de hoy. */
export const conNombreDeHoy = <T extends { idEira?: string; idExterno?: string }>({ idEira, ...resto }: T) =>
  (idEira === undefined || resto.idExterno !== undefined ? resto : { ...resto, idExterno: idEira }) as Omit<T, 'idEira'>;
// Date.parse también acepta «2026».
const FECHA_ISO = '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])(T([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d(\\.\\d+)?)?(Z|[+-]([01]\\d|2[0-3]):[0-5]\\d))?$';
const fechaISO = z.string().refine((s) => new RegExp(FECHA_ISO).test(s) && existe(s), 'fecha ISO inválida')
  .meta({ pattern: FECHA_ISO, description: 'ISO 8601: AAAA-MM-DD, con hora y zona si las hay' });
export const Estudio = z.object({
  id: Id,
  pacienteId: Id,
  tipo: z.enum(['mastografia', 'ultrasonido', 'papanicolaou', 'exploracion']),
  fecha: fechaISO, // el plazo de un resultado anormal se cuenta desde esta fecha
  resultado: z.enum(['pendiente', 'normal', 'anormal']).default('pendiente'),
  nota: z.string().max(500).optional(),
  registradoPor: conAlgo(120),
  // Reto 1: opcionales. clasificacion es texto libre («BI-RADS 4», «Bethesda: LSIL»).
  visitaId: Id.optional(),
  clasificacion: z.string().max(100).optional(),
  conducta: z.enum(['rutina-1-anio', 'mastografia-tamizaje', 'imagen-complementaria', 'evaluacion-6-meses', 'referencia']).optional(),
  // Brigada: en qué paso va el estudio. Si no viene, se deduce (ver etapaDe).
  etapa: z.enum(['tomado', 'en-laboratorio', 'interpretado', 'avisado']).optional(),
});
export const Visita = z.object({
  id: Id,
  pacienteId: Id,
  fecha: fechaISO,
  comunidad: conAlgo(120),
  motivo: z.string().max(200).optional(),
  registradaPor: conAlgo(120),
  // Brigada: entidad federativa de la jornada («Jalisco») y nombre de la jornada.
  estado: z.string().min(1).max(60).optional(),
  jornada: z.string().min(1).max(120).optional(),
});
const coordenada = z.number().min(0).max(1);
const Punto = z.tuple([coordenada, coordenada]).meta({ minItems: 2, maxItems: 2 });
/** Un trazo avanza 0.02 en algún eje, o fue un toque. Se compara con un poco menos, por el redondeo del cliente. */
const avanza = (t: number[][]) => [0, 1].some((eje) => { const v = t.map((p) => p[eje]); return Math.max(...v) - Math.min(...v) >= 0.0199; });
export const Firma = z.strictObject({
  metodo: z.enum(['dedo', 'lapiz', 'mouse']),
  trazos: z.array(z.array(Punto)).min(1).max(200)
    .refine((ts) => ts.some(avanza), 'solo hay toques')
    .refine((ts) => ts.reduce((n, t) => n + t.length, 0) <= 5000, 'más de 5,000 puntos')
    .meta({ contains: { type: 'array', minItems: 2 }, description: 'Hasta 5,000 puntos entre todos los trazos. Al menos un trazo avanza 0.02 en algún eje: un toque no es una firma' }),
});
export const Consentimiento = z.strictObject({
  id: Id,
  pacienteId: Id,
  version: z.string().min(1).max(60),
  huellaTexto: z.string().regex(/^[0-9a-f]{64}$/), // SHA-256 de los párrafos que vio, unidos con un salto de línea
  aceptado: fechaISO,
  registradoPor: conAlgo(120),
  firma: Firma,
});
// Campos de la paciente que se pueden corregir después del alta (no id, folio ni consentimiento).
const Editables = Paciente.pick({
  nombre: true, apellidoPaterno: true, apellidoMaterno: true, nacimiento: true, edad: true, edadEn: true,
  comunidad: true, municipio: true, entidadNacimiento: true, idExterno: true,
}).partial();
// `edadEn` sola le cambiaría la fecha a una edad que nadie volvió a preguntar.
const conAlgunCampo = <T extends z.ZodObject>(campos: T) => campos
  .refine((o) => Object.values(o).some((v) => v !== undefined), 'campos vacío')
  .refine((o) => o.edadEn === undefined || o.edad !== undefined, { path: ['edadEn'], error: 'edadEn va con edad' })
  .meta({ anyOf: Object.keys(campos.shape).map((campo) => ({ required: [campo] })), dependentRequired: { edadEn: ['edad'] } });
export const CamposEditables = conAlgunCampo(Editables);
// Solo se compara: aquí no se exige que valga. Lo que se veía pudo ser justo el error que se corrige.
const Visto = z.strictObject(Object.fromEntries(Object.keys(Editables.shape).map((k) => [k, (k === 'edad' ? z.number() : z.string()).nullable().optional()])));
export const Actualizacion = z.object({
  pacienteId: Id,
  campos: CamposEditables,
  versionBase: z.number().int().min(1),
  // Lo que decía el teléfono en esos campos antes de corregir. Tras restaurar un respaldo, la misma versión puede ser otra historia.
  visto: Visto.optional(),
  autor: conAlgo(120),
});
// La llave solo va de sufijo en `sync:envio:<llave>`; el seed la manda con «:».
const Llave = texto(200);
export const Evento = z.discriminatedUnion('tipo', [
  z.object({ llave: Llave, tipo: z.literal('alta'), paciente: Paciente.extend(NombreAnterior) }),
  z.object({ llave: Llave, tipo: z.literal('estudio'), estudio: Estudio }),
  z.object({ llave: Llave, tipo: z.literal('visita'), visita: Visita }),
  z.object({ llave: Llave, tipo: z.literal('actualizacion'), actualizacion: Actualizacion.extend({ campos: conAlgunCampo(Editables.extend(NombreAnterior)) }) }),
]);
export const Sync = z.object({ dispositivo: texto(120), eventos: z.array(Evento).max(500) });

// Protocolo 1: cada evento se valida aparte, y un campo que no se conoce se rechaza en vez de perderse.
export const PROTOCOLO = 1;
/** `epoca`: la base que el teléfono conoce. Si ya es otra, no se aplica nada. */
export const SyncV1 = z.object({ protocolo: z.literal(PROTOCOLO), dispositivo: texto(120), epoca: z.string().min(1).optional(), eventos: z.array(z.unknown()).max(500) });
// La app instalada los manda como texto libre. Aquí no hay expediente sin fecha en que aceptó ni sin quién lo capturó.
const PacienteV1 = Paciente.extend({ consentimiento: fechaISO, creada: fechaISO, creadaPor: conAlgo(120) }).strict();
// El plazo de un resultado anormal se cuenta desde esta fecha.
const EstudioV1 = Estudio.strict();
export const EventoV1 = z.discriminatedUnion('tipo', [
  z.strictObject({ llave: Llave.min(1), tipo: z.literal('alta'), paciente: PacienteV1 }),
  z.strictObject({ llave: Llave.min(1), tipo: z.literal('estudio'), estudio: EstudioV1 }),
  z.strictObject({ llave: Llave.min(1), tipo: z.literal('visita'), visita: Visita.strict() }),
  z.strictObject({ llave: Llave.min(1), tipo: z.literal('consentimiento'), consentimiento: Consentimiento }),
  z.strictObject({
    llave: Llave.min(1), tipo: z.literal('actualizacion'),
    actualizacion: Actualizacion.extend({ campos: conAlgunCampo(Editables.strict()) }).strict(),
  }),
]);
/** El lote como lo tiene que mandar un cliente: de aquí sale contrato/sync-v1.schema.json. */
export const LoteV1 = SyncV1.extend({ eventos: z.array(EventoV1).max(500) });
/** Qué estuvo mal, sin el valor: puede ser un dato de la paciente. */
export function motivoDe(error: z.ZodError): string {
  const [i] = error.issues;
  return i?.code === 'unrecognized_keys' ? `campo-desconocido:${i.keys[0]}` : `dato-invalido:${i?.path.join('.') || 'evento'}`;
}
