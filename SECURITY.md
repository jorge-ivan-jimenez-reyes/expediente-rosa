# Seguridad

## No usar con datos reales

Expediente Rosa está en desarrollo. Esta versión es una demo con pacientes ficticias y **no debe guardar datos de personas reales**. Hoy:

- La API pide login, pero el código todavía no lo revisa una persona ajena a quien lo escribió, y las cuentas de la demo tienen una contraseña pública.
- Dentro de cada ruta, el servidor no filtra qué parte del expediente ve cada rol.
- En desarrollo Valkey corre sin contraseña. `docker-compose.yml` no publica su puerto; no lo publiques.
- El cifrado de campos no cubre nombres ni resultados, y fuera de producción es opcional.
- Hay una configuración de producción ([`docs/despliegue.md`](docs/despliegue.md)) con respaldos cifrados. La restauración la prueba un script, pero no se ha ensayado en un servidor real.

La configuración de desarrollo (`docker-compose.yml`, `pnpm dev`) no se expone a internet, tampoco con un túnel. En una red compartida, quien llegue al puerto 8787 puede entrar con las cuentas de la demo. Para publicar una instalación, usa la de producción, con cuentas propias, y aun así solo con datos ficticios hasta cerrar la lista de «Antes de guardar datos reales» de ese documento.

## Reportar un problema

Repórtalo en privado con GitHub Security Advisories: en la pestaña **Security** del repositorio, **Report a vulnerability**. Solo lo ven quienes mantienen el proyecto, y ahí mismo se conversa y se prepara la corrección.

Si ese botón no aparece, abre un issue que diga solo que encontraste un problema de seguridad, sin detalles, y te abrimos un reporte privado para seguir ahí. No hay un correo para esto.

Ayuda que el reporte diga:

- El commit o la versión (`"version"` en `/api/salud`) y cómo estaba instalado: desarrollo, `compose.prod.yml`, sin Docker o la plantilla de AWS.
- Los pasos para repetirlo, con datos ficticios.
- Qué alcanza a hacer alguien con eso: leer, cambiar o borrar expedientes, entrar sin cuenta, tirar el servicio.

No pongas datos de pacientes, credenciales ni pasos para explotarlo en un issue, un PR o una discusión pública. Si lo encontraste en la instalación de una organización, no sigas más allá de lo necesario para comprobarlo, no bajes expedientes y avísale también a esa organización: este repositorio no opera sus servidores ni tiene sus datos.

## Qué esperar

Esto lo mantienen personas voluntarias, sin guardia ni programa de recompensas. Lo que nos proponemos, sin que sea una garantía:

- Acuse en una semana.
- En dos semanas, decirte si lo pudimos repetir y qué tan grave lo vemos.
- La corrección va a `main` con su prueba. Si cambia algo que deba hacer quien ya tiene una instalación, se anota en «Actualizar» de `docs/despliegue.md`.
- El aviso se publica cuando la corrección ya está en `main`, con tu nombre si lo quieres. Si a los 90 días no hay corrección, puedes publicarlo tú; avísanos antes.

## Versiones

Solo se corrige la rama `main`. No hay versiones numeradas ni ramas de mantenimiento: una instalación se pone al día con los pasos de «Actualizar». Las apps de iPhone y Android se corrigen en `main` igual; una app ya instalada necesita actualizarse.

## Qué entra

El código de este repositorio: la API (`api/`), el panel (`panel/`), las apps (`ios/`, `android/`), los scripts de respaldo y restauración (`scripts/`) y lo de `despliegue/` y `compose.prod.yml`.

Para ubicar un reporte, esto es lo que el código hace hoy. Si encuentras que alguna de estas cosas no se cumple, es un reporte válido:

- **Cifrado de campos.** La nota de cada estudio, el consentimiento y su firma se guardan con AES-256-GCM y la llave `CLAVE_DATOS` (`api/src/cifrado.ts`). En producción la API no arranca sin una llave de 32 bytes, ni con una que no abre lo que ya está guardado.
- **Contraseñas y sesiones.** Las contraseñas se guardan con scrypt. El token de sesión es aleatorio, de 32 bytes, y en la base solo queda su sha256; vence a los 7 días sin uso. El rol se lee de la cuenta en cada petición, así que una baja aplica de inmediato (`api/src/sesion.ts`).
- **Límite de intentos.** Solo cuentan los fallos, en ventanas de 15 minutos: 10 por cuenta desde un mismo origen, 18 por origen, 50 por red /56 de IPv6 y 100 por cuenta desde cualquier origen; además, 300 fallos por minuto entre todas las cuentas. Al pasar el tope responde 429. El origen es la IP que anota el proxy, y solo con `PROXY_CONFIANZA=1`.
- **Respaldos.** `scripts/respaldar.sh` cifra con [age](https://age-encryption.org) antes de escribir en disco. El servidor solo tiene la llave pública: puede hacer respaldos y no abrirlos. Restaurar suspende todas las cuentas y cierra las sesiones.
- **Valkey en producción.** No publica ningún puerto, la cuenta `default` está apagada y la de la API no tiene comandos de administración (`despliegue/valkey-arranque.sh`).
- **Red.** La API se publica solo en `127.0.0.1`; hacia afuera atiende un proxy con https.

## Qué queda fuera

- Lo que ya está en la lista de «No usar con datos reales» o en «Antes de guardar datos reales» de `docs/despliegue.md`: se sabe y está pendiente. Una forma nueva de aprovecharlo sí interesa.
- La configuración de desarrollo expuesta a una red: las cuentas con contraseña pública, Valkey sin contraseña y los campos en claro sin `CLAVE_DATOS` son a propósito, para correr la demo sin configurar nada.
- Los nombres y los resultados de los estudios en claro dentro de Valkey. El cifrado de campos no los cubre; los protegen el respaldo cifrado y el disco cifrado de la máquina, que la plantilla de AWS activa y en otro servidor pones tú.
- Quien ya tiene root en el servidor, `CLAVE_DATOS` o la llave privada de los respaldos.
- Un teléfono desbloqueado o con jailbreak o root en manos de otra persona.
- Tirar el servicio a fuerza de volumen. Una sola petición que lo tire, o un límite de intentos que se pueda rodear o usar para dejar fuera a alguien con poco esfuerzo, sí entra.
- Fallas de Valkey, Node, Docker, Caddy, nginx o age: se reportan a cada proyecto. Sí entra que aquí se use una versión con una falla conocida que nos afecte.
- La instalación de una organización en particular: su servidor, su DNS, sus cuentas y sus contraseñas. Si la falla viene del código o de estos documentos, entra.
- Resultados de un escáner automático sin una forma de aprovecharlos.
