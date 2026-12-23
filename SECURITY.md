# Seguridad

## No usar con datos reales

Expediente Rosa está en desarrollo. Esta versión es una demo con pacientes ficticias y **no debe guardar datos de personas reales**. Hoy:

- La API pide login, pero el código todavía no lo revisa una persona ajena a quien lo escribió, y las cuentas de la demo tienen una contraseña pública.
- Dentro de cada ruta, el servidor no filtra qué parte del expediente ve cada rol.
- En desarrollo Valkey corre sin contraseña. `docker-compose.yml` no publica su puerto; no lo publiques.
- El cifrado de campos es opcional y no cubre nombres ni resultados.
- Hay una configuración de producción ([`docs/despliegue.md`](docs/despliegue.md)) con respaldos cifrados. La restauración la prueba un script, pero no se ha ensayado en un servidor real.

No expongas la API a internet ni con un túnel. En una red compartida, quien llegue al puerto 8787 puede entrar con las cuentas de la demo.

## Reportar un problema

Si este repositorio muestra **Report a vulnerability** en la pestaña Security, úsalo. Si no, abre un issue que diga solo que encontraste un problema de seguridad, sin detalles, y te contactamos para seguir en privado.

No incluyas datos de pacientes, credenciales ni pasos para explotarlo en un issue público.

## Versiones

Solo se corrige la rama `main`.
