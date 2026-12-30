// Lo común a todas las pruebas: el vigía de errores, la API con la sesión de cada cuenta y datos ficticios propios.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test as base, expect, type APIRequestContext, type Page } from '@playwright/test';
import { CONTRASENA, RUTA_TOKENS, type Login } from './cuentas';

export { expect };
export const MSJ_ROL = 'Este panel es para coordinación y patología. Enfermería y medicina usan la app del teléfono.';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Api = {
  get(ruta: string): Promise<{ status: number; datos: Json }>;
  post(ruta: string, cuerpo?: unknown): Promise<{ status: number; datos: Json }>;
  borrar(ruta: string): Promise<{ status: number; datos: Json }>;
};

function apiCon(request: APIRequestContext, token: string): Api {
  const headers = { authorization: `Bearer ${token}` };
  const leer = async (res: Awaited<ReturnType<APIRequestContext['get']>>) => ({ status: res.status(), datos: await res.json().catch(() => null) });
  return {
    get: async (ruta) => leer(await request.get(`/api${ruta}`, { headers })),
    post: async (ruta, cuerpo) => leer(await request.post(`/api${ruta}`, { headers, data: cuerpo ?? {} })),
    borrar: async (ruta) => leer(await request.delete(`/api${ruta}`, { headers })),
  };
}

type Apoyos = {
  /** La API con la sesión de una de las cuatro cuentas. */
  api: (login: Login) => Api;
  /** Lo que el vigía vio y la prueba esperaba: se le quita antes de revisar. */
  vigia: { errores: string[] };
};

export const test = base.extend<Apoyos>({
  api: async ({ request }, usar) => {
    const tokens = JSON.parse(readFileSync(RUTA_TOKENS, 'utf8')) as Record<string, string>;
    await usar((login) => apiCon(request, tokens[login]));
  },
  // Toda prueba falla si la página tiró un error de consola, una excepción o recibió un 5xx.
  vigia: [async ({ page }, usar) => {
    const errores: string[] = [];
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      // Un 4xx esperado (contraseña mala, sin permiso) deja esta línea en la consola; los 5xx se cuentan abajo.
      if (/^Failed to load resource/.test(m.text())) return;
      errores.push(`consola: ${m.text()}`);
    });
    page.on('pageerror', (e) => errores.push(`excepción: ${e.message}`));
    page.on('response', (r) => { if (r.status() >= 500) errores.push(`${r.status()} en ${r.request().method()} ${r.url()}`); });
    await usar({ errores });
    expect(errores, 'errores de consola, excepciones o respuestas 5xx').toEqual([]);
  }, { auto: true }],
});

/** La animación de arranque tapa la pantalla alrededor de un segundo: se espera a que se quite. */
export async function sinArranque(page: Page) {
  await expect(page.locator('.arranque')).toHaveCount(0, { timeout: 8_000 });
}

/** Abre el panel en una vista, ya con sesión, y espera su título. */
export async function abrir(page: Page, ruta: string, titulo?: string | RegExp) {
  await page.goto(`/panel/#/${ruta}`);
  await sinArranque(page);
  if (titulo) await expect(page.locator('#vista h1')).toHaveText(titulo);
}

/** Vuelve a pintar una vista sin recargar la página (el panel navega por hash). */
export async function irA(page: Page, ruta: string, titulo?: string | RegExp) {
  await page.evaluate((r) => {
    if (location.hash === `#/${r}`) window.dispatchEvent(new HashChangeEvent('hashchange'));
    else location.hash = `#/${r}`;
  }, ruta);
  if (titulo) await expect(page.locator('#vista h1')).toHaveText(titulo);
}

/** Entra escribiendo usuario y contraseña en la pantalla de entrada. */
export async function entrarPorPantalla(page: Page, login: string, contrasena = CONTRASENA) {
  await page.goto('/panel/');
  await sinArranque(page);
  await expect(page.locator('#vista h1')).toHaveText('Entrar');
  await page.locator('input[name="usuario"]').fill(login);
  await page.locator('input[name="contrasena"]').fill(contrasena);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

const letras = () => Array.from(randomUUID().replace(/-/g, '').slice(0, 8), (c) => 'abcdefghijklmnop'[parseInt(c, 16)]).join('');

export type Ficticia = { id: string; folio: string; nombre: string; apellidoPaterno: string; completo: string; comunidad: string; estudioId: string };

/**
 * Da de alta una paciente inventada con un estudio, como lo haría un teléfono al sincronizar. Cada prueba que cambia
 * algo usa la suya: así no depende del orden ni de lo que hizo la prueba anterior en el otro tamaño de pantalla.
 */
export async function sembrar(api: Api, estudio: 'anormal' | 'papanicolaou', comunidad = 'San Martín Peras'): Promise<Ficticia> {
  const id = randomUUID(), estudioId = randomUUID(), visitaId = randomUUID(), sufijo = letras();
  const ahora = new Date(), hoy = ahora.toISOString().slice(0, 10);
  const p = {
    id, folio: `E2E-${sufijo.slice(0, 5).toUpperCase()}`, nombre: 'Ficticia', apellidoPaterno: `Prueba${sufijo}`,
    nacimiento: '1970-01-15', comunidad, municipio: `${comunidad}, Oaxaca`,
    consentimiento: ahora.toISOString(), creadaPor: 'Prueba e2e', creada: ahora.toISOString(),
  };
  const eventos = [
    { llave: `e2e:alta:${id}`, tipo: 'alta', paciente: p },
    { llave: `e2e:visita:${visitaId}`, tipo: 'visita', visita: { id: visitaId, pacienteId: id, fecha: ahora.toISOString(), comunidad, motivo: 'prueba e2e', registradaPor: 'Prueba e2e', estado: 'Oaxaca' } },
    {
      llave: `e2e:estudio:${estudioId}`, tipo: 'estudio',
      estudio: estudio === 'anormal'
        ? { id: estudioId, pacienteId: id, visitaId, tipo: 'mastografia', fecha: hoy, resultado: 'anormal', clasificacion: 'BI-RADS 4', conducta: 'referencia', registradoPor: 'Prueba e2e' }
        : { id: estudioId, pacienteId: id, visitaId, tipo: 'papanicolaou', fecha: hoy, resultado: 'pendiente', etapa: 'en-laboratorio', registradoPor: 'Prueba e2e' },
    },
  ];
  const r = await api.post('/sync', { dispositivo: 'e2e-panel', eventos });
  expect(r.status, JSON.stringify(r.datos)).toBe(200);
  expect(r.datos.aplicados).toBe(3);
  return { id, folio: p.folio, nombre: p.nombre, apellidoPaterno: p.apellidoPaterno, completo: `${p.nombre} ${p.apellidoPaterno}`, comunidad, estudioId };
}

/** Un día de aquí a `dias`, en AAAA-MM-DD y hora local, como lo escribe un campo de fecha. */
export function diaEn(dias: number) {
  const d = new Date(Date.now() + dias * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** La lista que trae una respuesta, venga sola o dentro de un objeto. */
export function lista(datos: Json): Json[] {
  if (Array.isArray(datos)) return datos;
  const dentro = datos && typeof datos === 'object' ? Object.values(datos).find(Array.isArray) : null;
  return (dentro as Json[] | null) ?? [];
}
