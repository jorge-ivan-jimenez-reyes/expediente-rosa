# TestFlight

Lo que hace falta para subir la app de iPhone y abrirla a probadores externos. Lo marcado con «falta» solo lo puede dar quien tiene la cuenta de Apple.

## Subir un build

```sh
ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_PATH=~/llaves/AuthKey_….p8 \
EQUIPO=<Team ID> API_URL_PUBLICA=https://<servidor>/api scripts/ios-testflight.sh
```

Archiva en Release, firma con firma automática y sube. `SOLO_EXPORTAR=1` deja el `.ipa` sin subirlo. El número de build es la fecha y hora, así que cada envío sube solo.

Antes, una sola vez (falta):

1. Cuenta del Apple Developer Program de pago. Estado al 29-dic-2026: no existe todavía. La inscripción a nombre de una organización pide número D-U-N-S y tarda días; el paso a paso está en [apple-cuenta-organizacion.md](apple-cuenta-organizacion.md). Hasta entonces nada de este documento se puede ejecutar más allá del build sin firma. El equipo de `ios/project.yml` (`DM6LT3HA8M`) es un Personal Team gratuito y no puede subir a App Store Connect.
2. Registrar el bundle id `com.wearefaber.expedienterosa` en ese equipo y crear la app en App Store Connect (nombre «Expediente Rosa», idioma principal español de México).
3. Una llave de API de App Store Connect con rol App Manager: Users and Access › Integrations › App Store Connect API. De ahí salen `ASC_KEY_ID`, `ASC_ISSUER_ID` y el `.p8`, que se guarda fuera del repo.
4. Un servidor público con HTTPS para `API_URL_PUBLICA`. Sin él el build de Release falla a propósito: la app que se entrega no puede apuntar a localhost ni a un túnel. También se puede dejar fijo en `ios/Config/Local.xcconfig`, que git ignora (ver `ios/Config/Release.xcconfig`).

## Información de prueba (Test Information)

**Descripción beta**

> Expediente Rosa es el expediente de las jornadas de detección de cáncer de mama y cervicouterino en comunidades sin señal. El personal de salud busca a la paciente aunque su nombre esté escrito distinto, ve sus estudios anteriores, registra los de hoy y todo se sincroniza cuando vuelve la señal. Esta beta usa únicamente datos ficticios.

**Qué probar**

> 1. Entra con la cuenta de prueba.
> 2. En Jornada, baja una comunidad.
> 3. En Buscar, escribe un nombre con abreviaturas («Ma. Guadalupe Hdz») y abre el expediente.
> 4. Activa el modo avión, da de alta a una paciente con su consentimiento y agrega un estudio. El contador «Por mandar» sube.
> 5. Quita el modo avión: la app sincroniza sola y el contador vuelve a cero.
> 6. En «Agregar estudio», «Escanear hoja» lee una hoja de papel con la cámara. Revisa que lo leído se pueda corregir antes de guardar.

**Correo de contacto, nombre y teléfono:** falta.

**Correo para comentarios de probadores:** falta (puede ser el mismo).

**Política de privacidad (URL):** falta. Es obligatoria para probadores externos.

## Cuenta demo para Beta App Review

La app pide iniciar sesión, así que la revisión necesita una cuenta que funcione contra `API_URL_PUBLICA`. En ese servidor, con datos ficticios nada más:

```sh
cd api && pnpm seed          # 40 pacientes ficticias de tres comunidades (README, «Datos ficticios»)
docker compose -f compose.prod.yml exec api node dist/usuario.js alta revision-apple medico "Revisión Apple"
docker compose -f compose.prod.yml exec api node dist/usuario.js comunidades revision-apple --todas
```

El segundo comando imprime la contraseña. El tercero le da las tres comunidades del sembrado: una cuenta de médico nace sin comunidades y, sin él, quien revisa entraría a una app sin pacientes. Va en App Store Connect › TestFlight › Test Information › Sign-in required, y no se escribe en el repo. Conviene un servidor aparte del que use una organización real: quien revisa puede crear y cambiar registros.

**Notas para la revisión**

> Sign in with the demo account above. All records on this server are synthetic; no real patient data is used in this beta. The app is a record-keeping tool for health workers in screening campaigns. It does not diagnose, interpret images or recommend treatment: results are typed or dictated by the clinician, and the on-device model only splits text read from a paper form into fields that the user reviews before saving. The camera is used to scan paper forms. The app works offline and syncs when the connection returns.

## Cuestionario de privacidad (App Privacy)

Según lo que la app hace hoy. Coincide con `ios/ExpedienteRosa/PrivacyInfo.xcprivacy`.

| Pregunta | Respuesta |
|---|---|
| ¿Recoge datos? | Sí. Se mandan al servidor de la organización que usa la app. |
| Salud | Sí: estudios, resultados, clasificación y notas de la paciente. Funcionalidad de la app, ligado a la identidad. |
| Nombre | Sí: nombre y apellidos de la paciente y nombre del personal. Funcionalidad, ligado. |
| Otro contenido del usuario | Sí: fecha de nacimiento o edad, comunidad, municipio y la firma del consentimiento. Funcionalidad, ligado. |
| ID de usuario | Sí: la cuenta del personal. Funcionalidad, ligado. |
| ID de dispositivo | Sí: un identificador al azar que la app genera para la bitácora de sincronización; no es el IDFA ni el IDFV. Funcionalidad, ligado. |
| Fotos o video | No. La foto de la hoja se lee dentro del teléfono y no se manda. |
| Audio, ubicación, contactos, datos financieros, historial de navegación, compras, diagnósticos de uso | No. |
| ¿Rastreo o publicidad? | No. Sin SDK de terceros ni analítica. |
| Cifrado (export compliance) | Exento: solo HTTPS, SHA-256 y el Llavero. `ITSAppUsesNonExemptEncryption` es `false`. |

Clasificación por edad: contiene información médica; elegir «Medical/Treatment Information: Infrequent/Mild».

## No es un dispositivo de diagnóstico

Expediente Rosa registra y consulta lo que el personal de salud captura. No interpreta estudios, no calcula riesgo y no sustituye el criterio clínico. Las reglas de seguimiento y los textos de consentimiento que vienen en el repo son de ejemplo y no están validados; lo que lee de una hoja siempre se revisa antes de guardar. En App Store Connect, a «¿Es un dispositivo médico regulado?» se responde que no. Las funciones experimentales con modelos de lenguaje quedan fuera de cualquier uso diagnóstico.

## Riesgos de rechazo en Beta App Review

- Sin cuenta demo que funcione o sin servidor arriba: rechazo seguro (guía 2.1).
- Sin URL de política de privacidad: no deja enviar a revisión externa.
- App de salud con datos de pacientes: pueden pedir que quien publica sea la organización que la opera o que se explique quién la usa (guías 1.4.1 y 5.1.1). Las notas de arriba lo adelantan.
- iOS 26 como mínimo y Foundation Models: en un aparato sin Apple Intelligence la lectura de hojas debe seguir funcionando con reglas; conviene probarlo antes de enviar.
