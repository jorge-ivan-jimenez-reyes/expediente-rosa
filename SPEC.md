# Expediente Rosa: definición del problema y reparto

## Problema (Reto 1 de EIRA)

- EIRA hace jornadas de tamizaje (mastografía, ultrasonido, papanicolaou) en comunidades rurales. Lleva ~80,000 estudios en 3 años.
- El equipo pasa **hasta 3 días sin señal**.
- Registran enfermería y médicos **en hojas de papel**. Digitalizarlas después sale caro y no llega a tiempo.
- Cuando una paciente regresa, la reconocen solo por su nombre y **nadie ve su historial**.

Queremos que una paciente que regresa sea reconocida aunque su nombre esté escrito distinto y que su historial esté a la mano, sin internet.

## Lo que la demo tiene que probar (lo pidió EIRA)

1. Alta de una paciente ficticia.
2. Búsqueda con detección de coincidencias.
3. Segunda visita con su historial.
4. Simulación verificable sin señal → sincroniza al volver.

## Usuarios (cada quien entra con su cuenta; el rol sale de la cuenta)

| Rol | Qué hace |
|---|---|
| Enfermería | Busca, da de alta, toma consentimiento firmado, escanea hojas viejas |
| Médico | Ve el expediente y el resumen, agrega estudios y resultados |
| Coordinadora | Revisa posibles duplicados del servidor: une o separa |
| Patología | Interpreta los papanicolaous en el panel |

## Pantallas (app iOS, SwiftUI + SwiftData, iOS 26)

1. **Inicio:** rol, estado de señal, número de pendientes por sincronizar, botón «Preparar jornada» (baja las pacientes de la comunidad) y botón «Sincronizar».
2. **Buscar:** nombre, apellidos, edad o fecha y comunidad. Muestra coincidencias con puntaje y las razones del motor. Desde ahí: «Es ella» → Expediente, o «Es nueva» → Alta.
3. **Alta + consentimiento:** campos mínimos, texto de consentimiento fijo y firma en pantalla (PencilKit). Sin firma no se guarda. Se genera ID (UUID) y folio corto sin señal.
4. **Escanear hoja:** foto → Vision (es-MX) → Foundation Models separa los datos de la paciente y las reglas sacan los estudios previos; lo que no está en el papel queda vacío y señalado → la enfermera revisa y confirma → Alta prellenada.
5. **Expediente:** datos, lista de estudios, resumen con plantilla (el último de cada tipo, los anormales y lo pendiente, con fecha) y «Agregar estudio» (solo Médico).
6. **Duplicados:** cola de `/api/duplicados` con las dos fichas lado a lado y botones Unir / Son distintas.

Si Foundation Models no está disponible (simulador o iPhone sin Apple Intelligence), todo funciona igual; las hojas se leen solo con reglas.

## Privacidad (criterio del jurado)

- Datos mínimos: no se piden dirección, teléfono ni CURP.
- Consentimiento expreso y firmado: la LFPDPPP 2025 lo pide así para datos de salud.
- La IA corre en el teléfono: los datos de salud no salen a la nube para usar el modelo.
- Cada rol ve solo lo que necesita: enfermería no ve resultados. Lo decide el servidor: a su teléfono no le llegan (ver «Qué recibe cada rol»).
- Solo datos ficticios.

## Arquitectura

- **iOS:** SwiftData local + cola de eventos (`alta`, `estudio`), cada uno con una llave UUID única. `POST /api/sync` al volver la señal.
- **API** (`api/`, ya hecha y probada): Hono + Valkey.
  - Endpoints: `POST /api/sync`, `GET /api/pacientes?comunidad=`, `GET /api/pacientes/:id`, `GET /api/duplicados`, `POST /api/duplicados/resolver`, `GET /api/estadisticas`.
  - Valkey guarda pacientes (hash), estudios (lista), índice de coincidencias (sets por apellido fonético + año), envíos ya aplicados (`SET NX`), cola de duplicados (sorted set) y bitácora (stream).
- **Coincidencias:** `api/src/coincidencias.ts`. Las versiones en Swift y Kotlin deben dar el mismo resultado; los casos de `contrato/casos-coincidencias.json` son la referencia.

## Fuera de alcance hoy

WhatsApp, entrega de resultados en PDF (reto 4), panel web y despliegue en la nube (si sobra tiempo, la API va en un EC2).

## Reparto por agente (carpetas separadas, nadie pisa a otro)

| Agente | Carpeta | Entrega |
|---|---|---|
| 0. Esqueleto (yo, antes de repartir) | `ios/project.yml`, `ios/ExpedienteRosa/Modelo/` | Proyecto XcodeGen que compila, modelos SwiftData y contrato de la API en Swift |
| 1. Datos y sync | `ios/ExpedienteRosa/Sync/` | Cola de eventos, envío a `/api/sync`, «Preparar jornada», estado de señal |
| 2. Coincidencias Swift | `ios/ExpedienteRosa/Coincidencias/` | Puerto de `coincidencias.ts` con los mismos casos de prueba en XCTest |
| 3. Inteligencia | `ios/ExpedienteRosa/Inteligencia/` | Vision + Foundation Models: escanear hoja y leer el dictado; el modelo solo separa los datos de la paciente de una hoja, con respaldo sin modelo |
| 4. Pantallas: **Jorge**, no un agente | `ios/ExpedienteRosa/Pantallas/` | Las 6 pantallas, selector de rol, consentimiento con firma |
| 5. Entrega | `README.md`, `seed/`, `docs/` | Datos ficticios (incluye pares de la misma señora escrita distinto), README para correrlo, texto de Devpost y guion del pitch de 2 min |

Orden: el 0 primero (15 min). Después 1, 2, 3 y 5 en paralelo. El 4 arranca con los modelos del 0 y conecta lo de los otros al final.

## Contrato común de las plataformas

Lo que servidor, iPhone, Android, PWA y panel tienen que cumplir igual. Completa el protocolo 1; donde contradiga a otra sección, vale esta. Ejemplos ejecutables: `contrato/ejemplos/protocolo-1.json` y `contrato/casos-edad.json`.

### Reglas que no dependen de la plataforma

- Nada capturado se pierde ni se pisa en silencio. Lo que choca se guarda completo y lo decide una persona.
- Un evento sale de la cola solo con `aplicado`, `repetido` o `conflicto`. Con `rechazado` se queda y se ve en pantalla.
- Lo que un rol no puede ver tampoco se guarda en su teléfono.
- Si el servidor no manda `resultado`, la pantalla lo dice. No es «normal», ni «pendiente», ni «no hay».

### Mismo id, otro contenido

Un alta, estudio, visita o consentimiento con un `id` que ya existe y otro contenido, o una corrección con una `llave` ya usada y otro contenido, contesta `{ estado: 'conflicto', conflictoId }`. No contesta `repetido`. Si falta un dato que ya se había guardado, también es otro contenido, salvo `etapa` y `edadEn`: cuando faltan los pone el servidor, y se conserva lo guardado. El reenvío de ese mismo contenido da el mismo `conflictoId`. Lo propuesto se guarda completo, con las notas y la firma cifradas.

`GET /conflictos` agrega `tipo: 'correccion' | 'alta' | 'estudio' | 'visita' | 'consentimiento'` y los motivos `contenido-distinto` y `ficha-unida`. En `estudio`, `visita` y `consentimiento` vienen `propuesto` y `actual` completos, sin los trazos de la firma, y `campos: []`. Con `firmaDistinta: true` si las firmas no son la misma, y con `pacienteActual` (id, folio, nombre, apellidos, comunidad) si lo que ya estaba es de otra paciente: hay que decirlo en pantalla.

| `tipo` | Aceptar | Rechazar |
|---|---|---|
| `correccion`, `alta` | Aplica los campos propuestos que se pueden corregir. Lo que no venía (`propuesto: null`) no se borra | No cambia nada |
| `estudio`, `visita`, `consentimiento` | Lo agrega como otro registro, con id nuevo. Nunca reemplaza al que estaba | No cambia nada |

Las dos dejan bitácora y conservan lo propuesto.

### Correcciones sobre una ficha que se unió

Si la ficha nombrada ya se unió, un campo se aplica en la viva solo si la viva tiene hoy el mismo valor que tenía la nombrada. Si alguno difiere, toda la corrección queda en conflicto con motivo `ficha-unida`. La edad se compara por el año de nacimiento que da: la misma, preguntada otro día, no es otro dato.

### Uniones y separaciones

`GET /decisiones?desde=<cursor>&limite=500` (enfermería, médico y coordinación) → `{ epoca, decisiones: [{ cursor, tipo: 'unir' | 'separar', a, b, cuando }], cursor, hayMas }`, de la más vieja a la más nueva. Sin `desde`, desde el principio. En `unir` queda `a`. Solo trae ids. La decisión y su renglón en esta lista se escriben juntos o no se escriben. `cursor` es opaco; si la lista viene vacía, es el mismo `desde`. Un `desde` que no es un cursor de esta lista, aunque tenga renglones después, contesta 400 `{ error, reiniciar: true }`: el cliente olvida el cursor y empieza de cero.

El cliente, en cada sincronización, pide desde su último cursor y aplica las que tocan fichas que tiene:

- `unir`: `b` apunta a `a`; sus estudios, visitas y lo que siga en la cola se ven en `a`. Lo que está en la cola viaja con su id original: el servidor redirige. Si no tiene `a`, la pide con `GET /pacientes/:id`.
- `separar`: el par deja de proponerse.
- El cursor se guarda en la misma transacción que las decisiones aplicadas. Aplicar dos veces la misma no cambia nada.
- Si llega un `tipo` que el cliente no conoce, no avanza el cursor y pide actualizar la app.
- Si una decisión tomada en el teléfono choca con la del servidor, vale la del servidor y se avisa a quien la tomó.

Al unir, cada estudio, visita y consentimiento que se mueve guarda `fichaOriginal`, para que una unión equivocada se pueda deshacer.

### Época

`epoca` identifica a la base. Nace al azar y cambia al restaurar un respaldo. Viene en `POST /sync` con `protocolo: 1`, en `GET /decisiones` y en la cabecera `X-Epoca` de `GET /pacientes` y `GET /pacientes/:id`, también en un 304. Un respaldo restaurado no tiene lo que llegó después de hacerse, así que:

- El teléfono conserva 7 días los eventos ya confirmados.
- El teléfono manda en `POST /sync` la `epoca` que conoce. Si la base ya es otra, contesta 409 `{ error, epoca }` y no aplica ningún evento. Es opcional: sin ella se aplica todo, como en un teléfono nuevo.
- Si `epoca` cambia, vuelve a poner esos eventos en la cola, antes de lo que falta por mandar y en el orden en que se capturaron, olvida su cursor y sus `ETag`, y baja todo de nuevo. El servidor contesta `repetido` a lo que sí tenía.
- Mientras quede algo en la cola no borra ninguna ficha porque el servidor no la conozca.
- Antes de guardar una lista compara su `X-Epoca`. Si es otra, hace lo de arriba y la vuelve a pedir: así lo que falta en una lista nunca se borra por venir de otra base.
- Lo que bajó de otro teléfono queda en duda hasta que vuelva a bajar: a una visita así no se le cuelga un estudio nuevo.
- Al salir de la cuenta los confirmados se borran con lo demás.
- A una paciente que dio de alta otro teléfono y el servidor perdió, se le puede volver a registrar con su mismo `id` y `folio` y una firma nueva; lo que esperaba en la cola entra con esa alta. Solo si lo escrito no contradice ni borra lo que había: nombre y apellidos suenan igual (la misma normalización y fonética que las coincidencias, palabra por palabra, también con los apellidos volteados), el año de nacimiento no cambia por más de uno, la fecha es la misma, y siguen iguales el `idExterno` y la entidad, sin contar mayúsculas. Agregar lo que faltaba sí se puede. Lo que la organización ya no pregunta se queda como estaba. Si no, no se guarda: una homónima se quedaría con los estudios de otra. Un dato que estaba mal se corrige después. Casos: `contrato/casos-volver-a-registrar.json`.
- Una corrección lleva `visto`: lo que el teléfono tenía en cada campo que cambia, con `null` si no tenía nada y `edadEn` junto con `edad`. Se guarda al capturarla y no se recalcula. Si en la ficha hay hoy otro valor, es un conflicto `version-distinta` aunque `versionBase` coincida: tras restaurar, la misma versión puede ser otra historia. Es opcional para las apps de antes.

Es un texto opaco. Valkey: llave `epoca`. La API la crea al arrancar si falta y lo lee en cada respuesta; quien restaura un respaldo tiene que poner otro.

### Consentimiento

`GET /organizacion` trae `consentimiento: { version, titulo, parrafos: string[], ficticio }`, que es el vigente. El cliente lo guarda para usarlo sin señal y muestra ese texto, nunca uno propio. Con `ficticio: true` tiene que decir que es un texto de prueba.

Evento nuevo, que va en la cola después de su alta:

```json
{"tipo":"consentimiento","llave":"<uuid>","consentimiento":{"id":"<uuid>","pacienteId":"<uuid>","version":"2026-12-a","huellaTexto":"<sha256 hex de los párrafos unidos con un salto de línea>","aceptado":"2026-12-23T10:05:00-06:00","registradoPor":"Rocío Hernández","firma":{"metodo":"dedo","trazos":[[[0.1,0.2],[0.5,0.6]]]}}}
```

- `metodo`: `dedo` | `lapiz` | `mouse`. `trazos`: hasta 200 trazos y 5,000 puntos en total; cada punto es `[x, y]` entre 0 y 1. Los dos ejes se dividen entre el mismo número, el lado más largo del recuadro, y quien la dibuja usa la misma escala en los dos: una firma estirada ya no es la suya. Al menos un trazo avanza 0.02 en algún eje, o 0.0001 menos por el redondeo del cliente: un toque no es una firma.
- El servidor cifra firma y versión. Si la versión o la huella no son de la organización, lo guarda igual con `textoDesconocido: true`.
- `GET /pacientes` agrega `consentimientoVersion?` y `firmaGuardada: boolean`, que es `true` solo si la firma del último consentimiento está en el servidor: si se perdió al restaurar un respaldo, es `false`. `GET /pacientes/:id/consentimientos` (coordinación) trae todo y deja bitácora `consentimiento-consultado`.
- El teléfono puede borrar su copia de la firma cuando el evento se confirma y pasan los 7 días.

### Edad

`edad` es la que tenía en `edadEn` (`AAAA-MM-DD`), y `edadEn` siempre acompaña a `edad`. El teléfono manda las dos. Si falta `edadEn`, el servidor pone el día de `creada` en un alta y el de hoy en una corrección. Una fecha anterior a 2015 o posterior a mañana es de un reloj mal puesto: se usa la siguiente de esas, y si ninguna sirve, hoy.

- Año estimado de nacimiento: el de `nacimiento` si lo hay; si no, `año(edadEn) − edad`. Con esto se comparan pacientes y se arman las llaves de bloque: no depende del día en que se compara.
- Edad que se muestra: la cumplida hoy según `nacimiento`; si no lo hay, `edad` más los años completos desde `edadEn`.
- En una búsqueda, `edad` es la de hoy.

### Otros cambios

- `idEira` se llama `idExterno`. `GET /organizacion` trae cómo le dice cada organización en `etiquetas.idExterno`. Sin `protocolo` todavía se acepta `idEira`; con `protocolo: 1`, no.
- `GET /duplicados?limite=50&cursor=` → `{ pares, total, siguiente: string | null }`. Sin `limite`, 50. La cola puede cambiar entre páginas: un par no se repite, y uno nuevo puede no salir hasta volver a empezar.
- `GET /organizacion` → `{ nombre, nombreLegal?, logo?, colores?: { primario, sobrePrimario }, estados[], etiquetas: { idExterno }, consentimiento, formulario: { municipio, entidadNacimiento, idExterno }, estudios[], reglas: { version, validadas } }`. Cada campo del formulario es `oculto`, `opcional` u `obligatorio`. `estudios` son los tipos que esa organización captura. `reglas.validadas` es `false` mientras un médico de la organización no las firme.

## Endpoints

Todos bajo `/api`. Los nuevos (Carril C) solo agregan; los contratos de `sync`, `pacientes` y `duplicados` no cambiaron.

**503 `{ error, reintentable: true }`**, con `Retry-After`: no se guardó ni se leyó nada, y el cliente vuelve a intentar sin sacar nada de su cola ni cerrar la sesión. Pasa en dos casos:

- Mientras el servidor arranca y confirma que `CLAVE_DATOS` es la de esa base, en todas las rutas menos `GET /salud` y `GET /organizacion`. Por eso `GET /salud` en 200 no quiere decir que ya se pueda sincronizar.
- Si no dejan de unirse fichas mientras se lee, en `GET /pacientes`, `/pacientes/:id`, `/seguimiento`, `/seguimiento/incompletos`, `/patologia`, `/resumen` y `/jornadas`, y en `POST /asistente`. Lo que contestan es de antes o de después de una unión, nunca una mezcla: si hubo una en medio, la API lee otra vez, hasta cinco.

Sesión: `POST /sesion` con `{ usuario, contrasena }` → `{ token, cuenta: { login, rol, nombre, cedula? }, venceEnDias }` y una cookie para el panel; pide `Content-Type: application/json` (415 si no). También deja una cookie `dispositivo-…` de 180 días: ese aparato tiene su propio límite de intentos, y un ataque desde otro lado no lo bloquea. Se invalida con un cambio de contraseña, una baja, `cerrar-sesiones` o al restaurar un respaldo, que además deja todas las cuentas suspendidas hasta que alguien las reactive (`usuario lista` y `usuario reactivar`). Quién es el dueño de un token lo decide `identidad` en `api/src/index.ts`, lo único que cambiaría con un proveedor OIDC: solo dice el login, y el rol, los permisos y la firma en la bitácora salen siempre de la cuenta local. `GET /sesion` → la cuenta, y renueva la cookie. Con el encabezado opcional `x-cuenta: <login>`, cualquier ruta responde 401 si la sesión es de otra cuenta: la cookie es de todo el navegador. `DELETE /sesion` la cierra. Todo lo demás, salvo `/salud`, pide `Authorization: Bearer <token>` o la cookie. 401 sin sesión, 403 si el rol no puede, 429 tras demasiados fallos, 503 en `POST /sesion` si ya hay 100 personas esperando turno desde aparatos nuevos (un aparato conocido no hace esa fila), 413 si el cuerpo pasa de 16 KB (2 MB en `/sync`). Quien arma un lote cuida también su peso: caben 500 estudios, pero solo 8 firmas de 5,000 puntos; con 413 se parte. Los roles de cada ruta están en `api/src/index.ts`, en `solo(...)`. Donde una ruta de abajo acepta `autor`, `patologo` o `cedula`, la API los ignora y usa los de la cuenta. La excepción es `/sync`: ahí el autor es quien capturó sin señal, y la cuenta que lo subió queda aparte en `sincronizo`.

| Método y ruta | Devuelve |
|---|---|
| `POST /sync` | Con `protocolo: 1`, `{ protocolo, epoca, resultados[], posiblesDuplicados[] }`, o 409 si la base ya es otra: ver «Protocolo 1» y «Época». Sin él, `{ aplicados, repetidos, posiblesDuplicados[], conflictos[] }`, para la app ya instalada |
| `GET /pacientes?comunidad=` · `GET /pacientes/:id` | Paciente(s) con `estudios[]` (nota y consentimiento ya descifrados), según el rol. La lista sin `comunidad`, o con puros espacios, responde 400 `{ error }` |
| `GET /pacientes/:id/consentimientos` | Coordinación. `[{ id, pacienteId, fichaOriginal?, version, huellaTexto, textoDesconocido?, aceptado, registradoPor, sincronizo, firma }]`, del más viejo al más nuevo; de una ficha unida, los de la viva. `firma: null` si no se puede abrir con la `CLAVE_DATOS` actual. 404 si no existe. Valkey: hash `consentimiento:<id>` (`version`, `huellaTexto` y `firma` cifradas) + sorted set `paciente:<id>:consentimientos` (score = `aceptado`) |
| `GET /duplicados?limite=50&cursor=` · `POST /duplicados/resolver` | `{ pares: [{ llave, puntaje, razones, a, b }], total, siguiente }`, el puntaje más alto primero (`limite` 1–500; 400 si el cursor no sirve) · `{ ok }`. Body `{ a, b, decision: 'unir' \| 'separar' }`; al unir queda `a`. 400 si son la misma, 404 si alguna no existe, 409 si `a` ya se unió a otra o `b` a una distinta, si se quiere unir un par que alguien ya marcó como distinto, o separar uno que ya se unió; con `versiones: { a, b }` (opcional: las `version` que vio quien decide), 409 si alguna cambió desde entonces. El 409 dice por qué en `motivo`: `cambio`, `ya-unida` o `distintas`; repetir la misma decisión responde 200 y no cambia nada. Detalle en «Unir dos fichas» |
| `GET /decisiones?desde=&limite=500` | Ver «Uniones y separaciones». 400 si `limite` no va de 1 a 500. Lo distinto de `b` lo hereda `a` al unirlas, sale como otro `separar` y deja la cola si estaba. Valkey: stream `decisiones`. Al arrancar por primera vez se llena con las decisiones anteriores, con la fecha de la bitácora o, si no está ahí, la de ese arranque |
| `GET /seguimiento?comunidad=` | Estudios `anormal` sin atender, vencidos primero: `[{ estudioId, tipo, fecha, fechaLimite, resultado, interpretadoEn?, vencido, diasRestantes, avisadoEn?, paciente{id, folio, nombre, apellidos, comunidad} }]`. Avisar no la saca de la lista; atenderla sí. `paciente` es la de la ficha donde está el estudio. Límite = fecha del estudio + 15 días; si la fecha es futura, desde que llegó. Valkey: sorted set `seguimiento`. Enfermería recibe otra lista: todos los estudios `interpretado` sin avisar, normales y anormales, por fecha de toma: `[{ estudioId, tipo, fecha, etapa, paciente }]` |
| `POST /seguimiento/:estudioId/atendido` | Body `{ pacienteId, fechaLimite, resultado, interpretadoEn? }`, los que se vieron en la lista (`paciente.id`) → `{ ok }` y lo saca, junto con su renglón en la bitácora. 400 si falta `pacienteId` o `fechaLimite`; los otros dos solo faltan si la lista no los trae. 409 `{ motivo: 'cambio' }` si desde entonces llegó otro resultado o la ficha se unió a otra; 404 si no estaba |
| `GET /jornada/:comunidad?dia=AAAA-MM-DD` | Conteo del día (CDMX): `{ comunidad, dia, altas, estudios, porTipo{…}, anormales, duplicados }`. Enfermería no recibe `anormales`. Valkey: hash `jornada:<comunidad>:<día>` |
| `GET /jornada/:comunidad/en-vivo` | SSE: `estado` al conectar; luego `alta`, `estudio` con el conteo nuevo; `latido` cada 15 s. La cuenta se relee antes de cada mensaje: si su rol cambió manda el nuevo, y si ya no puede verlo se corta. Tenerlo abierto no renueva la sesión. A enfermería le llegan sin `resultado` ni `anormales`. Valkey: PUBLISH/SUBSCRIBE `canal:jornada:<comunidad>` |
| `GET /buscar?nombre=&apellidoPaterno=&apellidoMaterno=&edad=&nacimiento=&comunidad=&k=10` | `{ motor: 'valkey-search' \| 'bloques', resultados: [{ paciente, puntaje, razones, posible, distancia? }] }`. Con `valkey-bundle` (demo) usa KNN de valkey-search; si no (producción), los sets de bloque |
| `GET /estadisticas` | `{ pacientes, duplicadosPendientes, eventos, seguimientoPendiente, seguimientoVencido }` |
| `GET /salud` | `{ ok, valkey, cifrado }` |
| `GET /conflictos` | Lo que no se aplicó, más viejo primero: `[{ id, tipo, pacienteId, autor, dispositivo, creado, motivo: 'version-distinta' \| 'paciente-no-existe' \| 'contenido-distinto' \| 'ficha-unida', versionBase, versionActual, campos: [{ campo, propuesto, actual, alRecibir }], paciente{id, folio, nombre, apellidoPaterno, apellidoMaterno, comunidad} }]`. En un alta, `campos` trae los que se pueden corregir y eran distintos al llegar; como puede quedar vacío (cambió el folio, por ejemplo), también trae `propuesto` y `actual` completos. En lo que no es corrección, `versionBase` es 0. `propuesto` es `null` si está cifrado con otra `CLAVE_DATOS`. Valkey: hash `conflicto:<id>`, con lo propuesto y lo que había, cifrados salvo en una corrección, + sorted set `conflictos` (score = fecha) |
| `POST /conflictos/:id/resolver` | Body `{ decision: 'rechazar' }` o `{ decision: 'aceptar', visto: { pacienteId, version } }`, con el `pacienteId` y la `versionActual` que venían en `GET /conflictos` → `{ ok, version? }`. 409 `{ motivo: 'cambio' }` si la ficha cambió o se unió a otra desde entonces: no se guarda nada y hay que volver a mirar. Lo que cambia, la bitácora y el cierre entran juntos. Aceptar campos los pone encima de lo actual y sube `version`; aceptar un estudio o una visita lo agrega con el id del conflicto, y con las reglas del rol que lo subió (ver «Qué se acepta de un teléfono»). Los estudios de esa paciente que nombraban la visita con el id del teléfono salen con el nuevo `visitaId`, también los que lleguen después. El conflicto resuelto no caduca. 404 si ya no está pendiente; 409 si la paciente no existe; 503 si la `CLAVE_DATOS` actual no puede abrir lo propuesto |
| `GET /bitacora?limite=50&pacienteId=` | (Reto 1) Stream `eventos` con XREVRANGE, más nuevo primero (limite 1–500): `[{ id, cuando, tipo, autor, dispositivo, pacienteId, otraPacienteId?, estudioId?, visitaId?, conflictoId?, campos?, version?, sincronizo? }]`. En lo que llegó por `/sync`, `autor` es quien capturó según el teléfono y `sincronizo` el login de la cuenta que lo subió. `tipo`: alta, estudio, visita, actualizacion, conflicto, conflicto-aceptar, conflicto-rechazar, duplicado-unir, duplicado-separar, seguimiento-atendido. Sin datos clínicos: ni resultados, ni clasificación, ni notas, ni valores de campos (solo sus nombres) |

Cifrado en reposo: `consentimiento` y `nota` van con AES-256-GCM si hay `CLAVE_DATOS` (32 bytes base64); sin ella se guardan en claro y la API lo avisa en el log. La nota que queda en `declarado` se cifra igual.

### Qué recibe cada rol

Lo decide `vista` en `api/src/vista.ts`, con listas de campos permitidos: un campo nuevo no les llega a enfermería ni a patología hasta que se agregue ahí.

| Dato | Enfermería | Médico y coordinación | Patología |
|---|---|---|---|
| Ficha de la paciente | Completa | Completa | `id`, `folio`, nombre, apellidos, `edad` y `comunidad`. La edad es la de hoy, ya calculada |
| Visitas | Sí | Sí | No |
| Estudios | De todos los tipos, solo `id`, `pacienteId`, `tipo`, `fecha`, `registradoPor`, `visitaId`, `etapa`, `avisadoPor`, `avisadoEn` y `fichaOriginal` | Completos, con `declarado` si existe | Solo papanicolaous, completos salvo `declarado` |
| `GET /seguimiento` | Todo lo interpretado sin avisar, normal o anormal, sin motivo ni plazos | Lo que pide seguimiento, con motivo y plazos | 403 |
| Conteo de la jornada y tablero en vivo | Sin `anormales` ni `resultado` | Completo | 403 |
| `estudiosPendientes` de `GET /jornadas` | En laboratorio más interpretados sin avisar | En laboratorio más los de seguimiento | Igual que coordinación |

Enfermería puede marcar el aviso con `POST /estudios/:id/avisado`; la respuesta trae el estudio recortado.

### Qué se acepta de un teléfono

`POST /sync` no rechaza nada por permisos: responde 200 y `aplicados + repetidos` es igual a los eventos enviados. Lo que la cuenta no puede afirmar no se toma por bueno y queda en `declarado`, dentro del estudio: `{ resultado?, clasificacion?, conducta?, etapa?, nota? }`. No cambia al interpretar, avisar ni unir, salvo la nota y la clasificación: al interpretar, las que traía el estudio y se reemplazan pasan a `declarado`. La regla es `ajustarEstudio` en `api/src/estudio.ts` y usa el rol de la cuenta que sube:

- **Papanicolaou subido por enfermería:** siempre entra como `pendiente` y `en-laboratorio`. Si traía resultado, clasificación, conducta o etapa `interpretado` o `avisado`, todo eso y la nota pasan a `declarado`. Una nota sola se queda en `nota`.
- **Etapa `avisado`, de cualquier cuenta y tipo de estudio:** no se guarda; la etapa se deduce del resultado. Avisar solo se hace en `POST /estudios/:id/avisado`.
- **Papanicolaou de médico o coordinación:** con resultado, por ejemplo de una hoja anterior, se acepta. `interpretado` o `avisado` sin resultado va a la cola de patología.
- **Cualquier estudio `interpretado` sin resultado,** de cualquier cuenta: la etapa se deduce. No hay nada que avisar.
- **Una imagen o exploración con resultado** está `interpretado`, aunque el teléfono diga `tomado`.
- **Los demás estudios subidos por enfermería** conservan su resultado: el teléfono puede ser compartido con el médico.

Cola, seguimiento, contadores y tablero salen del estudio ya ajustado. Un reenvío se reconoce por la huella de lo que se recibió, así que cuenta como repetido aunque lo suba otra cuenta. Si se guardó antes de que hubiera huellas, se compara con lo guardado, y ante la duda queda en conflicto. Sin `protocolo`, lo mismo con otro contenido también queda en conflicto: cuenta en `repetidos` y sale en `conflictos`.

### Protocolo 1

`POST /sync` con `{ protocolo: 1, dispositivo, epoca?, eventos }` valida cada evento aparte y responde uno por uno, en el mismo orden:

- `{ llave, estado: 'aplicado' | 'repetido', porConfirmar? }`: el teléfono lo quita de su cola. `porConfirmar: true`: traía el resultado de un papanicolaou, o una conducta que pide seguimiento, que esta cuenta no puede afirmar; quedó en `declarado` hasta que patología lo lea, y hay que decirlo.
- `{ llave, estado: 'conflicto', conflictoId }`: también lo quita; decide coordinación. Un reenvío trae el mismo `conflictoId`.
- `{ llave, estado: 'rechazado', motivo, reintentable }`: se queda en la cola. Si no es reintentable, alguien tiene que corregirlo. Motivos: `campo-desconocido:<campo>`, `dato-invalido:<ruta>`, `paciente-pendiente` (su alta no ha llegado), `otra-comunidad` (la paciente es de una comunidad que la cuenta no tiene asignada; no reintentable: se reintenta a mano cuando se la asignen, o se descarta) y `error-interno`. El motivo nunca trae el valor. `llave` es `null` si el evento no la traía.

Compromiso aceptado: en el resto de la API un id de otra comunidad contesta igual que uno que no existe; aquí no. `paciente-pendiente` (no existe, reintentable) y `otra-comunidad` (existe y es ajena, no reintentable) se distinguen porque, si fueran iguales, el teléfono reenviaría el registro ajeno para siempre. La respuesta solo dice ese hecho: no trae la comunidad ni datos de la paciente. Los ids son UUID al azar, así que no se pueden recorrer. Detalle en `docs/despliegue.md`, «Comunidades de cada cuenta».

Todos menos el rechazado llevan `redirigidoA` si la ficha se había unido a otra. Un campo que el servidor no conoce se rechaza; sin `protocolo` se descarta. Otro número de protocolo responde 426 `{ error, minimo, maximo }` sin guardar nada. Si Valkey no responde, 500 y se reenvía el lote.

### Unir dos fichas

Unir `b` en `a` es un solo script: pasan a `a` los estudios, las visitas, los consentimientos (cada uno con su `fichaOriginal`), el seguimiento y las pacientes ya marcadas como distintas; `b` sale de los índices y de la cola de duplicados, y queda guardada con `fusionadaEn`. Entra todo o no entra nada. Después se buscan parecidas de `a`; si la API cae antes, lo completa repetir la unión o el siguiente arranque. Los pares de `a` que ya estaban pendientes se quedan. `separar` quita solo ese par y marca distintas a las dos.

Los teléfonos pueden seguir mandando cosas con el id de `b`. Todo va a la ficha viva, siguiendo `fusionadaEn` hasta la última:

- **Estudios y visitas** se guardan con el `pacienteId` de la ficha viva y cuentan en su comunidad. Como los que se mueven al unir, llevan `fichaOriginal`; tras varias uniones queda la primera.
- **Correcciones:** `versionBase` se compara con la versión de `b`, que es la que el teléfono conoce. Si coincide, y cada campo vale hoy en la viva lo mismo que en `b`, se aplican en la viva y sube la versión de las dos. Si no, queda un conflicto sobre la viva: `version-distinta` o `ficha-unida`. Los datos de `b` no cambian. `conflictos` en la respuesta de `/sync` conserva el `pacienteId` que mandó el teléfono.
- **Conflictos de `b` que ya estaban pendientes** se muestran y se aceptan sobre la viva.
- **Bitácora:** `pacienteId` es la ficha viva y `otraPacienteId`, la que nombró el teléfono.
- **Reenvíos** de lo que `b` recibió antes de unirse cuentan como repetidos.

Al arrancar, las fichas guardadas antes de `edadEn` e `idExterno` se ponen al día una vez (bandera `migracion:edad-v1`): la edad se fecha el día en que se corrigió por última vez según la bitácora o, si nunca se corrigió, el de `creada`, `idEira` pasa a `idExterno` y se rehacen los bloques por año. Si se corta, el siguiente arranque la repite. No busca otra vez parecidas entre las fichas que ya estaban.

Los estudios que quedaron escondidos en fichas unidas antes de este cambio no se mueven solos. Si datos viejos forman un círculo de `fusionadaEn`, lo que llega se queda en la ficha recibida.

### Reto 1 (definición oficial de EIRA): campos y eventos nuevos

Todo es opcional y se agregó sin cambiar los contratos anteriores.

- `Paciente`: `entidadNacimiento?`, `idExterno?` (texto; antes `idEira`). El servidor agrega `version` (entero, 1 en el alta; las pacientes viejas cuentan como 1).
- `Estudio`: `visitaId?`, `clasificacion?` (texto, p. ej. «BI-RADS 4», «Bethesda: LSIL»), `conducta?`: `rutina-1-anio` \| `mastografia-tamizaje` \| `imagen-complementaria` \| `evaluacion-6-meses` \| `referencia`.
- `GET /pacientes` y `GET /pacientes/:id` devuelven también `visitas[]` (ordenadas por fecha). Valkey: hash `visita:<id>` + sorted set `paciente:<id>:visitas` (score = fecha). Unir mueve también las visitas.
- `POST /sync` responde además `conflictos: [{ pacienteId, campos[] }]`.
- `GET /seguimiento` agrega `motivo` a cada fila. La regla vive en `api/src/reglas.ts` y sus casos en `contrato/casos-seguimiento.json`: resultado `anormal`, BI-RADS 4 o 5, Bethesda que no sea negativa o conducta `referencia` → 15 días; BI-RADS 3 o conducta `evaluacion-6-meses` → 6 meses.
- `GET /seguimiento/incompletos?comunidad=` (médico y coordinación): estudios que nadie debe perder de vista y que todavía no tienen plazo. `motivo: 'birads-0'`, sin otra mastografía o ultrasonido después que ya tenga resultado; `motivo: 'por-confirmar'`, un papanicolaou que el teléfono de enfermería mandó como anormal y patología no ha leído; `motivo: 'en-conflicto'`, uno que pediría seguimiento y espera decisión en `/conflictos`; si hay varias propuestas del mismo estudio, la que vence primero. No lleva `fechaLimite`: el plazo está pendiente de que lo defina el equipo médico.
- `GET /estadisticas` agrega `conflictosPendientes`. `POST /duplicados/resolver` y `POST /seguimiento/:id/atendido` aceptan `autor?` para la bitácora.
- `GET /organizacion` (sin sesión): su forma está en el contrato común. Sale de un archivo de `panel/organizaciones`; `ORGANIZACION` es su nombre sin `.json` o una ruta, y sin ella se usa `ejemplo`, que es ficticia. Si el archivo está mal, la API no arranca. El archivo trae además lo que esa ruta no publica: `consentimientosAnteriores` (los textos ya firmados no se editan, pasan ahí), `reglas.plazos` (`prioritarioDias` y `controlMeses`, lo que duran `15-dias` y `6-meses`) y `reglas.validacion` (`medico`, `cedula`, `fecha`), obligatoria para que `validadas` sea `true`.
- `GET /pacientes` manda `ETag`; con `If-None-Match` responde **304** sin cuerpo si nada cambió. Toda respuesta de `/api` lleva `Cache-Control: no-store`: el cliente guarda el `ETag`, no la caché.
- Comunidad: se compara sin acentos, mayúsculas ni espacios de más (`claveComunidad` en `api/src/texto.ts`), en los índices, los filtros y los canales. Las llaves `<comunidad>` de este documento van con esa forma.
- Coincidencias: si las dos pacientes traen `entidadNacimiento` y es distinta, el par igual entra a la cola de duplicados, con 0.1 menos de puntaje y la razón «distinta entidad de nacimiento». **Es un ajuste solo del servidor** (`ajusteEntidad` en `api/src/index.ts`); `coincidencias.ts` y su gemelo Swift no cambiaron.

Eventos nuevos de `POST /sync`:

```json
{"tipo":"visita","llave":"<uuid>","visita":{"id":"<uuid>","pacienteId":"<uuid>","fecha":"2026-11-21T10:05:00-06:00","comunidad":"Tuxpan","motivo":"jornada de tamizaje","registradaPor":"enfermeria-1"}}
{"tipo":"actualizacion","llave":"<uuid>","actualizacion":{"pacienteId":"<uuid>","campos":{"edad":51,"edadEn":"2026-11-21","idExterno":"X-1"},"versionBase":1,"autor":"enfermeria-1"}}
```

`campos` acepta solo: `nombre`, `apellidoPaterno`, `apellidoMaterno`, `nacimiento`, `edad`, `edadEn` (solo junto con `edad`), `comunidad`, `municipio`, `entidadNacimiento`, `idExterno` (no se puede borrar un campo, solo cambiarlo). Si `versionBase` es la versión actual, se aplican solo esos campos, `version` sube 1 y se mueven los índices (bloques, comunidad, vector). Si no, no se toca nada: queda en `/conflictos` para la coordinadora. La comparación y el cambio corren en un script Lua, así que dos envíos al mismo tiempo no se pisan.

### Brigada: estado, patología y resumen al regresar

Lo pidió EIRA: al volver una brigada quieren ver cuántas personas atendieron por estado, y el papanicolaou se toma en campo y lo interpreta un patólogo después. Todo es opcional o nuevo; ningún contrato anterior cambió.

- `Visita`: `estado?` (entidad federativa de la jornada, p. ej. «Jalisco») y `jornada?` (p. ej. «San Martín Peras · nov 2026»).
- **Estado efectivo** (para agregados): el de la visita del estudio; para la paciente, el de su visita más reciente que lo traiga; si no hay, lo que va después de la última coma en `municipio` («San Martín Peras, Oaxaca» → «Oaxaca»); si no, «Sin estado». Filtros sin distinguir mayúsculas ni acentos.
- `Estudio`: `etapa?`: `tomado` \| `en-laboratorio` \| `interpretado` \| `avisado`. Si no viene: papanicolaou `pendiente` → `en-laboratorio`; `normal`/`anormal` → `interpretado`; lo demás `pendiente` → `tomado`. Se guarda al sincronizar; los estudios viejos la reciben al leer, así que `GET /pacientes` ya la trae siempre. El servidor agrega después `interpretadoPor`, `interpretadoEn`, `cedula?`, `avisadoPor`, `avisadoEn`.
- Valkey: sorted set `patologia:pendientes` (score = fecha de toma) y hash `estudios:paciente` (estudioId → pacienteId). `preparar()` los llena una vez para lo ya cargado (bandera `migracion:patologia-v1`).

| Método y ruta | Devuelve |
|---|---|
| `GET /patologia?estado=&comunidad=` | Estudios en `en-laboratorio`, el que más espera primero: `[{ estudio{id, tipo, fecha, etapa}, paciente{id, folio, nombre, apellidoPaterno, apellidoMaterno, edad, comunidad}, estado, diasEsperando }]` |
| `POST /estudios/:id/interpretacion` | Body `{ pacienteId, resultado: 'normal' \| 'anormal', clasificacion?: string (Bethesda: «Negativa», «ASC-US», «LSIL», «HSIL», «ASC-H», «AGC», «Carcinoma»), nota?: string ≤500, patologo: string, cedula?: string }` → `{ ok, seguimiento, estudio }`. Guarda resultado, clasificación, nota (cifrada), `etapa: 'interpretado'`, `interpretadoPor`, `interpretadoEn`; lo saca de `patologia:pendientes`. Si es anormal o la Bethesda no es «Negativa» (ni NILM), entra a `/seguimiento` con límite = hoy + 15 días y motivo «Bethesda X» o «resultado anormal». Bitácora `interpretacion` con autor = patólogo, pacienteId y estudioId, sin datos clínicos. `seguimiento` dice si quedó en la lista, también por lo que ya había mandado el teléfono: interpretar no lo cierra. 400 cuerpo inválido, 404 si no existe o no es papanicolaou, 409 ya interpretado o avisado, 503 si trae nota y la que ya había no se puede abrir con la `CLAVE_DATOS` actual (no se guarda nada) |
| `POST /estudios/:id/avisado` | Body `{ pacienteId }`, la que se vio en la lista → `{ ok, estudio }` con `etapa: 'avisado'`, `avisadoPor`, `avisadoEn`; bitácora `avisado`. 400 si falta `pacienteId`. 404 no existe, 409 si aún no está interpretado, no tiene resultado o ya estaba avisado, y con `motivo: 'cambio'` si la ficha se unió a otra. No cierra el seguimiento: eso lo hace `POST /seguimiento/:estudioId/atendido` |
| `GET /resumen?estado=&comunidad=` | `{ corte, filtros{estado?, comunidad?}, personasUnicas, visitas, estudios{ total, porTipo{mastografia, ultrasonido, papanicolaou, exploracion}, porResultado{normal, anormal, pendiente}, porEtapa{tomado, 'en-laboratorio', interpretado, avisado} }, anormales, pendientesPatologia, seguimientoVencido, duplicadosPendientes, porEstado[{estado, personas, estudios, anormales, pendientesPatologia}], porComunidad[{comunidad, estado, personas, estudios, anormales, pendientesPatologia}] }`. Personas = pacientes sin `fusionadaEn` (un par pendiente cuenta 2; `duplicadosPendientes` lo dice). Personas por estado/comunidad de la paciente; estudios por los de su visita. Con filtro, seguimiento vencido y duplicados cuentan solo los de las pacientes que entran. Grupos ordenados por personas |
| `GET /panel`, `GET /panel/*` | Panel web estático de la carpeta `panel/` (raíz del repo; `PANEL_DIR` lo cambia). `/panel` redirige a `/panel/` (`index.html`). En docker, `docker-compose.yml` monta `./panel:/panel` |

`tipo` de la bitácora suma `interpretacion` y `avisado`. El seed manda una visita por paciente y día de estudios con `estado` (Jalisco, Oaxaca, Guerrero) y `jornada`, y deja 7 papanicolaous en laboratorio.

### Jornadas programadas

Coordinación programa en el panel a qué comunidad va la brigada y qué día; los teléfonos bajan solos a las pacientes de esa comunidad antes de salir. Solo se agregó; ningún contrato anterior cambió.

| Método y ruta | Devuelve |
|---|---|
| `POST /jornadas` | Body `{ comunidad, estado, municipio?, fecha: 'AAAA-MM-DD', equipo?: string[] (≤20), nota?: string ≤300, autor }` → **201** `{ id, comunidad, estado, municipio, fecha, equipo, nota, autor, creada }` (`municipio` y `nota` en `null` si no vienen, `equipo` `[]`). Valkey: hash `jornada:<id>` (id = UUID, no choca con los contadores `jornada:<comunidad>:<día>`) + sorted set `jornadas` (score = medianoche CDMX de `fecha`, epoch ms). Bitácora `jornada-programada` con `autor`, `jornadaId` y `comunidad`, sin pacientes ni datos clínicos. 400 cuerpo inválido (fecha que no existe, como `2026-02-30`, también) |
| `GET /jornadas?desde=AAAA-MM-DD&dias=N` | Por omisión desde hoy (CDMX) y 30 días (`dias` 1–366; el rango es `[desde, desde + dias)`). `[{ id, comunidad, estado, municipio, fecha, equipo, nota, autor, creada, pacientesPrevias, estudiosPendientes }]` por fecha. `pacientesPrevias` = pacientes sin `fusionadaEn` con esa comunidad; `estudiosPendientes` = estudios de esas pacientes en `seguimiento` o con `etapa: 'en-laboratorio'` (cada estudio cuenta una vez); para enfermería, los `en-laboratorio` y los `interpretado` sin avisar. La comunidad se compara sin mayúsculas ni acentos |
| `DELETE /jornadas/:id` | `autor` en query (`?autor=`) o en el body (por omisión «coordinadora») → `{ ok }`; borra el hash y la saca de `jornadas`. Bitácora `jornada-cancelada` con `autor`, `jornadaId` y `comunidad`. 404 si no existe |

`GET /bitacora` suma a cada fila `login?` (la cuenta que firma; el panel lo muestra si dos personas se llaman igual), `jornadaId?` y `comunidad?`. `cuenta-bloqueada` trae `cuenta`: aparece la primera vez en 15 minutos que una cuenta llega a su tope de contraseñas malas. `tipo` suma `jornada-programada`, `jornada-cancelada` y `consulta-asistente`, `consentimiento` y `consentimiento-consultado` (con `consentimientoId?`). Panel: vista **Jornadas** (Coordinación) con la lista, «Programar jornada» y cancelar con confirmación.

### Asistente de coordinación

Coordinación pregunta en español en el panel y recibe 1 a 3 frases con cifras y folios. Regla: **las cifras las calcula la API.** Por defecto también responde la API, con una redacción fija. El modelo es opcional y solo redacta: es el de Apple (Foundation Models) y corre en la misma Mac que la API, con el binario `asistente/`; nada sale a la nube.

| Método y ruta | Devuelve |
|---|---|
| `POST /asistente` | Body `{ pregunta: string 1–500, comunidad?: string, autor?: string }` → `{ respuesta, motor: 'apple' \| 'sin-modelo', motivo?, ms, datosUsados }`. 400 si falta la pregunta |

- `api/src/asistente.ts` lee la pregunta con reglas (comunidad, estado, tipo de estudio, BI-RADS o Bethesda, «vencid», nombre o folio de una paciente) y elige una intención: `seguimiento`, `patologia`, `hoy`, `paciente`, `jornadas` o `general`. Con eso calcula una **respuesta calculada** y arma el contexto (< 6 000 caracteres): resumen filtrado, seguimiento sin atender (folio, estudio, clasificación, días vencido o restantes, comunidad), papanicolaous esperando (folio, días), jornadas programadas a 30 días, las últimas 40 entradas de bitácora (sin `consulta-asistente`) y, si la pregunta nombra a una paciente que existe, su línea de tiempo (visitas, estudios con tipo, fecha, resultado, clasificación y etapa, seguimiento y bitácora). La respuesta calculada va al final del contexto, salvo en `general`, donde es el resumen en una frase y no se incluye.
- La respuesta dice lo que no tomó en cuenta: un folio que no existe («No encontré el folio XYZ-999.»), una comunidad, una persona o una fecha que no reconoce («No reconocí «tlapa» y la respuesta no lo toma en cuenta.») y una segunda comunidad o BI-RADS («Solo tomé en cuenta San Martín Peras.»). «No vencidas» no filtra las vencidas. El folio se acepta con guion, con espacio o pegado. Con más de tres pacientes del mismo nombre da el total y nombra a tres. De una paciente dice también cuántos anormales anteriores tiene.
- **Apagado por defecto.** Solo `ASISTENTE_MODELO=1` activa el modelo; ausente, vacía o con otro valor, la API no ejecuta el binario ni al responder ni al arrancar, aunque exista o se defina `ASISTENTE_BIN`. Sale la respuesta calculada con `motor: 'sin-modelo'`, `ms: 0` y sin `motivo`. Lo que sigue aplica solo con el modelo activado.
- El binario (`ASISTENTE_BIN`, por omisión `asistente/.build/release/asistente` en la raíz del repo) recibe `{pregunta, contexto}` por stdin y devuelve `{respuesta}`. Timeout 45 s, una llamada a la vez. Al arrancar, la API lo precalienta con `{calentar: true}` si existe.
- La API compara lo que redactó el modelo con la respuesta calculada, no con el contexto. Corta la calculada en trozos (en la puntuación y en «y») y acepta solo esos mismos trozos, completos y en orden, unidos por puntuación y unas pocas palabras («son», «hay», «tiene», «le»…). La puntuación tiene que cortar donde corta la calculada: en «SMP-014; con 3 días le sigue MET-004» los días cambian de paciente. La ñ cuenta como letra distinta. Los números con letra cuentan como cifra. No puede faltar nada, tampoco un plazo ni la comunidad. Todo lo demás se descarta (un resultado, un seguimiento o una jornada que falte, otra cifra, plazos intercambiados, una negación, una afirmación clínica, un renglón de tabla) y sale la respuesta calculada con `motor: 'sin-modelo'` y `motivo`. Sin binario, sin Apple Intelligence (código 3), guardrail (4) o tiempo agotado: lo mismo.
- `datosUsados`: `{ intencion, filtros, calculada, resumen, seguimiento[], patologia[], jornadas[], bitacora[], pacientes[], folios{folio: 'seguimiento' \| 'patologia' \| null}, caracteres }`. `folios` dice a qué vista del panel lleva cada folio.
- Bitácora `consulta-asistente` con `autor`, **sin la pregunta ni la respuesta**. `ASISTENTE_BITACORA=0` la apaga (para probar contra la base de la demo).
- Panel: vista **Asistente** (Coordinación) y botón «Preguntar» en Tablero y Bitácora. Los folios de la respuesta abren Seguimiento (`#/seguimiento?folio=`) o Patología en solo lectura (`#/patologia?folio=`).

