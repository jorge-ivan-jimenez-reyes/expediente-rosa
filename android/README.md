# Android

App nativa en Kotlin, Jetpack Compose y Material 3. Hace lo mismo que la de iPhone en campo: entrar, bajar la comunidad, buscar, dar de alta con consentimiento y firma, registrar visitas y estudios, corregir datos, ver qué no se mandó y, para coordinación, revisar duplicados. Todo se guarda primero en el teléfono y se manda al volver la señal.

**No está lista para usarse con pacientes.** No se ha probado en un teléfono físico. Qué corre y qué no, abajo en «Probar».

| Módulo | Qué tiene |
|---|---|
| `nucleo/` | Las reglas, sin nada de Android: contrato, coincidencias, edad, captura, cola, cliente HTTP y sincronización. Se prueba en la JVM. |
| `app/` | Room, Keystore, WorkManager y las pantallas. No repite reglas: si algo no necesita Android, va en `nucleo/`. |

## Cómo guarda y manda

- Cada captura queda junto con su evento en una transacción de Room (`Almacen` es la interfaz; `AlmacenRoom`, la de verdad).
- La cola va en orden y solo suelta lo que el servidor confirmó por su nombre. Lo rechazado se queda, con su motivo, en Jornada y en el expediente. Un JSON dañado se aparta sin detener a los demás.
- Lo que ya salió hacia el servidor no se cambia, aunque no haya contestado. Una corrección nueva de la misma paciente espera en la cola a saber qué pasó con la anterior; la de otra cuenta siempre va aparte, con su autora. Si la primera no entró y se puede reintentar, las siguientes la esperan también en las vueltas que siguen.
- Una corrección viaja con la versión que la persona tenía enfrente al abrir el formulario, no con la última que bajó. También lleva `visto`: lo que esa persona tenía a la vista en cada campo que cambia. Se guarda al capturar y no se vuelve a calcular; así, tras restaurar un respaldo, una corrección de antes no pisa lo que ya es otra historia con la misma versión. Lo que ya estaba en la cola sin `visto` se manda igual que antes. Un servidor que no conoce ese campo rechaza la corrección y se queda en la cola: primero se actualiza el servidor.
- Un alta que el servidor rechazó solo la corrige la cuenta que la capturó, y sigue a su nombre; las demás ven de quién es. Lo que guardó la primera versión no dice la cuenta: lo corrige quien esté. Si al guardar esa alta se está mandando otra vez, no se guarda nada a medias: se avisa y lo escrito y la firma siguen en pantalla. Si entró mientras se corregía, van la corrección y la firma nueva.
- Un papanicolaou que quedó por confirmar se le avisa a quien lo capturó y a quien lo subió. Junto al aviso solo se guardan los ids del estudio y de la paciente: al abrirlo, la ficha se baja con los permisos de esa cuenta. Si se supo de quién era por una unión y restauran un respaldo, eso se olvida: el aviso se queda y dice que se está comprobando.
- Si un envío se corta por tiempo, el siguiente manda la mitad de eventos y vuelve a crecer cuando algo sale de la cola con ese tamaño. Lo rechazado en definitiva se vuelve a intentar al final de cada vuelta, con lo que depende de eso, para que no detenga a lo demás.
- Lo confirmado se guarda 7 días: si el servidor restaura un respaldo (cambia `epoca`), se vuelve a mandar en su orden. Cada envío lleva la época que el teléfono conoce; si la base es otra, el servidor contesta 409 con la nueva sin aplicar nada y se empieza por lo más viejo. Uno que ignora ese campo aplica primero lo último, y una corrección hecha encima de otra puede acabar con coordinación. Los estudios y visitas que bajaron antes y no vuelven a bajar quedan aparte, en «Por conciliar»: pueden ser de otra paciente. Una ficha que no se dio de alta en ese teléfono, o que alguien corrigió después, queda en duda hasta que el servidor la vuelva a mandar; mientras tanto se le puede capturar. Si contesta que no la tiene, se dice y la salida es volver a registrarla con su firma: conserva id y folio, y lo que esperaba en la cola entra con esa alta.
- Lo que el servidor rechaza pero deja reintentar se intenta solo, cada vez más espaciado, con la app cerrada.
- Al salir se borra del teléfono lo que ya está en el servidor. Lo que falta mandar se queda, sin su resultado, clasificación, conducta ni nota a la vista: vuelven si entra alguien que puede verlos.
- Una base dañada no se borra: la app lo dice y no deja capturar encima.

## Seguridad

El token va cifrado con una llave del Keystore. Nada va a los respaldos de Google ni a otro teléfono. La pantalla no se puede capturar ni se ve en recientes. Solo HTTPS; la variante de desarrollo permite HTTP hacia la computadora y nada más. La base de datos **no** tiene cifrado propio: depende del cifrado del teléfono, así que tiene que tener bloqueo de pantalla (la app avisa si no). El cifrado de la base es una decisión pendiente; mientras no se tome, no se puede decir que lo clínico está cifrado en el teléfono. Un estudio de un médico que falta mandar sigue completo dentro de la cola, sin cifrar aparte: ninguna pantalla lo enseña a enfermería, pero quien pueda sacar la base del teléfono lo podría leer.

Sin un token que se pueda leer hay que volver a entrar, y para eso hace falta señal. No se borra nada mientras tanto.

Si el servidor contesta que la sesión ya no vale (401), los resultados dejan de verse hasta volver a entrar. Se puede seguir capturando y no se borra nada. Sin señal no cambia nada.

La firma se borra si cambian los datos de la paciente, menos el municipio, o el texto de consentimiento. Vale también al corregir un alta que nunca entró: tiene que volver a firmar.

## Qué cambia por organización

Nombre, logo, color, texto de consentimiento, campos del alta, tipos de estudio y estados salen de `GET /organizacion` y se guardan para usarlos sin señal. No hay nada de una organización en el código. Un color que no se lee bien no se usa. Sin texto de consentimiento no hay altas.

## Compilar

JDK 17 o más y el SDK de Android (plataforma 37.1, build-tools 37.0.0) en `ANDROID_HOME`. No hace falta Android Studio.

```sh
cd android
./gradlew :app:assembleDebug -Prosa.api=http://10.0.2.2:8787/api   # 10.0.2.2: la computadora, desde el emulador
./gradlew :app:assembleRelease -Prosa.api=https://servidor/api     # sin https no compila; sale sin firmar
```

`-Prosa.capturas` permite tomar capturas de pantalla en la variante de desarrollo.

## Probar

| Qué | Cómo | Necesita |
|---|---|---|
| Núcleo | `android/probar.sh` | Solo Docker |
| Núcleo, Room, sincronización y pantallas | `./gradlew :nucleo:test :app:testDebugUnitTest` | SDK |
| Núcleo contra una API de verdad: reenvíos, conflictos, uniones, cursor y permisos | `./gradlew :nucleo:apiReal -Papi=http://127.0.0.1:8787/api` | JDK y una API de pruebas con las cuentas de la demo |
| Camino real: modo avión, matar la app, volver la señal, llegó una sola vez | `android/probar-emulador.sh` | Emulador o teléfono, y una API de pruebas. También corre en el CI |

Las pruebas de pantallas dejan una captura de cada una en `app/build/capturas/`. `./gradlew :nucleo:servidorFalso` levanta un servidor que cumple el contrato en el puerto 8815, para usar la app a mano. Solo datos ficticios.

La primera vez, `probar.sh` baja Gradle al volumen `rosa-gradle`; se borra con `docker volume rm rosa-gradle`.

## Falta

- Escanear hojas con la cámara, dictado, resumen y explicación con IA, y en Revisión los conflictos, el seguimiento y la bitácora: están en el iPhone o en el panel.
- Firma de la app para distribuirla.
- La conducta que se propone al elegir BI-RADS o Bethesda es la misma que en el iPhone y necesita validación médica.

## Cambiar un caso, el contrato o la base

- Un caso nuevo de coincidencias va en `contrato/casos-coincidencias.json`. El puntaje es el que da TypeScript (`pnpm test` lo muestra al fallar). `defecto` marca un resultado conocido que está mal.
- El contrato se cambia en `api/src/esquemas.ts` y se regenera con `pnpm contrato` dentro de `api/`.
- Cambiar una tabla pide subir la versión de `Base` y escribir su migración. Nunca destructiva: hay capturas sin mandar.
