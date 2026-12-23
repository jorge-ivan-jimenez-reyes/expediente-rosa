# Seguridad

## No usar con datos reales

Expediente Rosa está en desarrollo. Esta versión es una demo con pacientes ficticias y **no debe guardar datos de personas reales**. Hoy:

- La API no pide login. El rol lo elige quien abre la app o el panel.
- Valkey corre sin contraseña. `docker-compose.yml` no publica su puerto; no lo publiques.
- El cifrado de campos es opcional y no cubre nombres ni resultados.
- No hay despliegue de producción, respaldos ni restauración probada.

No expongas la API a internet ni con un túnel. En una red compartida, cualquiera que llegue al puerto 8787 puede leer y cambiar todo.

## Reportar un problema

Si este repositorio muestra **Report a vulnerability** en la pestaña Security, úsalo. Si no, abre un issue que diga solo que encontraste un problema de seguridad, sin detalles, y te contactamos para seguir en privado.

No incluyas datos de pacientes, credenciales ni pasos para explotarlo en un issue público.

## Versiones

Solo se corrige la rama `main`.
