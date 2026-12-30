// Coordinación: entra al panel y usa todas sus pantallas. Cada prueba que cambia algo siembra su propia paciente ficticia.
import { test, expect, abrir, entrarPorPantalla, sembrar, diaEn, sinArranque, lista } from '../apoyo';
import { rutaSesion } from '../cuentas';

const EULALIA = '06097c1e-57d2-5aee-aa4f-d587cc8dc475';

test.describe('coordinación', () => {
  test.describe('entrada', () => {
    test('entra por la pantalla, ve su nombre y sale', async ({ page }) => {
      await entrarPorPantalla(page, 'coordinacion');
      await expect(page.locator('#vista h1')).toHaveText('Tablero');
      await expect(page.locator('#barra .usuario')).toContainText('Ana López');
      await expect(page.locator('#barra .usuario')).toContainText('Coordinación');
      const sesion = await page.request.get('/api/sesion');
      expect(sesion.status()).toBe(200);
      expect(await sesion.json()).toMatchObject({ login: 'coordinacion', rol: 'coordinacion' });

      await page.locator('#barra').getByRole('button', { name: 'Salir' }).click();
      await expect(page.locator('#vista h1')).toHaveText('Entrar');
      await expect(page.locator('#barra')).toBeHidden();
      expect((await page.request.get('/api/sesion')).status()).toBe(401);
    });

    test('con la contraseña mal escrita no entra y lo dice', async ({ page }) => {
      await entrarPorPantalla(page, 'coordinacion', 'no-es-la-contrasena');
      await expect(page.locator('#vista [role="alert"]')).toHaveText('El usuario o la contraseña no coinciden.');
      await expect(page.locator('#vista h1')).toHaveText('Entrar');
      await expect(page.locator('input[name="contrasena"]')).toHaveValue('');
      expect((await page.request.get('/api/sesion')).status()).toBe(401);
    });

    test('sin sesión, cualquier dirección del panel lleva a la entrada', async ({ page }) => {
      await page.goto('/panel/#/bitacora');
      await sinArranque(page);
      await expect(page.locator('#vista h1')).toHaveText('Entrar');
      await expect(page.locator('#barra')).toBeHidden();
    });
  });

  test.describe('con sesión', () => {
    test.use({ storageState: rutaSesion('coordinacion') });

    test('la barra lleva a cada sección y marca la actual', async ({ page }) => {
      await abrir(page, 'tablero', 'Tablero');
      const secciones: [string, string][] = [
        ['jornadas', 'Jornadas'], ['seguimiento', 'Seguimiento'], ['conflictos', 'Conflictos'],
        ['bitacora', 'Bitácora'], ['asistente', 'Asistente'], ['tablero', 'Tablero'],
      ];
      await expect(page.locator('#barra nav a')).toHaveCount(6);
      for (const [id, titulo] of secciones) {
        const enlace = page.locator(`#barra nav a[data-vista="${id}"]`);
        await enlace.click();
        await expect(page.locator('#vista h1')).toHaveText(titulo);
        await expect(enlace).toHaveAttribute('aria-current', 'page');
        await expect(page).toHaveURL(new RegExp(`#/${id}`));
      }
      await page.locator('#barra nav a[data-vista="asistente"]').click();
      await expect(page.locator('#vista h1')).toHaveText('Asistente');
      await page.locator('#barra a.marca').click();
      await expect(page.locator('#vista h1')).toHaveText('Tablero');
      // La banda de reglas sin validar se le enseña a coordinación mientras la organización no las valide.
      await expect(page.locator('#reglas')).toBeVisible();
    });

    test('tablero: cifras, filtros por estado y comunidad, y atajos', async ({ page, api }) => {
      const resumen = await api('coordinacion').get('/resumen');
      expect(resumen.status).toBe(200);
      await abrir(page, 'tablero', 'Tablero');
      await expect(page.locator('#vista dl.cifras')).toBeVisible();
      await expect(page.locator('#vista .meta').first()).toContainText('Corte:');

      await page.getByLabel('Estado', { exact: true }).selectOption('Oaxaca');
      await expect(page).toHaveURL(/estado=Oaxaca/);
      await expect(page.locator('#vista dl.cifras')).toBeVisible();

      const fila = page.locator('#vista button.enlace-fila', { hasText: 'San Martín Peras' });
      await expect(fila).toHaveAttribute('aria-pressed', 'false');
      await fila.click();
      await expect(page).toHaveURL(/comunidad=San/);
      await expect(page.locator('#vista button.enlace-fila', { hasText: 'San Martín Peras' })).toHaveAttribute('aria-pressed', 'true');

      await page.getByRole('button', { name: 'Quitar filtros' }).click();
      await expect(page).toHaveURL(/#\/tablero\??$/);
      await expect(page.getByLabel('Estado', { exact: true })).toHaveValue('');

      await page.getByLabel('Estado', { exact: true }).selectOption('Oaxaca');
      await page.locator('#vista button.enlace-fila', { hasText: 'San Martín Peras' }).click();
      await expect(page).toHaveURL(/comunidad=San/);
      await page.locator('#vista a.flotante').click();
      await expect(page.locator('#vista h1')).toHaveText('Asistente');
      await expect(page).toHaveURL(/comunidad=San/);
    });

    test('tablero: la lista «Comunidad» trae las comunidades y filtra', async ({ page }) => {
      // Defecto del panel: en panel/app.js:416 las opciones se pasan a replaceChildren como arreglo, sin «...», y
      // el navegador las convierte en texto: la lista solo ofrece «Todas». Al corregirlo esta prueba pasa y se quita la marca.
      test.fail(true, 'panel/app.js:416: la lista de comunidades queda vacía');
      await abrir(page, 'tablero', 'Tablero');
      await expect(page.locator('#vista dl.cifras')).toBeVisible();
      await page.getByLabel('Comunidad', { exact: true }).selectOption('San Martín Peras', { timeout: 3_000 });
      await expect(page).toHaveURL(/comunidad=San/);
    });

    test('jornadas: programa una, la ve en la lista y la cancela', async ({ page, api }) => {
      const coord = api('coordinacion');
      const comunidad = `Comunidad Ficticia ${Date.now().toString(36)}`;
      await abrir(page, 'jornadas', 'Jornadas');
      await page.getByRole('button', { name: 'Programar jornada' }).first().click();
      const form = page.locator('form.form-jornada');
      await expect(form).toBeVisible();
      const guardar = form.getByRole('button', { name: 'Guardar jornada' });
      await expect(guardar).toBeDisabled();
      await expect(form.locator('.falta')).toContainText(/Falta: .*fecha/);
      await form.getByRole('button', { name: 'Cerrar' }).click();
      await expect(form).toBeHidden();

      await page.getByRole('button', { name: 'Programar jornada' }).first().click();
      await form.locator('select[name="estado"]').selectOption('Oaxaca');
      await form.locator('input[name="comunidad"]').fill(comunidad);
      await expect(form.locator('#pista-comunidad')).toHaveText('Comunidad nueva: todavía no hay pacientes registradas.');
      await expect(form.locator('.falta')).toHaveText('Falta: fecha');
      await form.locator('input[name="fecha"]').fill(diaEn(5));
      await form.locator('input[name="equipo"]').fill('Dra. Inventada Uno, Enf. Inventada Dos');
      await form.locator('input[name="nota"]').fill('Salida de prueba a las 6:00');
      await expect(guardar).toBeEnabled();
      await guardar.click();

      const tarjeta = page.locator('ol.jornadas li.jornada', { hasText: comunidad });
      await expect(tarjeta).toBeVisible();
      await expect(page.locator('#avisos')).toContainText(`Jornada en ${comunidad} programada.`);
      const guardada = lista((await coord.get('/jornadas')).datos).find((j: { comunidad: string }) => j.comunidad === comunidad);
      expect(guardada).toMatchObject({ comunidad, estado: 'Oaxaca', fecha: diaEn(5), equipo: ['Dra. Inventada Uno', 'Enf. Inventada Dos'] });

      // Cancelar pide confirmación, y «No» la deja como estaba.
      await tarjeta.getByRole('button', { name: /^Cancelar la jornada/ }).click();
      await tarjeta.getByRole('button', { name: 'No', exact: true }).click();
      await expect(tarjeta.getByRole('button', { name: /^Cancelar la jornada/ })).toBeVisible();
      await tarjeta.getByRole('button', { name: /^Cancelar la jornada/ }).click();
      await tarjeta.getByRole('button', { name: /^Sí/ }).click();
      await expect(tarjeta).toHaveCount(0);
      expect(lista((await coord.get('/jornadas')).datos).some((j: { comunidad: string }) => j.comunidad === comunidad)).toBe(false);
    });

    test('seguimiento: marca avisada, luego atendida, y abre el expediente', async ({ page, api }) => {
      const coord = api('coordinacion');
      const p = await sembrar(coord, 'anormal');
      await abrir(page, 'seguimiento', 'Seguimiento');
      const fila = page.locator(`#vista tr[data-id="${p.estudioId}"]`);
      await expect(fila).toContainText(p.apellidoPaterno);
      await expect(fila).toContainText('Sin avisar');

      await fila.getByRole('button', { name: `Marcar avisada a ${p.completo}` }).click();
      await expect(fila.getByRole('button', { name: `Marcar atendida a ${p.completo}` })).toBeVisible();
      await expect(fila).toContainText('Avisada el');
      const avisada = lista((await coord.get('/seguimiento')).datos).find((f: { estudioId: string }) => f.estudioId === p.estudioId);
      expect(avisada?.avisadoEn).toBeTruthy();

      // El filtro por comunidad conserva la fila, y el nombre lleva al expediente.
      await page.getByLabel('Comunidad', { exact: true }).selectOption(p.comunidad);
      await expect(page).toHaveURL(/comunidad=San/);
      await expect(fila).toBeVisible();
      await fila.locator('a.enlace-persona').first().click();
      await expect(page.locator('#vista h1')).toHaveText(p.completo);
      await expect(page.locator('#vista .encabezado').first()).toContainText(p.folio);
      await page.goBack();
      await expect(page.locator('#vista h1')).toHaveText('Seguimiento');

      await fila.getByRole('button', { name: `Marcar atendida a ${p.completo}` }).click();
      await expect(fila).toHaveCount(0);
      await expect(page.locator('#avisos')).toContainText(`${p.completo} marcada como atendida.`);
      expect(lista((await coord.get('/seguimiento')).datos).some((f: { estudioId: string }) => f.estudioId === p.estudioId)).toBe(false);
    });

    test('conflictos: regresa sin decidir y luego aplica lo que llegó', async ({ page, api }) => {
      const coord = api('coordinacion');
      const p = await sembrar(coord, 'anormal');
      const { version } = (await coord.get(`/pacientes/${p.id}`)).datos;
      const corregir = (municipio: string, dispositivo: string) => coord.post('/sync', {
        dispositivo,
        eventos: [{ llave: `e2e:correccion:${p.id}:${dispositivo}`, tipo: 'actualizacion', actualizacion: { pacienteId: p.id, campos: { municipio }, versionBase: version, autor: 'Prueba e2e' } }],
      });
      expect((await corregir('San Ficticio, Oaxaca', 'e2e-telefono-a')).status).toBe(200);
      expect((await corregir('Santa Inventada, Oaxaca', 'e2e-telefono-b')).status).toBe(200);
      const pendiente = lista((await coord.get('/conflictos')).datos).find((c: { pacienteId: string }) => c.pacienteId === p.id);
      expect(pendiente, 'la segunda corrección sobre la misma versión queda como conflicto').toBeTruthy();

      await abrir(page, 'conflictos', 'Conflictos');
      const tarjeta = page.locator('ol.conflictos > *', { hasText: p.folio });
      await expect(tarjeta).toBeVisible();
      await tarjeta.getByRole('button', { name: 'Dejar como está' }).click();
      await tarjeta.getByRole('button', { name: 'Regresar' }).click();
      await tarjeta.getByRole('button', { name: 'Aplicar lo que llegó' }).click();
      await tarjeta.getByRole('button', { name: /^Sí, aplicar/ }).click();
      await expect(tarjeta).toHaveCount(0);
      expect(lista((await coord.get('/conflictos')).datos).some((c: { pacienteId: string }) => c.pacienteId === p.id)).toBe(false);
      expect((await coord.get(`/pacientes/${p.id}`)).datos.municipio).toBe('Santa Inventada, Oaxaca');
    });

    test('expediente: datos, estudios y visitas de una paciente sembrada', async ({ page, api }) => {
      const ficha = await api('coordinacion').get(`/pacientes/${EULALIA}`);
      expect(ficha.status).toBe(200);
      expect(ficha.datos.estudios).toHaveLength(2);
      await abrir(page, `expediente?id=${EULALIA}`, 'Eulalia García Luna');
      await expect(page.locator('#vista .encabezado').first()).toContainText('JUX-007');
      for (const titulo of ['Datos', 'Consentimiento', 'Estudios', 'Visitas']) {
        await expect(page.locator('#vista h2.panel-titulo', { hasText: titulo }).first()).toBeVisible();
      }
      await expect(page.locator('#vista')).toContainText('BI-RADS 4');
      await expect(page.locator('#vista')).toContainText('San Martín Peras');
    });

    test('bitácora: busca por folio, filtra por tipo y abre el cajón de la paciente', async ({ page, api }) => {
      const coord = api('coordinacion');
      const p = await sembrar(coord, 'anormal');
      const movimientos = await coord.get(`/bitacora?limite=200&pacienteId=${p.id}`);
      expect(movimientos.status).toBe(200);
      expect(lista(movimientos.datos).length).toBeGreaterThan(0);

      await abrir(page, 'bitacora', 'Bitácora');
      const buscar = page.locator('input[name="folio"]');
      await buscar.fill(p.folio.toLowerCase());
      // Lo capturado junto se agrupa en un lote: se abre para ver el folio.
      const lote = page.locator('#vista button.ver-lote').first();
      const folio = page.locator('#vista button.folio-boton', { hasText: p.folio }).first();
      const verFolio = () => expect(async () => {
        if (!(await folio.isVisible()) && await lote.isVisible() && await lote.getAttribute('aria-expanded') === 'false') await lote.click();
        await expect(folio).toBeVisible({ timeout: 500 });
      }).toPass({ timeout: 10_000 });
      await verFolio();

      const cajon = page.locator('dialog.cajon');
      await folio.click();
      await expect(cajon).toBeVisible();
      await expect(cajon.locator('#cajon-titulo')).toHaveText(p.folio);
      await cajon.getByRole('button', { name: 'Cerrar' }).click();
      await expect(cajon).toBeHidden();

      await verFolio();
      await folio.click();
      await cajon.getByRole('button', { name: 'Filtrar la lista por este folio' }).click();
      await expect(cajon).toBeHidden();
      await expect(buscar).toHaveValue(p.folio);

      await page.getByRole('button', { name: 'Ver todo' }).first().click();
      await expect(buscar).toHaveValue('');

      const chip = page.locator('#vista button.tipo:not([disabled])').first();
      const nombre = await chip.locator('span').last().innerText();
      await chip.click();
      const elegido = page.locator('#vista button.tipo[aria-pressed="true"]');
      await expect(elegido).toHaveCount(1);
      await expect(elegido).toContainText(nombre);
      await elegido.click();
      await expect(page.locator('#vista button.tipo[aria-pressed="true"]')).toHaveCount(0);

      const quien = page.locator('select[name="autor"]');
      const autores = await quien.locator('option').count();
      if (autores > 1) {
        await quien.selectOption({ index: 1 });
        await expect(quien).not.toHaveValue('');
        await page.getByRole('button', { name: 'Ver todo' }).first().click();
        await expect(quien).toHaveValue('');
      }

      // Del cajón al expediente.
      await buscar.fill(p.folio);
      await verFolio();
      await folio.click();
      await cajon.getByRole('link', { name: 'Abrir expediente' }).click();
      await expect(page.locator('#vista h1')).toHaveText(p.completo);
    });

    test('asistente: pregunta escrita y pregunta sugerida, con cifras de la base', async ({ page }) => {
      await abrir(page, 'asistente', 'Asistente');
      const turnos = page.locator('ol.turnos > li');
      const respuesta = () => page.waitForResponse((r) => r.url().endsWith('/api/asistente') && r.request().method() === 'POST');

      const primera = respuesta();
      await page.locator('#pregunta').fill('¿Cuántas pacientes hay?');
      await page.getByRole('button', { name: 'Preguntar' }).click();
      const r1 = await primera;
      expect(r1.status()).toBe(200);
      expect((await r1.json()).respuesta).toBeTruthy();
      await expect(turnos).toHaveCount(1);
      await expect(turnos.first()).toContainText('¿Cuántas pacientes hay?');
      await expect(page.getByRole('button', { name: 'Preguntar' })).toBeEnabled();
      await expect(page.locator('#vista')).not.toContainText('No se pudo responder');

      const segunda = respuesta();
      await page.locator('#vista button.chip').first().click();
      expect((await segunda).status()).toBe(200);
      await expect(turnos).toHaveCount(2);
      await expect(page.locator('#vista')).not.toContainText('No se pudo responder');

      await page.getByLabel('Comunidad', { exact: true }).selectOption('San Martín Peras');
      await expect(page).toHaveURL(/comunidad=San/);
      await expect(page.locator('#vista h1')).toHaveText('Asistente');
    });

    test('patología en solo lectura: ve las muestras pero no puede capturar', async ({ page, api }) => {
      const p = await sembrar(api('coordinacion'), 'papanicolaou');
      await abrir(page, 'patologia', 'Por interpretar');
      const muestra = page.locator('#vista button.muestra', { hasText: p.folio });
      await expect(muestra).toBeVisible();
      await muestra.click();
      await expect(page.locator('#vista')).toContainText('Solo Patología captura el resultado.');
      await expect(page.getByRole('button', { name: 'Guardar interpretación' })).toHaveCount(0);
      const intento = await api('coordinacion').post(`/estudios/${p.estudioId}/interpretacion`, { pacienteId: p.id, resultado: 'normal', clasificacion: 'Negativa' });
      expect(intento.status).toBe(403);
    });
  });
});
