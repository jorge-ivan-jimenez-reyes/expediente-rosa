# ¿Puede publicar la app una persona física?

Análisis del 29-dic-2026. Pregunta: si el desarrollador, persona física sin sociedad constituida, puede subir Expediente Rosa con una cuenta individual de Apple, primero a TestFlight y después al público.

Esto no es asesoría legal. La parte de ley mexicana necesita abogado.

## Veredicto

Sí conviene subirla con cuenta individual, con cuatro condiciones:

1. La app se presenta como lo que es: software de código abierto en el que cada organización conecta su propio servidor. Sin nombre ni logo de una institución concreta en la app ni en la ficha.
2. El bundle id es del proyecto, no de una institución. Después de la primera subida no se cambia.
3. El revisor de Apple entra a un servidor de demostración con datos inventados.
4. Los datos de pacientes reales viven solo en el servidor de la organización que opera la app, con su aviso de privacidad y un contrato escrito con quien le dé soporte. El desarrollador no opera producción a título personal.

TestFlight interno es seguro. La publicación abierta tiene un riesgo real de rechazo, que baja con las condiciones de arriba pero no desaparece. Si la rechazan, la salida es convertir la cuenta a organización, que conserva el Team ID y las apps.

## Qué dice la regla

La guía 5.1.1 (ix) pide que las apps de campos muy regulados, salud incluida, o que requieren información sensible, las envíe la entidad legal que presta el servicio y no un desarrollador individual. Dice "should", y Apple la aplica de forma desigual. No se limita a salud: hay rechazos a una app de eventos y a una de repartidores.

Fuente: https://developer.apple.com/app-store/review/guidelines/

## Casos de rechazo

Todos de los foros de Apple. No apareció ningún caso en Reddit, Stack Overflow ni Hacker News.

| Caso | Qué pasó | Fuente |
|---|---|---|
| Información médica para profesionales, 2023 | Rechazada varias veces aunque agregó fuentes y avisos. Los avisos de "es para profesionales" no bastaron | https://developer.apple.com/forums/thread/727268 |
| App con el nombre de una clínica ortopédica, 2024 | Apple exigió que el vendedor fuera la entidad que da el servicio. Al quitar el nombre de la clínica, la app fue aprobada | https://developer.apple.com/forums/thread/750018 |
| Lista de eventos de un cliente, 2022 | "The account that submits the app must be enrolled [...] as an organization" | https://developer.apple.com/forums/thread/717500 |
| Información de COVID | La apelación se perdió | https://developer.apple.com/forums/thread/692954 |
| Citas médicas | Apple ofreció cuenta nueva de organización o convertir la individual | https://developer.apple.com/forums/thread/681213 |

Lo que se repite en los rechazos es que la app presta el servicio de una institución con nombre. No hay evidencia de que lo dispare la categoría, las palabras clave o HealthKit.

Ninguno de los rechazos encontrados ocurrió en la revisión beta de TestFlight externo. Tampoco hay prueba de que esa revisión esté exenta.

## Casos a favor

Hay apps de expediente clínico vigentes en la App Store cuyo vendedor es un nombre de persona. El tipo de cuenta se infiere del nombre; no se pudo confirmar con Apple.

| App | Qué es | Categoría |
|---|---|---|
| MedicAdmin | Expediente clínico para consultorios en México | Medical |
| MediSel | Expediente clínico; su ficha declara NOM-024 | Medical |
| Physioly | Sistema para fisioterapia | Medical |
| Smart Dentist | Clínica dental, datos en sus servidores | Productivity |
| Clinixa | Clínica dental | Medical |
| Patient Records: Anamnesis | Registro de pacientes | Productivity |
| Mi Consultorio Virtual | Consultorio | Productivity |

En todas, la persona vende su propio software a quien lo quiera usar. No publica la app de una institución.

El patrón de código abierto con servidor propio también tiene un precedente con persona física: las apps de Jellyfin las publica uno de sus mantenedores. Los demás proyectos de ese patrón publican con organización: Nextcloud, Home Assistant, Mattermost, Bitwarden, Moodle.

Las apps más parecidas a esta publican con organización: Hikma Health (expediente móvil sin conexión para ONG), REDCap Mobile y Tupaia MediTrak.

No se encontró ninguna app mexicana de tamizaje de cáncer de mama o cervicouterino, ni ninguna con una A.C. como vendedor.

## Lectura

Los dos grupos de casos no se contradicen. Apple rechaza cuando una persona publica el servicio de una institución, y deja pasar cuando una persona publica una herramienta propia que otros usan. Expediente Rosa es de código abierto y no pertenece a una sola organización, así que encaja en el segundo grupo siempre que la app y su ficha lo digan así.

No se encontró ningún caso documentado de una apelación ganada con cuenta individual. Por eso conviene entrar bien a la primera y no contar con apelar.

## Riesgos que quedan

| Riesgo | Qué tan serio | Cómo se reduce |
|---|---|---|
| Rechazo en la revisión pública por 5.1.1 (ix) | Posible | App genérica, sin institución; notas de revisión claras; plan B de convertir la cuenta |
| Responsabilidad personal por datos de salud | Serio si el desarrollador opera el servidor | Que la organización sea la responsable, con su aviso y contrato escrito; sin acceso personal a producción |
| Revisor sin poder entrar (guía 2.1) | Seguro si no hay demo | Servidor de demostración con datos inventados, siempre encendido |
| Una app sin versión publicada no se transfiere a otra cuenta | Seguro | Elegir bien el bundle id antes de la primera subida |
| La cuenta depende de una persona | Medio | Si no se renueva, la app sale de la tienda; las instaladas siguen. Los builds de TestFlight caducan a los 90 días |
| El nombre legal del desarrollador aparece como vendedor | Seguro | Se acepta, o se convierte la cuenta a organización |
| NOM-004, NOM-024 y COFEPRIS | Sin verificar | Recaen en quien presta el servicio de salud. Un registro que no diagnostica probablemente no es dispositivo médico, pero no hay criterio oficial encontrado. Preguntar a un abogado |

Sobre la ley de datos personales vigente desde marzo de 2025: responsable es quien decide el tratamiento y encargado quien trata los datos por su cuenta. Aparecer como vendedor en la tienda no convierte al desarrollador en responsable, pero sin contrato escrito y con acceso al servidor sí podría tratársele como tal. No se pudo leer el texto oficial, así que no se citan artículos.

## Si rechazan

- Convertir la cuenta individual en cuenta de organización. Hay que ser fundador de la organización y dar su D-U-N-S. Apple dice que el Team ID se conserva y que no afecta a los usuarios. En los casos reportados tardó de tres semanas a varios meses, a veces con las actualizaciones bloqueadas. Fuente: https://developer.apple.com/forums/thread/853310
- Que una organización usuaria publique su propia copia desde su cuenta, con su propio bundle id.
- No sirve abrir otra cuenta y resubir la misma app: hay un rechazo reportado por app duplicada.
- La distribución no listada y las apps personalizadas de Apple Business Manager pasan por la misma revisión. No evitan la regla.

## Lo que no se pudo verificar

- Varios hilos de los foros de Apple devolvieron error y solo se vio su resumen.
- Cómo explicaron a Apple su caso las apps de personas físicas que sí están publicadas.
- Si la revisión beta de TestFlight externo aplica 5.1.1 (ix).
- Si los probadores de TestFlight se conservan al convertir la cuenta.
- El texto oficial de la ley de datos personales y el monto de sus multas.
