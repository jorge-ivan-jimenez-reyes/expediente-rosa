# Cuenta de Apple a nombre de la organización

Pasos para que la organización que opera Expediente Rosa abra su cuenta del Apple Developer Program y deje subir la app. Lo hace una persona de la organización; quien desarrolla solo recibe una invitación al final.

Los requisitos salen de la ayuda de Apple, consultada el 29-dic-2026: [inscripción](https://developer.apple.com/help/account/membership/program-enrollment/), [D-U-N-S](https://developer.apple.com/help/account/membership/D-U-N-S/) y [exención de cuota](https://developer.apple.com/help/account/membership/fee-waivers/).

## Por qué a nombre de la organización

La guía 5.1.1 (ix) de App Review pide que las apps de campos muy regulados, salud entre ellos, las envíe la entidad legal que da el servicio y no una persona. Una cuenta individual sirve para TestFlight interno, pero la app saldría a nombre de esa persona y habría que transferirla después.

## Estado al 29-dic-2026

- Todavía no hay una cuenta de pago. El equipo de `ios/project.yml` es un Personal Team gratuito y no sube a App Store Connect.
- Falta saber de la organización quién es su representante legal, si ya tiene D-U-N-S y si tiene correo con dominio propio y sitio web.

## Lo que Apple pide a la organización

| Requisito | Detalle |
|---|---|
| Entidad legal | El nombre tal cual aparece en el acta. Apple no acepta nombres comerciales ni sucursales. |
| D-U-N-S | Número de Dun & Bradstreet a nombre de la entidad. Es gratis. |
| Quien inscribe | Alguien con autoridad para obligar legalmente a la organización: dueño, fundador, directivo, o un empleado al que se la hayan dado. Si no es dueño ni fundador, Apple pide el contacto de alguien que lo confirme. |
| Apple Account | De esa persona, con autenticación de dos factores y un correo del dominio de la organización. No sirve Gmail ni Outlook. |
| Sitio web | Público, funcionando y con el dominio de la organización. |

Apple puede pedir documentos notariados para comprobar lo anterior.

## Pasos

1. **Buscar el D-U-N-S.** En <https://developer.apple.com/enroll/duns-lookup/>, con la sesión de Apple iniciada. Si la organización no aparece, el mismo formulario manda la solicitud a Dun & Bradstreet. Apple dice que tarda hasta 5 días hábiles y que pagar para acelerarlo no lo acorta. Ya con el número, hay que esperar hasta 2 días hábiles más para que Apple lo vea.
2. **Inscribirse.** En <https://developer.apple.com/programs/enroll/>, elegir «Organization» y, en el mismo trámite, la opción de exención de cuota («fee waiver»).
3. **Esperar la verificación.** Apple revisa los datos y manda un correo con lo que sigue. Suele llamar por teléfono a quien inscribió.
4. **Aceptar los acuerdos** que aparezcan en la cuenta. Solo el Account Holder puede hacerlo.
5. **Invitar a quien desarrolla** en App Store Connect › Users and Access, con rol Admin. Con un rol menor no se pueden crear los certificados ni la llave de API.

De ahí siguen los pasos de [`testflight.md`](testflight.md): registrar el bundle id, crear la app y la llave de API.

## Exención de cuota

La cuota es de 99 USD al año. Apple la quita a organizaciones sin fines de lucro, instituciones educativas acreditadas y entidades de gobierno, con estas condiciones:

- Ser una entidad legal con ese carácter. No aplica a personas ni a negocios de una sola persona.
- No haber firmado el Paid Applications Agreement.
- No vender bienes ni servicios digitales en ninguna app de la cuenta.

La página de Apple no publica una lista de países, así que no está confirmado que la acepte para una asociación civil mexicana: se sabe al pedirla. Apple puede pedir documentos. Si la organización ya pagó, no devuelve el dinero; una cuenta ya inscrita la pide antes de renovar en <https://developer.apple.com/contact/membership-fee-waiver/>.

## Si se necesita TestFlight antes

Una inscripción individual se activa mucho más rápido y alcanza para TestFlight interno. Lo que hay que saber antes de pagarla:

- Una persona física, aunque facture, se inscribe como individuo: Apple no acepta como organización a un negocio de una sola persona ni a un nombre comercial. En la App Store aparece su nombre legal.
- Los 99 USD no se recuperan.
- Una app solo se puede transferir a otra cuenta si ya tuvo una versión publicada en la App Store. Una app que solo vivió en TestFlight no se transfiere, y el bundle id no se cambia después de la primera subida. Por eso la beta en una cuenta individual va con un bundle id distinto al definitivo, y el definitivo se reserva para la cuenta de la organización.
- Una cuenta individual se puede convertir en cuenta de organización pidiéndolo a Apple. Hay que ser fundador de la organización y dar su D-U-N-S.
