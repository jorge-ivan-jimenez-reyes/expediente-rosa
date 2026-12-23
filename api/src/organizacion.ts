// Todo lo que cambia de una organización a otra sale de un archivo: identidad, etiquetas, formulario,
// consentimiento y plazos. Un despliegue atiende a una sola. ORGANIZACION dice cuál: el nombre de un
// archivo de panel/organizaciones, sin .json, o una ruta. Sin ella se usa una de ejemplo.
// Si el archivo está mal, la API no arranca: es peor atender con el consentimiento o los plazos de otra.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { Estudio } from './esquemas';

const texto = (max: number) => z.string().min(1).max(max).refine((s) => s === s.trim() && !/[\r\n]/.test(s), 'sin espacios en las orillas ni saltos de línea');
const version = z.string().regex(/^[\w.-]{1,40}$/, 'solo letras, números, punto y guion');

// --- Colores: el primario se usa como fondo de botón y como texto, también sobre su tono suave.
const Color = z.string().regex(/^#[0-9a-f]{6}$/i, 'tiene que ser #RRGGBB');
const canales = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const luz = (rgb: number[]) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((suma, v, i) => suma + v * [0.2126, 0.7152, 0.0722][i], 0);
const contraste = (a: number[], b: number[]) => { const [x, y] = [luz(a), luz(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const SUAVE = 0.12; // el mismo de `--rosa-suave` en panel/estilos.css
const Colores = z.strictObject({ primario: Color, sobrePrimario: Color })
  .refine((c) => contraste(canales(c.primario), canales(c.sobrePrimario)) >= 4.5, 'sobrePrimario no se lee encima de primario: hace falta contraste de 4.5')
  .refine((c) => contraste(canales(c.primario), canales(c.primario).map((v) => v * SUAVE + 255 * (1 - SUAVE))) >= 4.5, 'primario es muy claro para usarse como texto: hace falta contraste de 4.5');

// Un texto que alguien ya firmó no se edita: se publica otra versión y el anterior pasa a `consentimientosAnteriores`.
const Consentimiento = z.strictObject({
  version, titulo: texto(120), parrafos: z.array(texto(2000)).min(1).max(40),
  ficticio: z.boolean(), // true = texto de prueba, no lo revisó nadie
});

const Campo = z.enum(['oculto', 'opcional', 'obligatorio']);

// Los plazos son clínicos: los fija y los firma un médico de la organización, no quien programa.
const Reglas = z.strictObject({
  version,
  validadas: z.boolean(),
  validacion: z.strictObject({ medico: texto(120), cedula: texto(20), fecha: z.iso.date() }).optional(),
  plazos: z.strictObject({ prioritarioDias: z.number().int().min(1).max(365), controlMeses: z.number().int().min(1).max(24) }),
}).refine((r) => r.validadas === !!r.validacion, 'validadas: true va con validacion { medico, cedula, fecha }, y sin ella es false');

const Organizacion = z.strictObject({
  nombre: texto(60),
  nombreLegal: texto(120).optional(),
  // Del mismo sitio o incrustado: la política del panel no deja cargar imágenes de otro lado.
  logo: z.string().regex(/^(\/(?!\/)|data:image\/)/, 'tiene que ser una ruta de este sitio o data:image/…').optional(),
  colores: Colores.optional(),
  estados: z.array(texto(60)).min(1).max(32),
  etiquetas: z.strictObject({ idExterno: texto(40) }),
  consentimiento: Consentimiento,
  consentimientosAnteriores: z.array(Consentimiento).max(100),
  formulario: z.strictObject({ municipio: Campo, entidadNacimiento: Campo, idExterno: Campo }),
  estudios: z.array(Estudio.shape.tipo).min(1),
  reglas: Reglas,
}).refine((o) => new Set(o.estudios).size === o.estudios.length, { path: ['estudios'], error: 'hay un tipo repetido' })
  .refine((o) => new Set(textosDe(o).map((c) => c.version)).size === o.consentimientosAnteriores.length + 1, { path: ['consentimientosAnteriores'], error: 'dos textos distintos no pueden tener la misma versión' });
export type Organizacion = z.infer<typeof Organizacion>;

type Textos = { consentimiento: z.infer<typeof Consentimiento>; consentimientosAnteriores: z.infer<typeof Consentimiento>[] };
function textosDe(o: Textos) { return [o.consentimiento, ...o.consentimientosAnteriores]; }

const CARPETA = resolve(dirname(fileURLToPath(import.meta.url)), '../../panel/organizaciones');

export function leerOrganizacion(cual = process.env.ORGANIZACION || 'ejemplo'): Organizacion {
  const ruta = /^[\w-]+$/.test(cual) ? resolve(CARPETA, `${cual}.json`) : cual;
  try {
    return Organizacion.parse(JSON.parse(readFileSync(ruta, 'utf8')));
  } catch (e) {
    throw new Error(`ORGANIZACION (${ruta}) no sirve: ${e instanceof z.ZodError ? z.prettifyError(e) : (e as Error).message}`);
  }
}

/** Lo que contesta GET /organizacion, que se lee sin sesión: sin los textos anteriores, los plazos ni quién los firmó. */
export function publica({ consentimientosAnteriores: _, reglas, ...o }: Organizacion) {
  return { ...o, reglas: { version: reglas.version, validadas: reglas.validadas } };
}

/** sha256 en hex de los párrafos unidos con un salto de línea. */
export const huellaTexto = (parrafos: string[]) => createHash('sha256').update(parrafos.join('\n')).digest('hex');
/** El texto que alguien firmó, vigente o anterior. null si la versión o la huella no son de esta organización. */
export const textoFirmado = (o: Textos, version: string, huella: string) =>
  textosDe(o).find((c) => c.version === version && huellaTexto(c.parrafos) === huella) ?? null;

/** Lo que falta para usarla con pacientes de verdad. Se dice al arrancar. */
export function pendientesDe(o: Organizacion): string[] {
  return [
    ...(o.reglas.validadas ? [] : [`las reglas clínicas (versión ${o.reglas.version}) no están validadas por un médico de ${o.nombre}`]),
    ...(o.consentimiento.ficticio ? [`el consentimiento (versión ${o.consentimiento.version}) es un texto ficticio, de prueba`] : []),
  ];
}
