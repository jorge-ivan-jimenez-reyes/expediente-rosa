# Política de privacidad (borrador)

> **Borrador sin revisión legal.** No se publica ni se entrega a Apple hasta que lo apruebe la organización que opera la app y lo revise un abogado. Lo que va entre corchetes lo llena la organización. Describe lo que hace el código al 29-dic-2026; si el código cambia, este texto cambia con él.

TestFlight externo y App Store piden la URL de una política de privacidad. Expediente Rosa es software libre y cada organización lo instala en su propio servidor, así que la política es de la organización que lo opera y no del proyecto. Este texto es la plantilla.

---

## Política de privacidad de Expediente Rosa

Última actualización: [fecha].

### Quién es responsable de los datos

[Nombre legal de la organización], con domicilio en [domicilio], es responsable de los datos personales que se registran en Expediente Rosa. Contacto para cualquier asunto de privacidad: [correo] y [teléfono].

### Para qué sirve la app

Expediente Rosa es el expediente que usa el personal de salud de [organización] en las jornadas de detección de cáncer de mama y cervicouterino. La usan enfermería, médicos y coordinación con una cuenta que les da la organización. Las pacientes no usan la app ni tienen cuenta.

La app registra y consulta lo que el personal captura. No diagnostica, no interpreta estudios y no sustituye el criterio médico.

### Qué datos se registran

De la paciente:

- Nombre y apellidos, fecha de nacimiento o edad, comunidad y municipio.
- Los estudios que se le hacen, sus resultados, su clasificación y las notas del personal. Son datos de salud y la ley los considera sensibles.
- Su consentimiento, con fecha y firma.

Del personal de salud:

- Nombre, cuenta y rol.
- Qué capturó o cambió cada quien y cuándo, en una bitácora.

Del aparato: un identificador al azar que la app genera para la bitácora de sincronización. No es un identificador de publicidad.

La app no pide ubicación, contactos ni micrófono. La cámara se usa para leer hojas de papel: la foto se procesa dentro del teléfono y no se manda al servidor.

### Consentimiento

Antes de dar de alta a una paciente, el personal le lee el texto de consentimiento de [organización] y ella lo firma en el aparato. Sin esa firma no se crea su expediente.

### Para qué se usan

Para reconocer a la paciente cuando regresa, mostrarle al personal sus estudios anteriores, dar seguimiento a los resultados anormales y avisarle. [Si la organización hace estadísticas o reportes a terceros, decirlo aquí.]

No se usan para publicidad ni para rastrear a nadie. La app no trae analítica ni componentes de terceros.

### Con quién se comparten

Los datos van del aparato al servidor de [organización] y a ningún otro lado. [Si se comparten con laboratorios, hospitales o autoridades de salud, decir con quién y para qué.] No se venden.

Quienes desarrollan Expediente Rosa no reciben datos de pacientes.

### Dónde se guardan y cómo se protegen

- En el servidor de [organización], ubicado en [país o proveedor].
- La comunicación entre la app y el servidor va cifrada con HTTPS.
- En el servidor, las notas de los estudios y los consentimientos se guardan cifrados. Los respaldos se cifran completos.
- En el aparato, mientras no hay señal. Al cerrar la sesión, la app borra del aparato a las pacientes y las firmas que ya se mandaron.
- Cada persona entra con su cuenta y la bitácora registra lo que hace.

### Cuánto tiempo se conservan

[Plazo que defina la organización. En México, la NOM-004-SSA3-2012 pide conservar el expediente clínico al menos 5 años desde el último acto médico; confirmar con el abogado si aplica.]

### Derechos de la paciente

La paciente puede pedir ver sus datos, corregirlos, que se borren o que dejen de usarse, y puede retirar su consentimiento. Lo pide a [correo o medio], y [organización] responde en [plazo]. [Describir el procedimiento conforme a la Ley Federal de Protección de Datos Personales en Posesión de los Particulares.]

El personal de salud pide la baja de su cuenta a coordinación.

### Menores de edad

[Definir si se atiende a menores y quién firma el consentimiento en ese caso.]

### Cambios

Si esta política cambia, la nueva versión se publica en [URL] con su fecha.

---

## Pendientes antes de publicarla

- Llenar los corchetes y revisarla con un abogado.
- Publicarla en una URL del dominio de la organización.
- Comprobar cada afirmación contra el servidor real. Hoy [`SECURITY.md`](../SECURITY.md) dice que el cifrado de campos no cubre nombres ni resultados y que el servidor no filtra por rol qué parte del expediente ve cada quien: el texto de arriba no promete ninguna de las dos cosas y no debe hacerlo mientras siga así.
- La app no tiene una función para borrar el expediente de una paciente. Mientras no exista, la solicitud de borrado se atiende a mano en el servidor y hay que decir cómo.
- Las respuestas del cuestionario App Privacy están en [`testflight.md`](testflight.md) y tienen que coincidir con este texto.
