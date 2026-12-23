// Lo que cambia de una organización a otra. Un despliegue atiende a una sola; el archivo lo dice
// ORGANIZACION (por defecto panel/organizaciones/eira.json). Si está mal, la API no arranca.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const Texto = z.strictObject({ version: z.string().min(1).max(60), titulo: z.string().min(1), parrafos: z.array(z.string().min(1)).min(1), ficticio: z.boolean() });
const Organizacion = z.strictObject({
  nombre: z.string().min(1).max(60),
  nombreLegal: z.string().min(1).max(120).optional(),
  // Del mismo sitio o incrustado: la política del panel no deja cargar imágenes de otro lado.
  logo: z.string().regex(/^(\/(?!\/)|data:image\/)/, 'tiene que ser una ruta de este sitio o data:image/…').optional(),
  estados: z.array(z.string().min(1).max(60)).min(1).max(32),
  // El texto vigente y los que se usaron antes: un teléfono sin señal puede traer firmas de uno anterior.
  consentimiento: Texto.optional(),
  consentimientosAnteriores: z.array(Texto).optional(),
});
export type Organizacion = z.infer<typeof Organizacion>;

/** Si ese texto es de esta organización: la misma versión y los mismos párrafos. */
export const esTextoDe = (o: Organizacion, version: string, huella: string) => [o.consentimiento, ...(o.consentimientosAnteriores ?? [])]
  .some((t) => t?.version === version && createHash('sha256').update(t.parrafos.join('\n')).digest('hex') === huella);

const POR_DEFECTO = resolve(dirname(fileURLToPath(import.meta.url)), '../../panel/organizaciones/eira.json');

export function leerOrganizacion(ruta = process.env.ORGANIZACION || POR_DEFECTO): Organizacion {
  try {
    return Organizacion.parse(JSON.parse(readFileSync(ruta, 'utf8')));
  } catch (e) {
    throw new Error(`ORGANIZACION (${ruta}) no sirve: ${e instanceof z.ZodError ? z.prettifyError(e) : (e as Error).message}`);
  }
}
