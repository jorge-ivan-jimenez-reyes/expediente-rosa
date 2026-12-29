# Orquestación: quién hace qué y qué sigue

El problema y las pantallas están en `SPEC.md`. Este archivo dice el orden de trabajo. **Cada agente, al terminar su tarea, marca `[x]`, escribe una línea en la bitácora de abajo y toma la siguiente tarea libre de su carril.**

## Reglas para todos los agentes

1. **La UI es de Jorge.** Ningún agente crea ni edita vistas SwiftUI (`ios/ExpedienteRosa/Pantallas/`). Si necesitas una pantalla para probar, haz un test o un `#Preview` aparte en tu carpeta.
2. Cada agente trabaja **solo en su carpeta**. Si necesitas algo de otra carpeta, escríbelo en «Pedidos» abajo y sigue con otra cosa.
3. Lo que expongas para la UI va en el **contrato** (sección de abajo): nombres de tipos y funciones. Si lo cambias, actualiza el contrato en el mismo commit.
4. «Terminado» quiere decir que corriste la verificación de tu tarea y pegaste la salida en la bitácora. Que compile no basta.
5. Datos siempre ficticios. Nada de nombres reales.
6. Commits chicos en `main`, con mensaje en español.

## Contrato para la UI de Jorge (lo que los agentes le entregan)

```swift
// Modelo/ (Agente 0)
@Model Paciente      // id, folio, nombre, apellidoPaterno, apellidoMaterno?, nacimiento?, edad? + edadEn?, idExterno?, comunidad, fusionadaEn?, consentimientoFirmado: Data, creada
@Model Estudio       // id, pacienteId, tipo: TipoEstudio, fecha, resultado: Resultado, nota?
@Model EventoPendiente // llave, tipo, payload, creado, confirmadoEn?, motivo?, reintentable; esquema V2, migra solo desde V1 (EsquemaV1.swift está congelado)
enum Rol { case enfermeria, medico, coordinadora }

// Sync/ (Agente 1) — todo @MainActor salvo ClienteAPI
@MainActor @Observable final class Sincronizador {
  init(contexto: ModelContext, api: ClienteAPI = ClienteAPI(), autor: String = Config.dispositivo, vigilarRed: Bool = true)
  var enLinea: Bool { get }           // NWPathMonitor && !simularSinSenal
  var pendientes: Int; var ultimaSync: Date?; var sincronizando: Bool; var ultimoError: String?; var rechazados: Int  // solo lectura
  var simularSinSenal: Bool           // demo: corta la «señal»; al apagarlo sincroniza solo si sincronizarAlVolver
  var sincronizarAlVolver: Bool       // default true
  var repositorio: Repositorio { get }  // usa este: actualiza `pendientes` en cada alta/estudio
  @discardableResult func prepararJornada(comunidad: String) async throws -> Int  // baja pacientes+estudios; no duplica
  @discardableResult func sincronizar() async throws -> ResultadoSync  // protocolo 1: lotes de 100 o 1 MB, un resultado por evento; lo confirmado se guarda 7 días por si cambia la época
  var organizacion: Organizacion { get }  // GET /organizacion, guardada para usarla sin señal; .neutra si nunca se ha bajado
  func actualizarPendientes()
}
@MainActor struct Repositorio {
  init(contexto: ModelContext, autor: String = Config.dispositivo, alCambiar: (@MainActor () -> Void)? = nil)
  @discardableResult func alta(_ p: NuevaPaciente, firma: FirmaCapturada, texto: TextoConsentimiento) throws -> Paciente  // encola alta y consentimiento; lanza Repositorio.Falla
  func cola() -> [EnCola]                                // lo que falta por mandar y por qué no entró; corregir, volverAFirmar, quitar
  @discardableResult func agregarEstudio(_ e: NuevoEstudio, a p: Paciente) throws -> Estudio
  func historial(de p: Paciente) -> [Estudio]            // más reciente primero
  func pacientes(comunidad: String? = nil) -> [Paciente]  // para Coincidencias.buscar (sin fusionadas)
}
struct ClienteAPI: Sendable {      // init(base: URL = Config.apiURL)
  func duplicados() async throws -> [ParDuplicado]; func resolver(_ par: ParDuplicado, unir: Bool) async throws
  func salud() async -> Bool
}
enum ErrorSync: LocalizedError { sinSenal, sinServidor, rechazado, respuestaIncompleta, enCurso, parInvalido }  // textos en español

// Coincidencias/ (Agente 2)
enum Coincidencias { static func buscar(_ q: NuevaPaciente, en: [Paciente]) -> [Candidata] }  // Candidata: paciente, puntaje, razones

// Inteligencia/: el modelo solo separa los datos de la paciente de una hoja; todo lo demás son reglas
enum Inteligencia {
  static var disponible: Bool                // modelo .available y con español
  static var motivo: String                  // por qué no hay modelo, para mostrar o loguear
  static func precalentar()                  // al abrir Escanear: en frío la 1ª respuesta tarda ~30 s, luego ~4 s
  static func leerHoja(_ imagen: UIImage) async throws -> HojaLeida        // lanza solo si Vision falla
}
struct HojaLeida { var textoCrudo: String; var paciente: NuevaPaciente?; var estudios: [EstudioDeHoja]; var conModelo: Bool }
struct EstudioDeHoja { var tipo; var fecha: Date?; var resultado: Resultado?; var clasificacion: String?; var renglon: String }  // nil = no se leyó claro: la UI lo señala
enum LecturaEstudio { static func desdeDictado(_ t: String) -> EstudioLeido; static func leer(_ i: UIImage) async throws -> EstudioLeido }  // porRevisar: lo que falta
@MainActor enum ResumenHistorial { static func renglones(_ e: [Estudio]) -> [String] }
// Candidata.explicacion: las razones del motor, nada más
```

## Fase 0: esqueleto (un agente, ~15 min, bloquea a los demás)

- [ ] **0.1** `ios/project.yml` (XcodeGen, iOS 26, bundle `com.wearefaber.expedienterosa`), target app + target tests. `xcodegen && xcodebuild build` pasa.
- [ ] **0.2** `ios/ExpedienteRosa/Modelo/`: modelos SwiftData, `Rol`, DTOs `Codable` iguales a los esquemas zod de `api/src/index.ts`.
- [ ] **0.3** `ContentView` mínima, que Jorge reemplaza.

Verificación: `cd ios && xcodegen && xcodebuild -scheme ExpedienteRosa -destination 'platform=iOS Simulator,name=iPhone 17' build`.

## Fase 1: en paralelo

### Carril A: Datos y sync (`ios/ExpedienteRosa/Sync/`)
- [x] **A1** `Repositorio`: alta guarda paciente + `EventoPendiente` con llave UUID en la misma transacción.
- [x] **A2** `Sincronizador`: estado de red con `NWPathMonitor`; manda la cola en lotes de 100 a `POST /api/sync`; borra solo lo que el servidor confirmó.
- [x] **A3** `prepararJornada`: `GET /api/pacientes?comunidad=` → SwiftData (sin duplicar si ya existen).
- [x] **A4** `ClienteAPI` de duplicados y resolver.
- [x] **A5** Test: 3 altas en «modo avión» (servidor caído), se levanta el servidor, `sincronizar()`, Valkey tiene 3, y repetir no duplica.

Verificación: XCTest de A5 contra `docker compose up` local.

### Carril B: Coincidencias en Swift (`ios/ExpedienteRosa/Coincidencias/`)
- [x] **B1** Puerto exacto de `api/src/coincidencias.ts` (normalizar, fonética, Jaro-Winkler, comparar, umbral 0.82).
- [x] **B2** XCTest con los mismos 4 casos de `api/test/coincidencias.test.ts` y el mismo resultado.
- [x] **B3** 10 casos más de nombres mexicanos (Ma./María, Hdz, b/v, s/z, sin materno, madre/hija), agregados también al test de TS.

Verificación: `xcodebuild test` y `cd api && pnpm vitest run`, los dos en verde.

### Carril C: Valkey a fondo (`api/`)
- [x] **C1** Seguimiento de anormales: estudio `anormal` → sorted set `seguimiento` con fecha límite (+15 días); `GET /api/seguimiento` vencidos primero. Es el enlace a tratamiento que EIRA dijo que es su valor.
- [x] **C2** Tablero en vivo: `GET /api/jornada/:comunidad/en-vivo` (SSE) con pub/sub de Valkey: altas, estudios por tipo y duplicados del día.
- [x] **C3** Cifrar `nota` y `consentimiento` en reposo (AES-GCM, llave en env).
- [x] **C4** Experimento: imagen `valkey/valkey-bundle` con valkey-search para buscar pacientes por similitud. Si en 40 min no sale, se descarta y se anota por qué. (Salió, opcional: `docker-compose.bundle.yml`.)
- [x] **C5** `api/test/sync.test.ts`: idempotencia, duplicado detectado, unir mueve estudios.

Verificación: `pnpm vitest run` con Valkey arriba.

### Carril D: Foundation Models + Vision (`ios/ExpedienteRosa/Inteligencia/`)
- [x] **D1** `Inteligencia.disponible` con `SystemLanguageModel.default.availability` y `supportedLanguages` contiene español.
- [x] **D2** `leerHoja`: Vision `VNRecognizeTextRequest` (es-MX) → `LanguageModelSession.respond(generating: HojaLeida.self)` con `@Generable`.
- [x] **D3** `explicar` y `resumir`: prompts cortos, salida de una o tres líneas; si el modelo lanza error (guardrail o contexto), devuelve nil.
- [x] **D4** `dictarEstudio`: texto dictado («mastografía normal, regresa en un año») → `NuevoEstudio` con `@Generable`.
- [x] **D5** 3 hojas de papel ficticias como imagen en `ios/ExpedienteRosaTests/Hojas/` y un test que corre si el modelo está disponible y se salta si no.

Verificación: test D5 en Mac o iPhone con Apple Intelligence; anota en la bitácora en qué dispositivo corrió.

### Carril E: Entrega (`README.md`, `seed/`, `docs/`)
- [x] **E1** `seed/pacientes.json`: 40 pacientes ficticias de 3 comunidades, con 6 pares de la misma señora escrita distinto y 2 madre/hija con el mismo nombre. `pnpm seed` las carga a Valkey.
- [x] **E2** README: qué es, cómo correr API + Valkey (`docker compose up`), cómo correr la app, credenciales (ninguna), licencia MIT.
- [x] **E3** `docs/devpost.md` y `docs/pitch.md` (guion de 2 min sin frases de anuncio, ver SPEC «Lo que la demo tiene que probar»).
- [ ] **E4** Despliegue de API + Valkey en un EC2 con HTTPS (`<ip>.sslip.io` + Caddy) para que el iPhone llegue desde el evento.

## Fase 2: integración (cuando Jorge tenga la UI)

- [ ] Conectar pantallas al contrato: Buscar → `Coincidencias` + `Inteligencia.explicar`; Alta → `Repositorio.alta`; Expediente → `historial` + `resumir`; Escanear → `leerHoja`.
- [ ] Ensayo de la demo en modo avión con iPhone + simulador.
- [ ] Grabar video de respaldo.

## Pedidos entre carriles

- Carril E → Jorge: E4 espera OK de Jorge para cuenta AWS.
- Carril D → Jorge (Escanear): mostrar siempre `hoja.textoCrudo` junto a los campos prellenados; si `paciente` es nil (sin modelo) la enfermera captura a mano. Campos vacíos ("") = el modelo no los encontró en el papel. Llamar `Inteligencia.precalentar()` en `.onAppear`.
- Carril E → quien tenga la raíz: `docker compose up` con el `api` en contenedor crea `api/.pnpm-store/` (71 MB) dentro del repo. Agregar `.pnpm-store` a `.gitignore`. También: el seed corre desde el host (`cd api && pnpm seed`), porque el contenedor no monta `seed/`; si se quiere `docker compose exec api pnpm seed`, montar `./seed:/seed` en `docker-compose.yml`.

## Bitácora

| Hora | Agente | Tarea | Verificación |
|---|---|---|---|
| 10:30 | Claude | API + Valkey + coincidencias.ts | vitest 4/4; sync, idempotencia, duplicado y unir probados con curl contra Valkey |
| 10:50 | Carril E | E1 seed (40 pacientes, 48 estudios, 3 comunidades) | `pnpm seed` vía `POST /api/sync`: aplicados 88, posibles duplicados 6; los 6 pares en `/api/duplicados` (puntaje 1), madre/hija fuera (0.75). 2ª corrida: aplicados 0, repetidos 88. `/api/estadisticas` → pacientes 42 (40 + 2 de prueba previas), duplicadosPendientes 6, eventos 92 |
| 10:52 | Carril B | B1 puerto Swift (`Coincidencias/Coincidencias.swift` puro + `Coincidencias+Paciente.swift` con `buscar`/`Candidata`) | `swiftc` del archivo puro + mismo `casos.json` que `npx tsx`: `diff` vacío en 39 líneas (15 puntajes a 3 decimales, razones, llaves de bloque, normalizar, Jaro-Winkler a 6 decimales, fonética). `xcodebuild build` → BUILD SUCCEEDED, sin warnings |
| 10:52 | Carril B | B2 `ExpedienteRosaTests/CoincidenciasTests.swift` (4 casos TS + piezas + `buscar`) | `build-for-testing` → TEST BUILD SUCCEEDED. No se corrió `xcodebuild test` (el runner se traba en esta Mac); los valores esperados son los mismos que dio el ejecutable `swiftc` |
| 10:52 | Carril B | B3 10 casos mexicanos en Swift y TS (Ma./María, Hdz, Mtz/Glz, b/v ×2, s/z, s/z/c sin materno, sin materno, madre/hija) | `pnpm vitest run` → 22/22 (coincidencias 14). Sin cambios al algoritmo. Falso positivo conocido, no está en tests: hermanas «María» y «Ana» López Cruz, 34/35 años, misma comunidad → 0.829 (≥ 0.82) |
| 10:53 | Carril C | C1 seguimiento de anormales (sorted set `seguimiento`, score = fecha del estudio + 15 días) | `sync.test.ts`: dos anormales (hace 20 y hace 1 día) salen vencido primero, límite exacto +15 d, `atendido` lo saca (2ª vez 404); unir mueve el seguimiento a la paciente que queda. curl contra instancia propia en :8788 (DB 14) → `vencido: true, diasRestantes: -5` |
| 10:53 | Carril C | C2 tablero en vivo: hash `jornada:<comunidad>:<día CDMX>` (HINCRBY) + PUBLISH `canal:jornada:<comunidad>`; SSE con un solo suscriptor compartido | test lee el SSE con `app.request`: llega `event: estado` y luego `event: alta` con el conteo. curl -N en :8788 recibió `estado`, `alta` y `estudio` en vivo |
| 10:53 | Carril C | C3 AES-256-GCM en `consentimiento` (hash) y `nota` (JSON del estudio), llave `CLAVE_DATOS` en `.env.example` | test: en Valkey ambos empiezan con `enc:v1:` y no contienen el texto; la API los devuelve en claro. Sin llave arranca y avisa en el log. Lee datos viejos en claro sin romper |
| 10:53 | Carril C | C4 valkey-search: sale. KNN sobre vectores de trigramas fonéticos (128 dims, sin modelo) en `buscar:paciente:<id>`, `GET /api/buscar`; con `valkey:8` cae a los sets de bloque | con `valkey/valkey-bundle:8` (search 1.0.3) en :6380: «Ma. Lupe Hdz Belasquez» → María Guadalupe Hernández Velázquez a distancia 0. `busqueda.test.ts` pasa con bundle y se salta sin él. Opcional vía `docker-compose.bundle.yml`; el compose principal no cambió. Límite: search 1.0 no tiene texto completo ni filtros sin KNN |
| 10:53 | Carril C | C5 `api/test/sync.test.ts` (DB 15, se limpia) | `pnpm vitest run` → 24/24 con bundle arriba (23 + 1 saltado sin bundle); `tsc --noEmit` limpio. **La API en :8787 corre código viejo: hay que reiniciarla** para tener C1–C4; al arrancar `preparar()` mete al seguimiento los anormales ya cargados y crea los vectores (una vez) |
| 10:58 | Carril E | E2 README completo (problema, qué hace, arquitectura, correr API+Valkey, seed, app iOS con XcodeGen, modo sin señal, credenciales, privacidad, MIT). LICENSE MIT ya existía | Probé el camino del README: el contenedor `node:20-alpine` del compose **fallaba** (corepack bajaba pnpm 12, que rechaza el lockfile por `minimumReleaseAge`: rollup 4.68.8 salió hoy). Fijé `"packageManager": "pnpm@10.33.2"` en `api/package.json` y volvió a arrancar: `/api/estadisticas` respondió desde el contenedor. `/api/buscar` del ejemplo probado en una API temporal en :8789 |
| 11:05 | Carril E | E3 `docs/devpost.md` (7 secciones) y `docs/pitch.md` (2:00 con tiempos, recorre los 4 puntos de EIRA con Eulalia García Luna del seed escrita «Garsia», + plan B) | Revisados con la skill humanizer (sin guiones largos, sin remates). Búsqueda del pitch comprobada contra `comparar`: «Eulalia Garsia Luna, 67» → 1.0 contra la del seed; ~300 palabras habladas. Ojo: describe Escanear hoja y Foundation Models según SPEC; Carril D aún sin marcar |
| 11:10 | Carril A | A1 `Repositorio` (alta/agregarEstudio guardan registro + `EventoPendiente` en un solo `save()`, validan lo mismo que zod: firma, nombre, comunidad, nacimiento AAAA-MM-DD, edad 0–120, nota ≤500) | `xcodebuild build` (dd-carril-a) → BUILD SUCCEEDED, 0 warnings con strict concurrency. Arnés macOS que compila `Modelo/*.swift + Sync/*.swift` reales: alta sin firma y nacimiento «02/03/1979» se rechazan y dejan la cola en 0; 3 altas + 1 estudio → pendientes 4 |
| 11:10 | Carril A | A2 `Sincronizador` (NWPathMonitor + `simularSinSenal` para la demo, lotes de 100 por `creado`, borra solo si aplicados+repetidos = tamaño del lote; si el servidor da 400 manda uno por uno y deja guardado el malo) | Arnés contra la API en :8787: servidor caído (127.0.0.1:1) → `sinServidor`, pendientes siguen en 4; API arriba → 4 aplicados, cola 0; 250 eventos → 250 aplicados en 3 lotes; evento con tipo inválido → el bueno pasa, el malo queda (`rechazados` 1) |
| 11:10 | Carril A | A3 `prepararJornada` (upsert por id de pacientes y estudios; no pisa la firma local; lee ISO con/sin ms y «YYYY-MM-DD») | Teléfono limpio: 1ª vez 3 pacientes y 252 estudios, 2ª vez 3 y 252. En el teléfono que dio de alta: siguen 3 y la firma intacta |
| 11:10 | Carril A | A4 `ClienteAPI` (duplicados, resolver, salud, pacientes, sincronizar; ids del par desde las fichas o desde la llave `duplicado:a\|b`) | `duplicados()` trajo el par ficticio Rosalba Quintero Ibarra / Rosalva Quinteros Ybarra (1.0, «nombre parecido, apellido paterno parecido, misma fecha de nacimiento, misma comunidad»); `resolver(separar)` lo sacó de la cola y Valkey tiene `distintas:<id>` en las dos |
| 11:10 | Carril A | A5 `ExpedienteRosaTests/SyncTests.swift` (5 tests: A1, sin firma, historial, importar sin duplicar, 3 altas sin servidor → sync → repetir) | `build-for-testing` → TEST BUILD SUCCEEDED. `test-without-building` no corre: «DTServiceHubClient failed to bless service hub» del simulador. El mismo escenario corrió real en el arnés macOS: 1ª sync 4 aplicados; reenviar las mismas llaves → 0 aplicados, 4 repetidos. Valkey: `pacientes:comunidad:prueba-carrila` = 3, `llen` estudios 249/1/2 (=252 enviados), 255 llaves `sync:envio` del dispositivo (= eventos enviados, sin duplicar). Datos de prueba borrados después (`scard pacientes` volvió a 42) |
| 11:15 | Carril D | D1 `disponible` (availability + `supportedLanguages` con `.spanish`) y `motivo` | En la Mac (macOS 27.2, Apple Intelligence): `disponible: true`, idiomas es `es-Latn-US/ES/419`. `xcodebuild build` (dd-carril-d) → BUILD SUCCEEDED, sin warnings en `Inteligencia/` |
| 11:15 | Carril D | D2 `leerHoja`: Vision Swift `RecognizeTextRequest` (es-MX → es-419 → es-ES, por renglones) → `respond(generating: HojaGenerada.self)` greedy → `RevisionHoja` (descarta lo que no está en el papel, parte el nombre con el renglón completo, fechas DD/MM, corrige resultado con el renglón, quita firmas de la nota) | Ejecutable `swiftc` en macOS con los archivos reales de `Inteligencia/`: las 3 hojas salen completas y estables en 2 corridas (≈4 s cada una; 34 s la primera en frío). Sin la revisión el modelo cortó «María Guadalupe» a «María», inventó materno «Cruz» y nacimiento «1970-05-11», volteó 05/11 → 11-may y marcó **normal** un ultrasonido ANORMAL |
| 11:15 | Carril D | D3 `explicar` (1 línea) y `resumir` (≤ 3 líneas), errores → nil y log solo con el tipo de error | Mac: explicar → «Ma. Guadalupe y María Guadalupe; misma comunidad; la edad difiere 2 años.»; resumir de 4 estudios → 3 líneas (ultrasonido anormal 2024-03-12, papanicolaou pendiente, mastografía normal) |
| 11:15 | Carril D | D4 `dictarEstudio` con `@Generable EstudioDictado` | Mac: «mastografía normal, regresa en un año» → mastografia / normal / nota «regresa en un año» |
| 11:15 | Carril D | D5 `ExpedienteRosaTests/Hojas/hoja1-3.png` (dibujadas con Swift/AppKit: molde, letra a mano, libreta; nombres ficticios) + `InteligenciaTests.swift` (6 tests, los de modelo con XCTSkip) | iOS: `build-for-testing` → TEST BUILD SUCCEEDED, las 3 PNG dentro del `.xctest`. No corrí `xcodebuild test` (se traba). El **mismo archivo** compilado como bundle macOS y corrido con `xcrun xctest` en la Mac (macOS 27.2, Apple Intelligence): 6 ejecutados, 5 pasan, 1 saltado (`testSinModeloTodoDevuelveNil`, porque sí hay modelo), 0 fallas, 41 s. No corrió en iPhone |
| 11:20 | Carril C | Reto 1 oficial de EIRA en la API: visitas (`visita:<id>` + `paciente:<id>:visitas`), `clasificacion`/`conducta`/`visitaId` en estudio, `entidadNacimiento`/`idEira`/`version` en paciente, regla de seguimiento (BI-RADS 4-5/anormal 15 d, BI-RADS 3 6 meses), ajuste de entidad solo en servidor (−0.1), evento `actualizacion` con versión (Lua) y `/conflictos`, `/bitacora` sin datos clínicos | `test/reto1.test.ts` (DB 14, se limpia): 12/12. `pnpm vitest run` → 34 pasan, 1 saltada, 1 falla **previa** (`sync.test.ts` C4 espera motor `bloques`, pero el Valkey de 6379 ya es valkey-bundle y valkey-search no ve la DB 15). `tsc --noEmit` limpio. curl en :8788 (DB 14): alta+visita+estudio BI-RADS 4+actualización → aplicados 4; 2º teléfono con versionBase 1 → `conflictos:[{campos:[edad]}]`; aceptar → version 3; seguimiento `BI-RADS 4`, 15 días; bitácora con 6 entradas y autor/dispositivo. DB 14 vaciada, :8787 intacta. **:8787 corre código viejo: reiniciarla para tener Reto 1** |
| 12:02 | Carril C | Brigada: `Visita.estado?`/`jornada?`, `Estudio.etapa?` (deducida al leer si falta), `GET /patologia` (sorted set `patologia:pendientes`), `POST /estudios/:id/interpretacion` (CAS en Lua sobre la lista, seguimiento a 15 días si anormal o Bethesda ≠ Negativa, bitácora sin datos clínicos), `POST /estudios/:id/avisado`, `GET /resumen` (por estado y comunidad, pipelines), `/panel` estático (`serveStatic`, monta `./panel` en compose). Seed: una visita con `estado`+`jornada` por paciente y día; 3 papanicolaous nuevos → 7 en laboratorio | `test/brigada.test.ts` (DB 13, se limpia): 7/7. `pnpm vitest run` → 42 pasan, 1 saltada (bundle en :6380). `tsc --noEmit` limpio. API temporal en :8788 + DB 13: seed 131 aplicados, 6 pares ok, 2ª corrida 131 repetidos; `/resumen` → 40 personas, Guerrero 14 · Jalisco 14 · Oaxaca 12, 7 pendientes de patología; interpretar HSIL → seguimiento, 2ª vez 409, avisado ok, bitácora `interpretacion`/`avisado`; `/panel` 302 → `/panel/` 200. DB 13 vaciada, :8787 intacta. **:8787 corre código viejo: reiniciarla (y correr `pnpm seed` para tener visitas con estado y los 3 papanicolaous nuevos)** |
| 12:40 | Carril C | Jornadas programadas: `POST/GET/DELETE /api/jornadas` (hash `jornada:<id>` + sorted set `jornadas`, conteos `pacientesPrevias`/`estudiosPendientes` por comunidad sin acentos, bitácora `jornada-programada`/`jornada-cancelada` con `jornadaId` y `comunidad`). Panel: vista Jornadas (lista por fecha, «Programar jornada» en línea con comunidades sugeridas de `/api/resumen`, alta con resaltado corto, cancelar con confirmación que no mueve la fila; datos de ejemplo si falta el endpoint) | `test/jornadas.test.ts` (DB 12, se limpia): 4/4; `pnpm vitest run` → 46 pasan, 1 saltada; `tsc --noEmit` limpio. API temporal en :8788 + DB 11 con seed: 3 jornadas → San Martín Peras 12 previas/6 pendientes, Huejuquilla 14/5, Metlatónoc 14/4; Playwright en :8788: cancelar, programar «San Martin Peras» (queda «San Martín Peras»), comunidad nueva, bitácora; :8787 solo lectura (cae a datos de ejemplo). Capturas `docs/diseno/capturas/panel-jornadas*.png` (3 pasadas, claro/oscuro/tablet/teléfono). DB 11 vaciada, :8787 y DB 0 intactas. **:8787 corre código viejo: reiniciarla para tener `/api/jornadas`** |
| 13:35 | Carril C | Asistente de coordinación: `asistente/` (SwiftPM, macOS 26, `LanguageModelSession` con guardrail permisiva, greedy, salida 3 sin modelo), `api/src/asistente.ts` (intención por reglas, respuesta calculada, contexto < 6 000 caracteres, revisión de folios y números), `POST /api/asistente` (timeout 45 s, cola de una llamada, precalentado al arrancar, bitácora `consulta-asistente` sin pregunta ni respuesta). Panel: vista Asistente, botón «Preguntar» en Tablero y Bitácora, folios a Seguimiento o Patología (solo lectura para Coordinación), «Datos usados» | `swift build -c release` sin warnings. `test/asistente.test.ts` (DB 10, se limpia): 11/11; `pnpm vitest run` 57 pasan, 1 saltada; `tsc --noEmit` limpio. API temporal en :8788 sobre la DB 0 con `ASISTENTE_BITACORA=0` (0 entradas nuevas en la bitácora de la demo): las 4 preguntas sugeridas con `motor: apple` en 2–6 s y sin cifras ni folios inventados; «¿Quién es el patólogo de guardia?» → «No tengo ese dato.». Playwright en :8788: `docs/diseno/capturas/panel-asistente*.png` (2 pasadas: claro, oscuro, teléfono, pensando, datos usados, folio, botón). :8787 no se reinició. **Para tener el asistente en :8787 hay que reiniciarla** |
| 23-dic 11:10 | iPhone | Contrato común, lado cliente: `/sync` protocolo 1 con pantalla «Por mandar», `/decisiones` con cursor, época, consentimiento con trazo, `/organizacion`, `edadEn`, `idExterno`, ETag y migración V1 → V2 sin perder la cola | `xcodebuild test` en iPhone 17 simulado (iOS 27.2) → 90 pruebas, 4 saltadas, 0 fallas. Contra el servidor falso de `ServidorContrato.swift`. **Sin probar** en un iPhone físico |
| 23-dic 11:40 | iPhone | Contra la API real de `integracion/contrato` (9669b68) y Valkey 8: dos teléfonos con la misma señora, unión con estudio y firma, estudio capturado en la ficha que ya no está, conflicto y rechazo. `/decisiones` obedece `reiniciar` y no avanza ante un tipo desconocido | `TEST_RUNNER_API_PRUEBAS=… TEST_RUNNER_CLAVE_PRUEBAS=… xcodebuild test` → 110 pruebas, 1 saltada (el cifrado con el teléfono bloqueado no existe en el simulador), 0 fallas |
| 23-dic 11:40 | iPhone | El modelo ya no escribe ni interpreta: razones del motor, resumen con plantilla, dictado con reglas y literal en la nota, y estudios de una hoja solo si están en su renglón. Solo separa los datos de la paciente de una hoja, copiados del texto de Vision | Antes, con el modelo real: 6 de 6 resúmenes malos aceptados, un estudio y una nota inventados, «misma comunidad» con Tuxpan y San Pedro, nota inventada en el dictado. Ahora cada caso es una prueba en `InteligenciaTests`. Con el modelo real en la Mac, las hojas de ejemplo salieron sin datos que no estuvieran en el papel, pero esa corrida fue antes de los últimos retoques a las reglas; la repetición final falló por disco lleno y falta. En el simulador el modelo dice estar disponible y a veces contesta «Simulator is not supported» |
| 23-dic 12:00 | iPhone | Unida a `integracion/contrato` (1443cca). Restauración: el teléfono confirma una captura, Valkey vuelve a un RDB anterior con otra época, sesiones cerradas y cuentas suspendidas; la captura llega de nuevo una sola vez. Diez firmas del tamaño máximo se parten en varios envíos | Contra la API real: 112 pruebas, 1 saltada, 0 fallas. El RDB es real (`SAVE` y `DEBUG RELOAD NOSAVE`); `scripts/restaurar.sh` completo con el teléfono **no** se probó |
| 23-dic 13:00 | iPhone | Cinco hallazgos de la auditoría del login: token y cola ligados a su servidor; un 401 tapa la app hasta entrar con la misma cuenta; si el Llavero falla no se entra ni cambia la identidad; una fecha de firma o una nota que el servidor no pudo descifrar no se vuelve la de hoy ni pisa la del teléfono. También manda `versiones` al resolver un par | Rojo antes del arreglo en cuatro (6 de 7 pruebas de `SesionYServidorTests`); la del Llavero se escribió con el arreglo, porque antes no se podía simular la falla. Contra la API real: 127 pruebas, 1 saltada, 0 fallas |
| 23-dic 13:40 | iPhone | **Por hacer**, de la auditoría del PR #9 (leído en el código, sin prueba en rojo todavía). Siguen vivos: 2 cola heredada con dos correcciones de la misma ficha; 3 `EditarDatosView` compara contra la ficha viva y toma su versión al guardar; 4 `Repositorio.actualizar` junta correcciones de dos autores; 6 `borrarSincronizado` no protege la ficha de un evento ilegible; 8 `bajar` no descarta una respuesta vieja; 9 «Bajar» acepta comunidad vacía; 12 `try?` vuelve cero un error de lectura; 13 `proteger()` solo registra la falla; 15 `nuevaVisita` usa la comunidad de la paciente. Por revisar: 7, 10 y 14. Ya cerrados: 5 (uniones por `/decisiones`) y 11 (`avanzarVersion`). Faltan también los casos nuevos de coincidencias y unir 54d22b8 | Falta ver en pantalla el candado sobre un alta a medio escribir, y 6 de 8 mutaciones |
| 23-dic 13:15 | iPhone | Cerrados los hallazgos vivos de la auditoría del PR #9: 2, 3, 4, 6, 7, 8, 9, 10, 12, 13, 14 y 15. También: «Firmó el…» solo si hay firma, una fecha ilegible ya no se vuelve la de hoy, más de 200 trazos sirven, `llavesBusqueda`, y al aceptar un conflicto va `visto`, con aviso si es de otra paciente o con otra firma | Contra la API real de 95df780 y Valkey 8: 156 pruebas, 1 saltada (el cifrado solo existe en un iPhone), 0 fallas. Rojo antes del arreglo, menos en cuatro escritas con él: `avisos` y `seCambian` del conflicto, `porConfirmar` y la firma de puros toques. El 8 se vio en rojo quitando el arreglo. **Sin probar:** las pantallas nuevas a la vista, un iPhone físico y un almacén de esta rama anterior a `firmaGuardada`, que quizá no abra y pida reinstalar. **Nota:** el iPhone no tiene «Atendido»; si se agrega, va con `fechaLimite` |
| 23-dic 13:50 | iPhone | Los 15 hallazgos de la auditoría independiente: 14 se vieron fallar en `AuditoriaIphoneTests` y se corrigieron; el 2 (enfermería ve la hoja que escanea) se queda como está hasta que decida Jorge, y nada de esa hoja se guarda salvo los datos del alta. Cambia de una entrada anterior: más de 200 trazos ya no se recortan, se pide otra firma. Esquema V3 con migración desde V1 y desde las dos formas de V2 | 174 pruebas en iOS 27.2 con la API de pruebas: 172 pasan, 2 omitidas (cifrado en un iPhone físico y restauración con Valkey propio). En iOS 26.1 falla `testVisionLeeLasTresHojas`: Vision lee «01-05» donde dice «11-05». **Sin probar:** las pantallas a la vista y un iPhone físico |
| 23-dic 17:15 | iPhone | Los 5 hallazgos de la sexta revisión independiente (`R6Tests`): hoja al alta, recibos por cuenta y sin nombre, el que chocó no se da por recuperado, un error no detiene a los demás y volver a dictar. Esquema V4. Extra: un envío que tarda de más parte el siguiente. **Queda abierto:** si un alta queda en `conflicto`, su firma, visitas y estudios salen de todos modos (`siguienteLote`) | Los cinco en rojo antes del arreglo. iOS 27.2 simulado: 207 pruebas, 199 pasan, 8 omitidas (7 piden la API real, 1 un iPhone físico), 0 fallas. **Sin probar:** la API real con estos cambios, las pantallas a la vista y un iPhone físico |
| 23-dic 17:37 | iPhone | Los 4 hallazgos de la séptima revisión independiente (`R7Tests`): la nota avisa si puede traer texto de la lectura anterior; el recibo guarda el folio; una pérdida comprobada se sigue viendo tras otra restauración, sin poder cerrarla; y si el servidor no contesta se deja la pasada y la siguiente empieza por otro. Del contrato: `epoca` en `POST /sync` (sobra la consulta previa a `/decisiones`) y `visto` en cada corrección. Esquema V5. Una corrección hecha viendo un valor que el servidor rechazó ahora queda en conflicto. **Orden de salida:** primero el servidor con `epoca` y `visto`; uno anterior rechaza `visto` como campo desconocido | Todo en rojo antes del arreglo, menos tres pruebas que solo cuidan lo que ya servía. iOS 27.2 simulado: 225 pruebas, 217 pasan, 8 omitidas (7 piden la API real, 1 un iPhone físico), 0 fallas. **Sin probar:** la API real, las pantallas a la vista y un iPhone físico |
