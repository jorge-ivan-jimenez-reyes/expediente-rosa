// Enfermería: trabaja en la app del teléfono. El panel no la deja pasar; aquí se prueba ese rechazo y sus permisos en la API.
import { test, expect, entrarPorPantalla, sembrar, lista, MSJ_ROL } from '../apoyo';

const EULALIA = '06097c1e-57d2-5aee-aa4f-d587cc8dc475';

test.describe('enfermería', () => {
  test('el panel no la deja pasar, se lo dice y no le deja sesión abierta', async ({ page }) => {
    await entrarPorPantalla(page, 'enfermera');
    await expect(page.locator('#vista [role="alert"]')).toHaveText(MSJ_ROL);
    await expect(page.locator('#vista h1')).toHaveText('Entrar');
    await expect(page.locator('#barra')).toBeHidden();
    await expect(page.locator('input[name="contrasena"]')).toHaveValue('');
    expect((await page.request.get('/api/sesion')).status()).toBe(401);
    // Y tampoco entra por la dirección de una pantalla.
    await page.goto('/panel/#/tablero');
    await expect(page.locator('#vista h1')).toHaveText('Entrar');
  });

  test('en la API lee lo de la brigada y no lo de coordinación ni lo de patología', async ({ api }) => {
    const suya = api('enfermera');
    expect((await suya.get('/sesion')).datos).toMatchObject({ login: 'enfermera' });
    // La lista se baja por comunidad; sin decir cuál, la API pide elegir una.
    expect((await suya.get('/pacientes')).status).toBe(400);
    expect((await suya.get(`/pacientes?comunidad=${encodeURIComponent('San Martín Peras')}`)).status).toBe(200);
    expect((await suya.get(`/pacientes/${EULALIA}`)).datos).toMatchObject({ folio: 'JUX-007' });
    expect((await suya.get('/seguimiento')).status).toBe(200);
    expect((await suya.get('/jornadas')).status).toBe(200);
    for (const ruta of ['/resumen', '/bitacora', '/conflictos', '/estadisticas', '/duplicados', '/patologia']) {
      expect((await suya.get(ruta)).status, ruta).toBe(403);
    }
    expect((await suya.post('/jornadas', { comunidad: 'Ficticia', estado: 'Oaxaca', fecha: '2030-01-01' })).status).toBe(403);
    expect((await suya.post('/asistente', { pregunta: '¿Cuántas pacientes hay?' })).status).toBe(403);
  });

  test('da de alta una paciente con su estudio y coordinación la ve; no puede firmar un papanicolaou', async ({ api }) => {
    const p = await sembrar(api('enfermera'), 'papanicolaou');
    const ficha = await api('coordinacion').get(`/pacientes/${p.id}`);
    expect(ficha.status).toBe(200);
    expect(ficha.datos).toMatchObject({ folio: p.folio, apellidoPaterno: p.apellidoPaterno });
    expect(lista((await api('patologia').get('/patologia')).datos).some((m) => m.estudio?.id === p.estudioId)).toBe(true);
    const firma = await api('enfermera').post(`/estudios/${p.estudioId}/interpretacion`, { pacienteId: p.id, resultado: 'normal', clasificacion: 'Negativa' });
    expect(firma.status).toBe(403);
  });
});
