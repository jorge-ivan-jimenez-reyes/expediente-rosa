// Patología: su única pantalla es «Por interpretar». Captura la clasificación Bethesda y firma el resultado.
import { test, expect, abrir, entrarPorPantalla, sembrar, irA, lista } from '../apoyo';
import { rutaSesion } from '../cuentas';

const BETHESDA = ['Negativa', 'ASC-US', 'ASC-H', 'LSIL', 'HSIL', 'AGC', 'Carcinoma'];

test.describe('patología', () => {
  test('entra por la pantalla, llega a «Por interpretar» y sale', async ({ page }) => {
    await entrarPorPantalla(page, 'patologia');
    await expect(page.locator('#vista h1')).toHaveText('Por interpretar');
    await expect(page.locator('#barra .usuario')).toContainText('Patricia Ruiz');
    await expect(page.locator('#barra .usuario')).toContainText('Patología');
    expect(await (await page.request.get('/api/sesion')).json()).toMatchObject({ login: 'patologia', rol: 'patologia' });
    await page.locator('#barra').getByRole('button', { name: 'Salir' }).click();
    await expect(page.locator('#vista h1')).toHaveText('Entrar');
    expect((await page.request.get('/api/sesion')).status()).toBe(401);
  });

  test.describe('con sesión', () => {
    test.use({ storageState: rutaSesion('patologia') });

    test('solo tiene su sección: lo de coordinación no se abre ni en pantalla ni en la API', async ({ page, api }) => {
      await abrir(page, 'patologia', 'Por interpretar');
      await expect(page.locator('#barra nav a')).toHaveCount(1);
      await expect(page.locator('#barra nav a')).toHaveAttribute('data-vista', 'patologia');
      await expect(page.locator('#reglas')).toBeHidden();
      for (const ajena of ['tablero', 'jornadas', 'seguimiento', 'conflictos', 'bitacora', 'asistente']) {
        await irA(page, ajena);
        await expect(page).toHaveURL(/#\/patologia$/);
        await expect(page.locator('#vista h1')).toHaveText('Por interpretar');
      }
      await page.locator('#barra a.marca').click();
      await expect(page.locator('#vista h1')).toHaveText('Por interpretar');
      const pato = api('patologia');
      for (const ruta of ['/resumen', '/bitacora', '/conflictos', '/seguimiento', '/pacientes']) {
        expect((await pato.get(ruta)).status, ruta).toBe(403);
      }
      expect((await pato.post('/jornadas', { comunidad: 'Ficticia', estado: 'Oaxaca', fecha: '2030-01-01' })).status).toBe(403);
      expect((await pato.get('/patologia')).status).toBe(200);
    });

    test('cada clasificación dice qué resultado da, y sin clasificación no se guarda', async ({ page, api }) => {
      const p = await sembrar(api('coordinacion'), 'papanicolaou');
      await abrir(page, 'patologia', 'Por interpretar');
      await page.locator('#vista button.muestra', { hasText: p.folio }).click();
      await expect(page.locator('#vista .detalle-form')).toBeVisible();
      await expect(page.locator('#vista h2', { hasText: p.completo })).toBeVisible();
      const guardar = page.getByRole('button', { name: 'Guardar interpretación' });
      await expect(guardar).toBeDisabled();
      await expect(page.locator('#vista .detalle-form .falta')).toHaveText('Falta: clasificación');
      await expect(page.locator('#resultado')).toHaveText('El resultado sale de la clasificación.');
      await expect(page.locator('#vista .firma')).toContainText('Patricia Ruiz');
      for (const b of BETHESDA) {
        await page.locator(`label[for="b-${b}"]`).click();
        await expect(page.locator(`#b-${b}`)).toBeChecked();
        await expect(page.locator('#resultado')).not.toHaveText('El resultado sale de la clasificación.');
        await expect(guardar).toBeEnabled();
      }
      // Nada se guardó: la muestra sigue pendiente.
      expect(lista((await api('patologia').get('/patologia')).datos).some((m) => m.estudio?.id === p.estudioId)).toBe(true);
    });

    test('guarda una interpretación normal: sale de la lista y queda en el expediente', async ({ page, api }) => {
      const p = await sembrar(api('coordinacion'), 'papanicolaou');
      await abrir(page, 'patologia', 'Por interpretar');
      const muestra = page.locator(`#vista li[data-id="${p.estudioId}"]`);
      await muestra.locator('button.muestra').click();
      await page.locator('label[for="b-Negativa"]').click();
      await page.locator('textarea[name="nota"]').fill('Muestra adecuada, nota de prueba.');
      await page.getByRole('button', { name: 'Guardar interpretación' }).click();
      await expect(page.locator('#avisos')).toContainText(`${p.folio} guardada como normal.`);
      await expect(muestra).toHaveCount(0);
      const ficha = (await api('coordinacion').get(`/pacientes/${p.id}`)).datos;
      expect(ficha.estudios.find((e: { id: string }) => e.id === p.estudioId)).toMatchObject({ resultado: 'normal', clasificacion: 'Negativa' });
      expect(lista((await api('patologia').get('/patologia')).datos).some((m) => m.estudio?.id === p.estudioId)).toBe(false);
    });

    test('guarda una interpretación anormal: entra al seguimiento de coordinación', async ({ page, api }) => {
      const p = await sembrar(api('coordinacion'), 'papanicolaou');
      await abrir(page, 'patologia', 'Por interpretar');
      const muestra = page.locator(`#vista li[data-id="${p.estudioId}"]`);
      await muestra.locator('button.muestra').click();
      await page.locator('label[for="b-HSIL"]').click();
      await page.getByRole('button', { name: 'Guardar interpretación' }).click();
      await expect(page.locator('#avisos')).toContainText(`${p.folio} guardada como anormal (HSIL).`);
      await expect(muestra).toHaveCount(0);
      const ficha = (await api('coordinacion').get(`/pacientes/${p.id}`)).datos;
      expect(ficha.estudios.find((e: { id: string }) => e.id === p.estudioId)).toMatchObject({ resultado: 'anormal', clasificacion: 'HSIL' });
      expect(lista((await api('coordinacion').get('/seguimiento')).datos).some((f) => f.estudioId === p.estudioId)).toBe(true);
    });
  });
});
