// En producción (NODE_ENV=production) la API no arranca con una configuración insegura.
// Fuera de producción los valores por defecto alcanzan para la demo local.
import { z } from 'zod';

const Produccion = z.object({
  VALKEY_URL: z.string({ error: 'falta' }).refine((u) => {
    // Decodificadas, como las usa el cliente: `%21` es un carácter, no tres.
    try { const { username, password } = new URL(u); return username !== '' && decodeURIComponent(password).length >= 16; } catch { return false; }
  }, 'tiene que traer usuario y una contraseña de 16 caracteres o más: redis://api:<contraseña>@valkey:6379'),
  CLAVE_DATOS: z.string({ error: 'falta: son 32 bytes en base64 (openssl rand -base64 32)' })
    .refine((b) => Buffer.from(b, 'base64').length === 32, 'tiene que ser de 32 bytes en base64 (openssl rand -base64 32)'),
});

/** Lista de problemas, sin los valores: esto termina en un log. */
export function problemasDeConfig(env: NodeJS.ProcessEnv): string[] {
  if (env.NODE_ENV !== 'production') return [];
  const r = Produccion.safeParse(env);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
}
