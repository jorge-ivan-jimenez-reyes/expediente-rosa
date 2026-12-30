// Antes de todo: entra una vez con cada cuenta de la demo y guarda la sesión, para no repetir la entrada en cada prueba.
import { mkdirSync, writeFileSync } from 'node:fs';
import { request, type FullConfig } from '@playwright/test';
import { CUENTAS, CONTRASENA, rutaSesion, RUTA_TOKENS, CARPETA_SESIONES } from './cuentas';

export default async function preparar(config: FullConfig) {
  const baseURL = config.projects[0].use.baseURL!;
  mkdirSync(CARPETA_SESIONES, { recursive: true });
  const tokens: Record<string, string> = {};
  for (const login of Object.keys(CUENTAS)) {
    const ctx = await request.newContext({ baseURL });
    const res = await ctx.post('/api/sesion', { data: { usuario: login, contrasena: CONTRASENA } });
    if (!res.ok()) throw new Error(`No se pudo entrar como ${login} (${res.status()}): ${await res.text()}. ¿Corriste scripts/e2e-local.sh?`);
    tokens[login] = (await res.json()).token;
    await ctx.storageState({ path: rutaSesion(login) });
    await ctx.dispose();
  }
  writeFileSync(RUTA_TOKENS, JSON.stringify(tokens));
}
