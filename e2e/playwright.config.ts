import { defineConfig } from '@playwright/test';

// El ambiente (API, Valkey y datos ficticios) lo levanta scripts/e2e-local.sh; aquí solo se le apunta.
const base = process.env.E2E_URL ?? 'http://localhost:8787';

// Estas pruebas escriben (sync, jornadas, interpretaciones): solo se permiten contra un ambiente local y efímero.
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname)) {
  throw new Error(`E2E_URL debe apuntar a localhost; se recibió ${new URL(base).hostname}`);
}

export default defineConfig({
  testDir: 'pruebas',
  globalSetup: './preparar.ts',
  // Todas las pruebas comparten una sola base: van de una en una y sin reintentos, para que una falla se vea tal cual
  // y para no pasar el límite de entradas por origen de la API.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: process.env.CI
    ? [['github'], ['list'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: base,
    locale: 'es-MX',
    timezoneId: 'America/Mexico_City',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 10_000,
  },
  projects: [
    { name: 'escritorio', use: { browserName: 'chromium', viewport: { width: 1440, height: 900 } } },
    { name: 'celular', use: { browserName: 'chromium', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } },
  ],
});
