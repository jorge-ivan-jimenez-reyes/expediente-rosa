<h1><img src="docs/diseno/mascota-saluda.svg" width="120" align="middle" alt="Mascota de Expediente Rosa: un expediente rosa que saluda"> Expediente Rosa</h1>

> **No usar con datos reales.** Es una demo con pacientes ficticias: las cuentas de la demo son públicas y en desarrollo Valkey no tiene contraseña. No la publiques en internet. Los detalles están en [`SECURITY.md`](SECURITY.md).

Expediente digital por paciente para las jornadas de tamizaje de cáncer de mama y cervicouterino de EIRA Movimiento Rosa A.C. Responde al Reto 1 de EIRA en el Nerdearla Vibeathon CDMX, 21 de noviembre de 2026.

Todos los datos de este repositorio son ficticios.

| Buscar con coincidencias | Expediente con visitas | Próxima jornada en el teléfono |
|:-:|:-:|:-:|
| <img src="docs/diseno/capturas/buscar-v2-buscar-resultados-p3.png" width="200" alt="Buscar: «Ma. Guadalupe Hdz Velasquez, 51» encuentra a María Guadalupe Hernández Velázquez con puntaje 100 y sus razones"> | <img src="docs/diseno/capturas/reto1-expediente-medico.png" width="200" alt="Expediente visto por el médico: dos visitas con sus estudios, BI-RADS y conducta"> | <img src="docs/diseno/capturas/mascota-jornada.png" width="200" alt="Jornada: San Martín Peras lista en el teléfono con 12 pacientes; sin señal, 3 registros por mandar"> |
| Leyendo una hoja de papel | Estados de la mascota | Panel: asistente de coordinación |
| <img src="docs/diseno/capturas/mascota-escanear-leyendo.png" width="200" alt="Escanear hoja: la app lee una hoja de registro de ejemplo"> | <img src="docs/diseno/capturas/mascota-estados.png" width="200" alt="Las cinco expresiones de la mascota: reposo, saluda, contenta, buscando y sin señal"> | <img src="docs/diseno/capturas/panel-asistente.png" width="240" alt="Asistente del panel: respuestas con cifras y folios redactadas por el modelo de Apple en la Mac"> |
| Panel: tablero | Panel: patología | Panel: jornadas programadas |
| <img src="docs/diseno/capturas/panel-tablero.png" width="270" alt="Tablero de Coordinación: personas, estudios y anormales por estado y comunidad"> | <img src="docs/diseno/capturas/panel-patologia.png" width="270" alt="Patología: papanicolaous por interpretar y clasificación Bethesda"> | <img src="docs/diseno/capturas/panel-jornadas-p2-guardada.png" width="270" alt="Jornadas programadas con pacientes con expediente y estudios pendientes por comunidad"> |

## El problema

EIRA lleva unos 80,000 estudios (mastografía, ultrasonido y papanicolaou) en tres años. Sus brigadas trabajan en comunidades rurales y pasan hasta 3 días sin señal. Enfermería y médicos registran en hojas de papel; digitalizarlas después cuesta mucho y llega tarde.

Cuando una paciente regresa, la reconocen solo por su nombre. Si un año la anotaron como «Ma. del Carmen López Hdz» y al siguiente como «María del Carmen López Hernández», nadie en la jornada ve sus estudios anteriores ni sabe si alguno salió anormal. Muchas no tienen CURP, así que tampoco sirve como llave.

El reto pide demostrar cuatro cosas: alta de una paciente ficticia, búsqueda con detección de coincidencias, segunda visita con su historial y trabajo sin conexión que se pueda verificar.

## Qué hay en el repositorio

- **App de iPhone y iPad** (`ios/`): SwiftUI y SwiftData en iOS 26. Funciona completa sin señal. Vision lee las hojas de papel en español y Foundation Models, el modelo de Apple que corre dentro del teléfono, solo separa los datos de la paciente en hojas de cualquier formato; lo demás son reglas y plantillas. Roles en la app: Enfermería, Médico y Coordinación. En iPad gira a cualquier orientación y el contenido queda en una columna centrada.
- **API** (`api/`): Hono sobre Node 24 con Valkey. Junta lo que mandan las brigadas, detecta duplicados entre teléfonos y lleva el seguimiento de anormales, las jornadas programadas y la bitácora. La imagen `valkey/valkey-bundle` trae valkey-search, que la API usa para buscar pacientes por similitud del nombre.
- **Panel web** (`panel/`): HTML, CSS y JavaScript sin build, servido por la misma API en `/panel`. Coordinación ve el tablero por estado y comunidad, programa jornadas, lleva el seguimiento de anormales, revisa la bitácora y le pregunta al asistente. Patología ve los papanicolaous por interpretar y captura el resultado Bethesda.
- **Asistente** (`asistente/`): binario Swift opcional, apagado por defecto, que usa Foundation Models en la Mac de la API para redactar las respuestas del asistente de coordinación.

Además de lo que pide el reto:

- **Jornadas programadas.** Coordinación programa en el panel la comunidad, la fecha y el equipo. La app muestra las jornadas de los próximos 30 días y baja sola a las pacientes de cada comunidad: al abrirse, cuando la señal vuelve y en segundo plano cuando iOS la despierta. «Bajar», a mano, sigue disponible.
- **Leer la hoja de diagnóstico.** En «Agregar estudio», «Escanear hoja» abre la cámara, o eliges una foto, y llena tipo de estudio, BI-RADS o Bethesda, referencia y notas. Usa Vision y reglas fijas, así que funciona sin Apple Intelligence. El médico revisa antes de guardar.
- **Asistente de coordinación.** En el panel, Coordinación pregunta en español y recibe una respuesta corta con cifras y folios. La API calcula las cifras y responde con una redacción fija; si se activa, el modelo de Apple las redacta en la Mac (detalle más abajo).
- **Bitácora con folio y nombre.** Cada entrada muestra el folio de la paciente y quién capturó, por ejemplo «Rocío (Enfermería)». El nombre se escribe una vez en la tarjeta «Quién ve qué» de la pestaña Jornada; en el panel sale del nombre con que se entra.

## El recorrido de una brigada

1. Antes de salir, con señal: Coordinación programa la jornada en el panel y el teléfono baja solo a las pacientes que ya vinieron a esa comunidad, con su historial. También se puede elegir estado y comunidad en Jornada y tocar «Bajar».
2. En la comunidad, sin señal: Enfermería busca por nombre y edad. «Es ella» abre su expediente; «Es nueva» pide datos mínimos, con la edad o la fecha de nacimiento, y la firma del consentimiento.
3. El médico ve el historial (resultado, BI-RADS, conducta) y registra los estudios de hoy, a mano o leyendo la hoja con la cámara. El papanicolaou queda «En laboratorio».
4. Al volver la señal la app sincroniza sola; «Sincronizar» lo hace a mano. Si el servidor no aceptó un registro, sigue en «Por mandar» con su motivo: ahí se corrige, se vuelve a intentar o, si no tiene remedio, se descarta con confirmación. Los demás siguen su camino. Lo que se reenvía no se duplica; los posibles duplicados y los cambios en conflicto van a Revisión, donde Coordinación decide.
5. Al salir de la cuenta, el teléfono borra las pacientes y las firmas que ya se mandaron y deja lo pendiente. Antes avisa si falta algo por mandar.
6. En el panel web, Coordinación ve personas, estudios y anormales por estado y comunidad. Patología interpreta cada papanicolaou; si sale anormal, entra a seguimiento con fecha límite.
7. Coordinación avisa a la paciente y la marca como avisada. La siguiente vez que la brigada baje esa comunidad, el teléfono ya trae el resultado.

El recorrido completo está en [`docs/happy-path.md`](docs/happy-path.md).

## Cómo correrlo desde cero

### Requisitos

- Docker con Compose. Levanta Valkey, sin publicar su puerto, y la API en el 8787 de esta máquina, que tiene que estar libre.
- Node 24 y pnpm 10 para cargar los datos ficticios (`corepack enable` instala la versión fijada en `api/package.json`).
- Para la app: una Mac con Xcode 26 o posterior, [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`) y el simulador de iPhone 17 con iOS 26.

### 1. API y Valkey

```bash
git clone https://github.com/jorge-ivan-jimenez-reyes/expediente-rosa.git && cd expediente-rosa
ORGANIZACION=eira docker compose up -d   # sin ORGANIZACION atiende una fundación de ejemplo
curl http://localhost:8787/api/salud
# {"ok":true,"valkey":"PONG","cifrado":false}
```

La primera vez el contenedor de la API instala dependencias y tarda alrededor de un minuto en responder. `docker compose logs -f api` muestra cuando ya escucha.

### 2. Datos ficticios

```bash
cd api && pnpm install
docker compose exec api pnpm usuario demo   # cuentas de la demo
pnpm seed
```

El seed manda `seed/pacientes.json` por `POST /api/sync`, el mismo camino que usa el teléfono al volver la señal. Carga 40 pacientes de tres comunidades (San Martín Peras, Oaxaca; Metlatónoc, Guerrero; Huejuquilla el Alto, Jalisco), 40 visitas y 51 estudios. De esos estudios, 8 salieron anormales y 7 papanicolaous esperan al patólogo. Entre las pacientes hay 6 pares de la misma señora escrita distinto («Bertha Vázquez» y «Berta Basquez», «Guadalupe Martínez Cruz» y «Lupe Mtz») y 2 casos de madre e hija con el mismo nombre completo. Al terminar, el script revisa que los 6 pares estén en la cola de duplicados y que las madres e hijas no.

Se puede correr varias veces: la segunda, la API responde todo como repetido. Para otra API: `API_URL=http://otra-ip:8787/api pnpm seed`. Para borrar todo y empezar de cero: `docker compose down -v`.

Para revisar a mano:

```bash
TOKEN=$(curl -s -X POST localhost:8787/api/sesion -H 'content-type: application/json' \
  -d '{"usuario":"coordinacion","contrasena":"demo-rosa-2026"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')
curl -H "authorization: Bearer $TOKEN" http://localhost:8787/api/estadisticas
curl -H "authorization: Bearer $TOKEN" 'http://localhost:8787/api/buscar?nombre=Eulalia&apellidoPaterno=Garsia&apellidoMaterno=Luna&edad=67'
```

### 3. Panel web

Nombre, logo, colores, etiquetas, formulario, consentimiento y plazos salen de un archivo de `panel/organizaciones`, sin tocar código: [docs/despliegue.md](docs/despliegue.md#la-organización). Los que vienen en el repo traen textos de consentimiento ficticios y reglas clínicas sin validar, y el panel lo avisa.

Abre http://localhost:8787/panel. Entra con `coordinacion` (tablero, seguimiento, conflictos y bitácora) o `patologia` (muestras por interpretar), contraseña `demo-rosa-2026`. En la app de iPhone, `enfermera`, `medico` o `coordinacion` con la misma contraseña. El rol sale de la cuenta y su nombre queda en la bitácora.

### 4. App de iPhone

```bash
cd ios && xcodegen && open ExpedienteRosa.xcodeproj
```

Elige el simulador iPhone 17 y corre el esquema `ExpedienteRosa`. En el simulador la app llega sola a la API en `http://localhost:8787/api`.

«Simular sin señal», el campo «Servidor» y las hojas de «Ejemplo» solo existen al correr desde Xcode en Debug; la versión de entrega no los trae.

Para probar sin señal en el simulador: pestaña Jornada, activa «Simular sin señal». Da de alta pacientes o agrega estudios y el contador de pendientes sube. Apaga el interruptor y toca «Sincronizar»: el contador baja a cero y `/api/estadisticas` muestra los registros nuevos. Si sincronizas otra vez, el servidor responde que todo era repetido.

Para un iPhone físico:

1. En `ios/project.yml` cambia `DEVELOPMENT_TEAM` por tu equipo de firma y vuelve a correr `xcodegen`.
2. Conecta el iPhone a la misma red Wi-Fi que la Mac, en una red de confianza, y abre la API a esa red con `API_BIND=0.0.0.0 docker compose up -d`. Saca la IP de la Mac con `ipconfig getifaddr en0`. Al terminar, `docker compose up -d` la vuelve a cerrar.
3. En la app: Jornada → Servidor → escribe `http://<IP de la Mac>:8787/api` → «Usar servidor», y vuelve a entrar. Con registros sin mandar no deja cambiar. También se puede cambiar `API_URL_DISPOSITIVO` en `ios/Config/Debug.xcconfig` antes de correr `xcodegen`. Para subir a TestFlight: [docs/testflight.md](docs/testflight.md).
4. Para cortar la señal usa modo avión o el mismo «Simular sin señal».

### Pruebas

```bash
# Las pruebas de la API usan Valkey en localhost:6379, bases 1 a 15, y las limpian.
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d valkey
cd api && pnpm test
cd ios && xcodebuild test -scheme ExpedienteRosa -destination 'platform=iOS Simulator,name=iPhone 17'
```

El panel web tiene pruebas de punta a punta con Playwright, que corren en cada PR: `scripts/e2e-local.sh` las corre aquí y [docs/e2e.md](docs/e2e.md) dice cómo ver el reporte.

`ProtocoloTests` prueba el contrato común contra un servidor falso que cumple `contrato/ejemplos/protocolo-1.json`: no sustituye a la prueba con la API real. `almacen-v1-cola.store` es un almacén del esquema anterior con cola pendiente y prueba que nadie pierde nada al actualizar.

Dos grupos de la app van aparte:

```bash
# contra una API de pruebas con las cuentas de la demo; deja pacientes ficticias en ella
TEST_RUNNER_API_PRUEBAS=http://localhost:8787/api xcodebuild test -scheme ExpedienteRosa -destination 'platform=iOS Simulator,name=iPhone 17' -only-testing:ExpedienteRosaTests/SyncTests
# y la restauración de un respaldo: agrega TEST_RUNNER_VALKEY_PRUEBAS. Regresa la base entera, así que va contra un Valkey desechable:
#   docker run -d --rm -p 127.0.0.1:6414:6379 valkey/valkey-bundle:8 valkey-server --save '' --enable-debug-command yes
# TEST_RUNNER_VALKEY_PRUEBAS=127.0.0.1:6414
# con el modelo de Apple, en un iPhone con Apple Intelligence: el simulador dice que lo tiene y a veces falla
xcodebuild test -scheme ExpedienteRosa -testPlan ModeloReal -destination 'platform=iOS Simulator,name=iPhone 17'
```

## Sin Apple Intelligence

Todo funciona. Alta, búsqueda con coincidencias, historial, sincronización, duplicados, conflictos y lectura de hojas corren sin el modelo. Las razones de una coincidencia salen del motor, el resumen del historial es una plantilla con lo guardado y el dictado se lee con reglas y queda completo en la nota. La lectura de hojas usa Vision y reglas: «Escanear» saca los datos de la paciente y los estudios previos, y «Escanear hoja», en el expediente, llena el estudio de hoy (tipo, BI-RADS o Bethesda, referencia y notas). El modelo solo ayuda a separar nombre, edad y comunidad en hojas de otro formato, y lo que proponga se descarta si no está en el texto que leyó Vision. Lo que no está claro en el papel queda vacío y señalado, y quien captura revisa antes de guardar. Vision también se equivoca con letra a mano: por eso cada estudio leído muestra el renglón del que salió.

## Asistente de coordinación

En el panel, Coordinación pregunta en español («¿Cuántas mujeres de San Martín Peras tienen un BI-RADS 4 sin atender?», «Resume la jornada de hoy», «¿Qué pasó con Eulalia?») y recibe una respuesta corta con cifras y folios. Los folios llevan a Seguimiento o a Patología, y «Datos usados» muestra la tabla de donde salió.

Las cuentas las hace la API y, por defecto, también la respuesta: una redacción fija con esas cifras, sin ningún modelo. El panel la marca «Sin modelo: cifras directas». Ningún dato sale a la nube.

El modelo de Apple (Foundation Models) es opcional: corre en la misma Mac que la API y solo cambia la redacción. La API compara lo que escribe con la respuesta ya calculada y ante la duda lo descarta y muestra la redacción fija. Descarta una cifra, un plazo, una clasificación o un folio cambiados o puestos en otra paciente, también si el número va con letra; una negación que cambia el dato; un folio, un resultado, un seguimiento o una jornada que falte; y cualquier afirmación que no esté en los datos, como «está sana». Por eso también se pierden redacciones correctas pero muy distintas.

Para compilarlo hace falta una Mac con macOS 26 o posterior y Apple Intelligence encendido:

```bash
cd asistente && swift build -c release
# binario: asistente/.build/release/asistente (la API lo busca ahí; otra ruta: ASISTENTE_BIN)
echo '{"pregunta":"¿Cuántas hay?","contexto":"RESPUESTA CALCULADA: 2 pacientes.","organizacion":"Fundación Ejemplo"}' | .build/release/asistente
```

Compilarlo no lo activa. Hay que arrancar la API, fuera de Docker, con `ASISTENTE_MODELO=1`; con cualquier otro valor, o sin la variable, el binario no se ejecuta:

```bash
docker compose stop api
cd api && ASISTENTE_MODELO=1 pnpm start
```

Al arrancar así, la API precalienta el modelo. La primera respuesta en frío puede tardar 20 a 30 s; las siguientes, de 2 a 8 s. Si está activado pero no hay Apple Intelligence o el binario falla, sale la redacción fija y el panel dice por qué.

`pnpm evaluar` mide el asistente con gente ficticia: preguntas con faltas de ortografía, folios que no existen, comunidades parecidas e instrucciones metidas en un nombre, y miles de redacciones dañadas a propósito, que deben descartarse todas. Con el modelo activado y el binario compilado, corre además el modelo real; `--ver` enseña lo que se descartó. El banco está en `api/test/banco-asistente.ts`.

```bash
cd api && pnpm evaluar
ASISTENTE_MODELO=1 pnpm evaluar --ver
```

El 23-dic-2026, en una Mac con macOS 27.3.1, el modelo real redactó las 37 preguntas del banco: 2 salieron idénticas a la redacción fija y 35 se descartaron, entre ellas una que puso en San Martín Peras un vencido que no lo está. Hoy activarlo no cambia lo que se lee en el panel; solo agrega espera.

Para desplegarlo con el modelo hay dos caminos. El primero es una Mac en la oficina de coordinación con la API, Valkey y el binario; el panel se abre desde la red de la oficina. El segundo deja la API en la nube y el asistente en la Mac de coordinación: esa Mac corre su propia API apuntando al mismo Valkey (`VALKEY_URL`) y es la única que llama al modelo. En los dos casos los datos de salud solo se leen en una máquina de la organización.

## Credenciales

Las cuentas de la demo usan la contraseña pública `demo-rosa-2026`; para una cuenta real, `pnpm usuario` en `api/` explica cómo crearla. No hay llaves de terceros porque la IA corre en el teléfono y, para el asistente, en la Mac de la API. Las variables de la API están en `.env.example` y los valores por defecto sirven para correrlo en local: `VALKEY_URL` (`redis://localhost:6379`) y `PORT` (`8787`). `ASISTENTE_MODELO` viene vacía: el modelo del asistente está apagado y solo `1` lo activa.

`CLAVE_DATOS` es opcional: una llave de 32 bytes en base64 que cifra en reposo, con AES-256-GCM, la nota de cada estudio y el consentimiento. Sin ella la API guarda en claro y lo avisa en el log. `docker-compose.yml` la toma del ambiente o de `.env`, igual que `NODE_ENV` y `PROXY_CONFIANZA`. Para probar el cifrado, genera la llave una sola vez en `.env`, que Git ignora:

```bash
echo "CLAVE_DATOS=$(openssl rand -base64 32)" >> .env
docker compose up -d
curl http://localhost:8787/api/salud      # "cifrado":true
```

Guarda esa llave: lo que se cifró con ella no se puede leer con otra.

## Privacidad

- **Datos mínimos.** Nombre, apellidos, edad o fecha de nacimiento y comunidad. No se piden dirección, teléfono ni CURP.
- **Consentimiento firmado.** La Ley Federal de Protección de Datos Personales en Posesión de los Particulares (DOF, 20 de marzo de 2025) pide consentimiento expreso y por escrito para datos de salud. El texto lo pone cada organización y el teléfono lo guarda para usarlo sin señal; si nunca lo ha bajado, no se puede dar de alta. La paciente firma en la pantalla y sin firma no se guarda. El trazo viaja al servidor con la versión y la huella del texto que leyó; la copia del teléfono se borra a los 7 días de confirmada.
- **IA en el teléfono y en la Mac.** Leer hojas no manda datos de salud a ningún servicio en la nube. El asistente del panel responde sin modelo; si se activa, usa el de Apple en la misma Mac que la API.
- **Roles.** Enfermería captura y no ve resultados. Médico ve el historial y agrega estudios. Coordinación revisa duplicados, conflictos, seguimiento y bitácora. Patología ve la identificación de la paciente y sus papanicolaous. El rol sale de la cuenta con la que se entra y el servidor decide qué recibe: al teléfono de enfermería no le llegan resultados, solo qué estudios faltan por avisar. Si una cuenta de enfermería sube un papanicolaou ya con resultado, espera a patología y lo que decía el teléfono queda aparte. El detalle está en [`SPEC.md`](SPEC.md#qué-recibe-cada-rol).
- **La sesión del iPhone.** El token y la cola son del servidor con que se crearon: con registros sin mandar no se cambia de servidor, y al cambiar se borra lo bajado y se vuelve a entrar. Si el servidor contesta que la sesión ya no vale, la app se tapa hasta entrar con la misma cuenta; lo capturado y lo que se estaba escribiendo siguen ahí. Sin señal funciona igual.
- **Nunca se fusiona solo.** El servidor propone posibles duplicados; unir dos expedientes lo decide una persona, y la ficha unida queda marcada, no se borra.
- **Bitácora sin datos clínicos.** Registra quién hizo qué, cuándo, desde qué dispositivo y el folio de la paciente, sin resultados, clasificaciones, notas ni valores de campos. De las consultas al asistente guarda solo quién preguntó, sin la pregunta ni la respuesta.
- **Cifrado en reposo** de notas y consentimiento con `CLAVE_DATOS`.

## Datos ficticios

- `seed/pacientes.json`: las 40 pacientes del seed.
- `docs/hojas-ejemplo/`: hojas de registro con el formato de EIRA llenadas con datos inventados (revisión mamaria, citología y las hojas de Eulalia García Luna). Sirven para probar «Escanear» con la cámara; en Debug la app trae copias en «Ejemplo».

## API

Todo va bajo `/api`. El detalle de cada respuesta está en [`SPEC.md`](SPEC.md#endpoints).

| Ruta | Para qué |
|---|---|
| `POST /sync` | El teléfono manda altas, visitas, estudios y cambios juntados sin señal |
| `GET /pacientes?comunidad=` · `GET /pacientes/:id` | «Bajar» antes de salir; una paciente con visitas y estudios |
| `GET /buscar?nombre=&apellidoPaterno=&edad=&comunidad=` | Coincidencias con puntaje y razones (valkey-search o sets por bloque) |
| `GET /duplicados` · `POST /duplicados/resolver` | Cola de posibles duplicados; unir o separar |
| `GET /conflictos` · `POST /conflictos/:id/resolver` | Lo que chocó: cambios sobre una versión vieja, o el mismo registro con otro contenido |
| `GET /decisiones` | Uniones y separaciones en orden, para los teléfonos |
| `GET /seguimiento` · `POST /seguimiento/:id/atendido` | Anormales pendientes, vencidos primero; a enfermería, todo lo que falta avisar |
| `GET /patologia` · `POST /estudios/:id/interpretacion` · `POST /estudios/:id/avisado` | Papanicolaous por interpretar, resultado Bethesda y aviso a la paciente |
| `GET /resumen?estado=&comunidad=` | Personas, estudios y anormales por estado y comunidad |
| `GET /jornada/:comunidad` · `GET /jornada/:comunidad/en-vivo` | Conteo del día; en vivo por Server-Sent Events |
| `GET /bitacora` · `GET /estadisticas` · `GET /salud` | Bitácora, totales y estado de la API |
| `GET /bitacora/lecturas` | Quién leyó qué ficha y cuándo; solo coordinación. Ver [`docs/despliegue.md`](docs/despliegue.md#bitácora-de-lecturas) |
| `POST /asistente` | Pregunta en español; responde con cifras de la API en una redacción fija o, si se activa, del modelo de Apple |

Valkey guarda cada paciente en un hash con versión, los estudios en listas y las visitas en un sorted set por fecha. Las llaves de envío van con `SET NX` y caducan en 30 días, y así un reenvío no duplica. Hay sets por apellido fonético y por apellido más año para comparar solo contra candidatas probables, y un índice vectorial de valkey-search sobre trigramas fonéticos del nombre. Duplicados, seguimiento, conflictos y muestras por interpretar van en sorted sets; la bitácora en un stream, y el conteo en vivo de la jornada en un canal pub/sub por comunidad. La lógica de coincidencias está en `api/src/coincidencias.ts` y sus puertos en `ios/ExpedienteRosa/Coincidencias/` y `android/nucleo/`; los tres dan el mismo resultado con los casos de `contrato/casos-coincidencias.json`.

## Estructura

```
api/src/                 API Hono: rutas, coincidencias, búsqueda, cifrado, asistente
asistente/               binario Swift opcional con Foundation Models que redacta las respuestas del asistente
api/scripts/seed.ts      carga de datos ficticios por POST /api/sync
api/test/                pruebas (vitest)
contrato/                casos de coincidencias, JSON Schema de /api/sync y ejemplos, para todos los clientes
android/                 app nativa en Kotlin y Compose, sin probar en teléfono físico (ver android/README.md)
ios/project.yml          proyecto XcodeGen
ios/ExpedienteRosa/      app: Modelo, Sync, Coincidencias, Inteligencia, Pantallas, Recursos
ios/ExpedienteRosaTests/ pruebas XCTest
panel/                   panel web de Coordinación y Patología
seed/                    pacientes.json
docs/                    recorrido, pitch, texto y galería de Devpost, presentación, diseño y hojas de ejemplo
SPEC.md                  problema, roles y contrato de la API
ORQUESTACION.md          reparto del trabajo y bitácora de verificación
docker-compose.yml       Valkey (valkey-bundle) y la API
```

## Licencia

MIT. Ver [LICENSE](LICENSE).
