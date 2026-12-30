// Las cuatro cuentas de la demo (api/scripts/usuario.ts). La contraseña es pública y solo existe con datos ficticios.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONTRASENA = 'demo-rosa-2026';
export const CUENTAS = {
  enfermera: { rol: 'enfermeria', nombre: 'Rocío Hernández' },
  medico: { rol: 'medico', nombre: 'Martín Cruz' },
  coordinacion: { rol: 'coordinacion', nombre: 'Ana López' },
  patologia: { rol: 'patologia', nombre: 'Patricia Ruiz' },
} as const;
export type Login = keyof typeof CUENTAS;

export const CARPETA_SESIONES = resolve(dirname(fileURLToPath(import.meta.url)), '.auth');
export const rutaSesion = (login: string) => resolve(CARPETA_SESIONES, `${login}.json`);
export const RUTA_TOKENS = resolve(CARPETA_SESIONES, 'tokens.json');
