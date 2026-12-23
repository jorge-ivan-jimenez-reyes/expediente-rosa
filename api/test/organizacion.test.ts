// Otra organización cambia nombre, logo y estados con un archivo, sin tocar código.
import { it, expect, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CARPETA = fileURLToPath(new URL('../../panel/organizaciones/', import.meta.url));
process.env.VALKEY_URL = new URL('/2', process.env.VALKEY_URL_TEST ?? 'redis://localhost:6379').href; // no escribe nada
process.env.ORGANIZACION = join(CARPETA, 'ejemplo.json');
const { default: raiz, cerrar } = await import('../src/index');
const { leerOrganizacion } = await import('../src/organizacion');
afterAll(cerrar);

const archivo = (o: unknown) => { const f = join(mkdtempSync(join(tmpdir(), 'org-')), 'o.json'); writeFileSync(f, typeof o === 'string' ? o : JSON.stringify(o)); return f; };
const buena = { nombre: 'Fundación X', estados: ['Puebla'] };

it('la pantalla de entrada la puede leer sin sesión', async () => {
  const r = await raiz.request('/api/organizacion');
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ nombre: 'Fundación Ejemplo', estados: ['Chiapas', 'Puebla'] });
});

it('todas las que vienen en el repo son válidas', () => {
  for (const f of readdirSync(CARPETA).filter((x) => x.endsWith('.json'))) expect(leerOrganizacion(join(CARPETA, f)).nombre).toBeTruthy();
});

it.each([
  ['no existe', '/no/existe.json'],
  ['no es JSON', archivo('{')],
  ['sin nombre', archivo({ estados: ['Puebla'] })],
  ['sin estados', archivo({ ...buena, estados: [] })],
  ['un campo mal escrito', archivo({ ...buena, nombreLgal: 'X' })],
  ['un logo de otro sitio, que el panel no cargaría', archivo({ ...buena, logo: 'https://ejemplo.org/logo.png' })],
  ['un logo de otro sitio, sin protocolo', archivo({ ...buena, logo: '//ejemplo.org/logo.png' })],
])('no arranca con un archivo malo: %s', (_, ruta) => {
  expect(() => leerOrganizacion(ruta)).toThrow('ORGANIZACION');
});

it('acepta un logo propio o incrustado', () => {
  for (const logo of ['/panel/eira-logo.png', 'data:image/png;base64,AAAA']) expect(leerOrganizacion(archivo({ ...buena, logo })).logo).toBe(logo);
});

it('el panel no trae escrita a ninguna organización', () => {
  const panel = ['app.js', 'index.html'].map((f) => readFileSync(new URL(`../../panel/${f}`, import.meta.url), 'utf8')).join('\n');
  // `idEira` es el nombre del campo en el contrato con los teléfonos; no se ve en pantalla.
  expect(panel.replaceAll('demo-eira-2026', '').replaceAll('idEira', '')).not.toMatch(/eira|movimiento rosa|jalisco|oaxaca|guerrero/i);
});
