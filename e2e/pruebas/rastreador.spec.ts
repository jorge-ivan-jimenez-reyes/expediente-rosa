// Rastreador: en cada pantalla busca todo control visible y lo acciona, sin saber qué hace. Caza el control nuevo que
// nadie cubrió: si al tocarlo hay error de consola, excepción o un 5xx, el vigía de apoyo.ts tumba la prueba.
import { type Page } from '@playwright/test';
import { test, expect, abrir, irA, sinArranque } from '../apoyo';
import { rutaSesion } from '../cuentas';

const CONTROLES = ':is(a[href], button, select, summary, textarea, input:not([type="hidden"]), [role="button"])';
const DONDE = `#barra ${CONTROLES}, #vista ${CONTROLES}`;
// Lo que cambia datos o cierra la sesión no se toca aquí: tiene su prueba propia con datos sembrados.
const NO_TOCAR = /^(Salir|Sí\b|Marcar |Guardar|Entrar$)/;
const TOPE = 45;

type Control = { i: number; etiqueta: string; clase: string; visible: boolean; fuera: boolean };

const leer = (page: Page) => page.locator(DONDE).evaluateAll((els) => els.map((el, i): Control => {
  const e = el as HTMLElement & { disabled?: boolean; type?: string; name?: string; href?: string; target?: string };
  const caja = e.getBoundingClientRect();
  const etiqueta = (e.getAttribute('aria-label') || e.innerText || e.name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const clase = e.tagName === 'INPUT' ? `input:${e.type}` : e.tagName.toLowerCase();
  const fuera = e.tagName === 'A' && (e.target === '_blank' || new URL(e.href!, location.href).origin !== location.origin);
  return { i, etiqueta, clase, visible: caja.width > 0 && caja.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.disabled, fuera };
}));

/** Espera a que la pantalla deje de cambiar: las listas llegan después del título. */
async function quieta(page: Page): Promise<Control[]> {
  let antes = '';
  for (let vuelta = 0; vuelta < 20; vuelta++) {
    const ahora = await leer(page);
    const firma = JSON.stringify(ahora);
    if (firma === antes) return ahora;
    antes = firma;
    await page.waitForTimeout(200);
  }
  return leer(page);
}

async function accionar(page: Page, c: Control): Promise<string> {
  const el = page.locator(DONDE).nth(c.i);
  if (c.clase === 'select') {
    const opciones = await el.locator('option').count();
    await el.selectOption({ index: opciones - 1 });
  } else if (c.clase === 'input:radio' || c.clase === 'input:checkbox') await el.check({ force: true });
  else if (c.clase === 'input:date') await el.fill('2031-01-15');
  else if (c.clase.startsWith('input:') || c.clase === 'textarea') await el.fill('prueba');
  else {
    // Si otra cosa lo tapa (una fila vecina, el encabezado fijo en celular), se acciona igual y queda anotado.
    try { await el.click({ timeout: 4_000 }); } catch { await el.evaluate((e) => (e as HTMLElement).click()); return 'tapado'; }
  }
  return '';
}

async function rastrear(page: Page, ruta: string | null, titulo: string | RegExp) {
  const volver = async () => {
    if (ruta === null) { await page.goto('/panel/'); await sinArranque(page); }
    else {
      // Un cajón o un diálogo abierto tapa lo demás.
      if (await page.locator('dialog[open]').count()) await page.keyboard.press('Escape');
      await irA(page, ruta, titulo);
    }
    return quieta(page);
  };
  const inicial = await volver();
  const clave = (c: Control) => `${c.clase}|${c.etiqueta}`;
  const tocados: string[] = [], saltados: string[] = [], tapados: string[] = [];
  let actual = inicial;
  for (const c of inicial.slice(0, TOPE * 3)) {
    if (tocados.length >= TOPE) break;
    if (!c.visible) continue;
    if (c.fuera || NO_TOCAR.test(c.etiqueta)) { saltados.push(clave(c)); continue; }
    // Si la pantalla ya no es la del principio (otra vista, un formulario abierto), se vuelve a pintar.
    if (JSON.stringify(actual) !== JSON.stringify(inicial)) actual = await volver();
    const aqui = actual[c.i] && clave(actual[c.i]) === clave(c) && actual[c.i].visible ? actual[c.i] : actual.find((x) => x.visible && clave(x) === clave(c));
    if (!aqui) { saltados.push(`${clave(c)} (ya no está)`); continue; }
    await test.step(`${c.clase} «${c.etiqueta}»`, async () => {
      if (await accionar(page, aqui)) tapados.push(clave(c));
      await page.waitForTimeout(150);
      // Siga donde siga, el panel sigue en pie: con sesión y con una pantalla pintada.
      await expect(page.locator('#vista h1').first()).toBeVisible();
      if (ruta !== null) await expect(page.locator('#barra')).toBeVisible();
    });
    tocados.push(clave(c));
    actual = await quieta(page);
  }
  test.info().annotations.push({ type: 'controles', description: `${tocados.length} accionados, ${saltados.length} sin tocar: ${saltados.join('; ') || 'ninguno'}; tapados: ${tapados.join('; ') || 'ninguno'}` });
  expect(tocados.length, 'la pantalla tiene al menos un control que se pudo accionar').toBeGreaterThan(0);
}

test.describe('rastreador', () => {
  test.setTimeout(150_000);

  test('entrada, sin sesión', async ({ page }) => {
    await rastrear(page, null, 'Entrar');
  });

  test.describe('coordinación', () => {
    test.use({ storageState: rutaSesion('coordinacion') });
    const pantallas: [string, string | RegExp][] = [
      ['tablero', 'Tablero'], ['jornadas', 'Jornadas'], ['seguimiento', 'Seguimiento'], ['conflictos', 'Conflictos'],
      ['bitacora', 'Bitácora'], ['asistente', 'Asistente'], ['patologia', 'Por interpretar'],
      ['expediente?id=06097c1e-57d2-5aee-aa4f-d587cc8dc475', 'Eulalia García Luna'],
    ];
    for (const [ruta, titulo] of pantallas) {
      test(`coordinación · ${ruta.split('?')[0]}`, async ({ page }) => {
        await abrir(page, ruta, titulo);
        await rastrear(page, ruta, titulo);
      });
    }
  });

  test.describe('patología', () => {
    test.use({ storageState: rutaSesion('patologia') });
    test('patología · por interpretar', async ({ page }) => {
      await abrir(page, 'patologia', 'Por interpretar');
      await rastrear(page, 'patologia', 'Por interpretar');
    });
  });
});
