# Pruebas de punta a punta del panel

`e2e/` recorre el panel web en un navegador real, contra la API y un Valkey de verdad con datos ficticios. Corre en cada PR y en cada push a `main` (`.github/workflows/e2e.yml`), en dos tamaños: escritorio (1440) y celular (390).

## Qué prueba

| Archivo | Qué recorre |
|---|---|
| `pruebas/coordinacion.spec.ts` | entrada y salida, la barra, tablero y sus filtros, jornadas (programar y cancelar), seguimiento (avisada y atendida), conflictos, expediente, bitácora y su cajón, asistente, y patología en solo lectura |
| `pruebas/patologia.spec.ts` | entrada y salida, que solo vea su sección, las siete clasificaciones Bethesda y guardar una interpretación normal y una anormal |
| `pruebas/enfermera.spec.ts`, `pruebas/medico.spec.ts` | el panel no las deja pasar (trabajan en la app del teléfono); se prueba el rechazo en pantalla y sus permisos en la API |
| `pruebas/rastreador.spec.ts` | en cada pantalla busca todo botón, enlace, lista y campo visible y lo acciona, para cazar el control nuevo que nadie cubrió |

Cada prueba revisa lo que se ve y lo confirma contra la API. Cualquiera falla si la página tira un error de consola, una excepción o recibe un 5xx (`apoyo.ts`). Las que cambian datos siembran su propia paciente inventada, así que no dependen del orden.

El rastreador no toca lo que cambia datos o cierra la sesión («Salir», «Sí, …», «Marcar …», «Guardar …»): eso tiene su prueba propia. Tampoco entra a lo que solo aparece después de un clic, como el formulario de jornada.

## Correrlo

Hace falta un Valkey arriba y vacío. El script borra la base solo si se le pide con `E2E_BORRAR=1`: no lo apuntes a una base con datos que importen.

```bash
docker run -d --rm -p 127.0.0.1:6379:6379 valkey/valkey-bundle:8 valkey-server --save ''
(cd api && pnpm install)
(cd e2e && pnpm install && pnpm exec playwright install chromium)
export ORGANIZACION=eira                              # la de la demo; las pruebas usan sus comunidades
scripts/e2e-local.sh                                  # todo
scripts/e2e-local.sh --project=celular                # un tamaño
scripts/e2e-local.sh pruebas/patologia.spec.ts --headed   # un archivo, viendo el navegador
```

El script levanta la API en el puerto 8787 (`E2E_PUERTO` lo cambia) con la organización de la demo, crea las cuatro cuentas, siembra `seed/demo-minimo.json`, corre Playwright y al terminar detiene la API que él mismo inició. Lo que va después del nombre del script se le pasa a Playwright.

## Ver el reporte

En tu máquina: `cd e2e && pnpm reporte`. Si algo falló, el reporte trae la traza, el video y la captura de esa prueba.

En GitHub: en la corrida de «E2E del panel», baja el artefacto `e2e-panel-reporte` (se guarda 7 días). Trae `playwright-report/` (abre `index.html`), `test-results/` con las trazas y `registro/api.log` con lo que dijo la API. Una traza se abre con `pnpm exec playwright show-trace <archivo>.zip`.
