// Lo que cambia de una organización a otra. Un despliegue atiende a una sola; el archivo lo dice
// ORGANIZACION (por defecto panel/organizaciones/eira.json). Si está mal, la API no arranca.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const Organizacion = z.strictObject({
  nombre: z.string().min(1).max(60),
  nombreLegal: z.string().min(1).max(120).optional(),
  // Del mismo sitio o incrustado: la política del panel no deja cargar imágenes de otro lado.
  logo: z.string().regex(/^(\/(?!\/)|data:image\/)/, 'tiene que ser una ruta de este sitio o data:image/…').optional(),
  estados: z.array(z.string().min(1).max(60)).min(1).max(32),
});
export type Organizacion = z.infer<typeof Organizacion>;

const POR_DEFECTO = resolve(dirname(fileURLToPath(import.meta.url)), '../../panel/organizaciones/eira.json');

export function leerOrganizacion(ruta = process.env.ORGANIZACION || POR_DEFECTO): Organizacion {
  try {
    return Organizacion.parse(JSON.parse(readFileSync(ruta, 'utf8')));
  } catch (e) {
    throw new Error(`ORGANIZACION (${ruta}) no sirve: ${e instanceof z.ZodError ? z.prettifyError(e) : (e as Error).message}`);
  }
}
