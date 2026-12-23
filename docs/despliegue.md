# Despliegue en un servidor

Una sola máquina con Docker: Valkey, la API con el panel y, si hace falta, un proxy con TLS. **Todavía no es apto para datos reales**; lo que falta está al final.

## Primera vez

Antes de instalar, crea la llave de los respaldos **en tu computadora, no en el servidor**, desde una copia del repo:

```bash
docker build -q -t age-rosa despliegue/age
(umask 077; docker run --rm --entrypoint /age-keygen age-rosa > respaldos-rosa.key)
grep 'public key' respaldos-rosa.key   # lo que empieza con age1 va en RESPALDO_LLAVE_PUBLICA
```

Guarda `respaldos-rosa.key` en el gestor de contraseñas de la organización, al alcance de dos personas. Si se pierde, ningún respaldo se puede abrir. En el servidor:

```bash
git clone https://github.com/jorge-ivan-jimenez-reyes/expediente-rosa.git && cd expediente-rosa
umask 077
cat > .env <<FIN
VERSION=$(git rev-parse --short HEAD)
VALKEY_CONTRASENA=$(openssl rand -hex 24)
CLAVE_DATOS=$(openssl rand -base64 32)
DOMINIO=expediente.ejemplo.org
ORGANIZACION=/organizaciones/mia.json
ORGANIZACION_DIR=/etc/expediente-rosa
RESPALDO_LLAVE_PUBLICA=age1...
FIN
docker compose -f compose.prod.yml --profile tls up -d --build --wait
```

Antes del último comando, copia `panel/organizaciones/ejemplo.json` a `/etc/expediente-rosa/mia.json` y llénalo (ver «La organización»).

La API no arranca si `CLAVE_DATOS` no abre lo que ya está guardado: es una llave distinta, y seguir mezclaría datos que nadie podría leer juntos. Si la base ya venía mezclada, arranca con la llave que abre al menos la mitad de los datos y dice en el log cuántos no se abren. Con tres o más llaves puede que ninguna llegue: no arranca, no cambia nada y hay que separar los datos a mano.

Guarda `CLAVE_DATOS` también fuera del servidor, y no junto a los respaldos. Sin ella no se pueden leer las notas ni los consentimientos, tampoco los de un respaldo.

Si la máquina ya tiene nginx, omite `--profile tls` y apúntalo a `127.0.0.1:8787` con `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`. Sin ese encabezado, el límite de intentos cuenta a todas las personas como una sola. La búsqueda lleva nombres en la URL: en ese sitio usa un formato de log con `$uri`, sin `$request` ni `$args`, y para `/api/jornada/<comunidad>/en-vivo` apaga `proxy_buffering`.

## En AWS

`despliegue/aws/expediente-rosa.yml` crea todo en una cuenta: red, una EC2 ARM con disco cifrado, su IP, el bucket de respaldos y dos alarmas por correo. No abre SSH; se entra con Session Manager. Hay un stack por organización. **Crear el stack cuesta dinero y necesita autorización de quien paga la cuenta.**

```bash
export AWS_REGION=mx-central-1
aws cloudformation deploy --stack-name expediente-rosa --template-file despliegue/aws/expediente-rosa.yml \
  --capabilities CAPABILITY_IAM --parameter-overrides \
  Dominio=expediente.ejemplo.org CorreoAlertas=alertas@ejemplo.org \
  LlavePublicaRespaldo=age1... Version=$(git rev-parse HEAD) \
  Imagen=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 --query Parameter.Value --output text)
```

1. Apunta el registro A del dominio a la salida `Ip` y acepta el correo de confirmación de las alarmas.
2. Entra con `aws ssm start-session --target <Instancia>` y luego `sudo -i`. El primer arranque terminó cuando `cloud-init status --wait` dice `done`.
3. Copia `CLAVE_DATOS` de `/opt/expediente-rosa/.env` al gestor de contraseñas. La máquina la inventó y no hay otra copia.
4. Pon el archivo de la organización, agrega `ORGANIZACION` y `ORGANIZACION_DIR` a ese `.env` (ver «La organización») y levanta otra vez con `docker compose -f compose.prod.yml --profile tls up -d --wait`.
5. Crea las cuentas y haz el primer respaldo con `systemctl start respaldo`. Hasta entonces, la alarma `SinRespaldo` está encendida.

`Imagen` y `DiscoGB` no se cambian en un stack con datos, porque CloudFormation reemplazaría la máquina. El sistema se actualiza desde adentro, una vez al mes: `dnf upgrade -y --releasever=latest && reboot`.

| Costo al mes en mx-central-1 | USD |
|---|---|
| EC2 t4g.small, 730 h a 0.0176 | 12.85 |
| Disco gp3, 20 GB a 0.084 | 1.68 |
| IPv4 pública, 730 h a 0.005 | 3.65 |
| S3, hasta 15 GB de respaldos a 0.02415 | 0.36 |
| CloudWatch, una métrica y dos alarmas | 0.50 |
| **Total**, sin impuestos ni tráfico de salida | **19.04** |

Precios bajo demanda de la [lista pública de AWS](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/mx-central-1/index.csv), consultada el 23-dic-2026.

## La organización

Un archivo JSON trae todo lo que cambia de una organización a otra; el código no se toca. `ORGANIZACION` dice cuál se usa y `ORGANIZACION_DIR` es la carpeta del servidor que la API ve en `/organizaciones`. El contenedor no corre como root, así que la carpeta va con `chmod 755` y el archivo con `chmod 644`; no llevan secretos. Si algo está mal, la API no arranca y el log dice qué campo. Sin `ORGANIZACION`, en producción tampoco arranca: atendería con el consentimiento ficticio de la de ejemplo.

| Campo | |
|---|---|
| `nombre`, `nombreLegal`, `logo`, `colores` | El logo es una ruta del panel o `data:image/…`. Los colores necesitan contraste de 4.5. |
| `estados`, `etiquetas`, `formulario`, `estudios` | Cada campo del formulario es `oculto`, `opcional` u `obligatorio`. |
| `consentimiento` | El texto vigente. **No edites uno que alguien ya firmó:** pásalo a `consentimientosAnteriores` y publica otro con otra `version`. |
| `reglas` | Los plazos de seguimiento. `validadas` solo puede ser `true` con `validacion: { medico, cedula, fecha }`. La decide un médico de la organización. |

Los archivos del repo traen consentimientos ficticios y reglas sin validar. Mientras sea así, la API escribe `NO USAR CON PACIENTES REALES` al arrancar. Después de cambiar el archivo: `docker compose -f compose.prod.yml restart api`.

Un despliegue anterior a este cambio tomaba una organización por omisión: agrega `ORGANIZACION` a su `.env` antes de actualizar.

## Cuentas

```bash
docker compose -f compose.prod.yml exec api node dist/usuario.js alta <login> <rol> "<Nombre>" [cédula]
docker compose -f compose.prod.yml exec api node dist/usuario.js baja <login>
```

Roles: `enfermeria`, `medico`, `coordinacion`, `patologia`. La contraseña se muestra una sola vez.

## Respaldos

`scripts/respaldar.sh` copia toda la base con la API corriendo. Es la foto de un instante: tiene todo lo confirmado antes de empezar y no parte ninguna transacción. Se cifra con [age](https://age-encryption.org) antes de tocar el disco, y junto queda su `.sha256`.

El servidor solo tiene la llave pública, así que puede hacer respaldos pero no abrirlos. Quien robe el servidor o el bucket no obtiene los respaldos viejos. Lo que el cifrado no prueba es quién hizo el archivo, así que restaura solo los que salieron de tu bucket o de tu servidor.

| En `.env` | |
|---|---|
| `RESPALDO_LLAVE_PUBLICA` | Obligatoria. |
| `RESPALDO_DIR` | Carpeta local. Por omisión, `respaldos/`. |
| `RESPALDO_CONSERVAR` | Cuántos se quedan en la carpeta. Por omisión, 14. |
| `RESPALDO_S3` | Opcional, `s3://bucket/carpeta`. Necesita `aws` instalado. Ahí los borra el ciclo de vida del bucket: 90 días en la plantilla. |

En AWS corre solo a las 3 de la mañana, y si pasan 26 horas sin un respaldo en S3 llega un correo. En otro servidor, prográmalo tú y revisa que corra; el script termina en error si algo falla:

```
0 3 * * * /ruta/a/expediente-rosa/scripts/respaldar.sh
```

Lo que se puede perder y cuánto se tarda en volver, medido en una laptop con `scripts/probar-respaldo.sh`:

- **RPO: un día**, lo que pasa entre un respaldo y el siguiente. La foto se tomó en menos de 2 segundos, con 5,000 y con 200,000 llaves. Para perder menos, respalda más seguido.
- **RTO: unos 25 segundos** desde `restaurar.sh` hasta que la API responde, con 200,000 llaves y un archivo de 14 MB. A eso súmale crear la máquina, que instaló y construyó todo en 3.5 minutos en un contenedor de Amazon Linux, y lo que tarde una persona en juntar las llaves y mover el DNS. Falta medirlo en AWS.

## Restaurar

Necesitas el respaldo con su `.sha256`, `respaldos-rosa.key` y la `CLAVE_DATOS` de cuando se hizo.

1. **Máquina.** Si la anterior ya no sirve, instala una nueva con los pasos de arriba. En su `.env`, cambia `CLAVE_DATOS` por la que guardaste.
2. **Archivos.** En AWS, `aws s3 ls s3://<CubetaRespaldos>/respaldos/` y `aws s3 cp` del respaldo y su `.sha256`. Un stack nuevo no puede leer el bucket del anterior: cópialos antes al bucket nuevo con una cuenta que vea los dos.
3. **Llave.** Pégala en memoria, no en el disco: `(umask 077; cat > /dev/shm/llave)`, pega y termina con Ctrl-D.
4. **Restaurar.**

   ```bash
   scripts/restaurar.sh --llave /dev/shm/llave expediente-rosa-<fecha>.rdb.age; rm /dev/shm/llave
   ```

   Revisa la huella, descifra y carga el respaldo en un Valkey aparte. También comprueba que `CLAVE_DATOS` sea la correcta. Si algo falla, la base sigue como estaba y la API no se detiene. Si la base ya tiene datos se niega; con `--reemplazar` los aparta en el mismo volumen, sin borrarlos.
5. **Cuentas.** Nadie puede entrar todavía. El respaldo trae las bajas y contraseñas de ese día, así que al restaurar se cierran todas las sesiones, se olvidan los aparatos conocidos y todas las cuentas quedan suspendidas, antes de que la API lea la base.

   ```bash
   usuario() { docker compose -f compose.prod.yml exec api node dist/usuario.js "$@"; }
   usuario lista                        # quién hay y quién está suspendida
   usuario baja <login>                 # repite las bajas posteriores al respaldo
   usuario alta <login> <rol> "<Nombre>" # si desde entonces cambió de rol o de nombre
   usuario reactivar <login>            # imprime una contraseña nueva y el rol que tenía ese día
   usuario reactivar --todas <código>   # el código sale en la lista y cambia si la lista cambia
   ```

   Ninguna contraseña del respaldo vuelve a servir. Revisa que el rol siga siendo el correcto antes de entregar la nueva.

   También cambia la `epoca` de la base: así los teléfonos saben que tienen que volver a mandar lo de los últimos días.
6. **Comprobar.** Entra al panel, abre un expediente y lee una nota.
7. **DNS.** Si la máquina es nueva, apunta el dominio a su IP.
8. **Limpiar.** La base apartada son expedientes. Cuando ya no haga falta: `docker compose -f compose.prod.yml exec valkey sh -c 'rm -r /data/anterior-*'`.

Lo capturado después del respaldo no vuelve solo: depende de que los teléfonos lo reenvíen. Haz un simulacro cada tres meses en una máquina desechable y anota cuánto tardó.

## Actualizar

```bash
scripts/respaldar.sh          # en AWS: systemctl start respaldo
git fetch && git checkout --detach origin/main
sed -i "s/^VERSION=.*/VERSION=$(git rev-parse --short HEAD)/" .env
docker compose -f compose.prod.yml --profile tls up -d --build --force-recreate --wait
curl -s localhost:8787/api/salud   # "version" es el commit nuevo
```

`--force-recreate` hace que Valkey y el proxy tomen sus archivos de configuración nuevos. Son unos segundos sin servicio. Sin el proxy, omite `--profile tls`.

Para regresar, haz lo mismo con `git checkout --detach <commit anterior>` y sin `--build`: la imagen anterior sigue en la máquina. Los datos se quedan. Restaura el respaldo solo si la versión nueva los dañó, porque se pierde lo capturado desde entonces.

## Comprobar

`scripts/probar-produccion.sh` levanta una copia aparte con secretos desechables y revisa puertos, permisos de Valkey, sesión obligatoria, cifrado, que lo confirmado sobreviva a matar Valkey y que la API se niegue a arrancar mal configurada.

`scripts/probar-respaldo.sh` siembra datos ficticios, respalda mientras la API escribe, destruye el volumen, restaura y compara una huella de todo el contenido. Comprueba que una sesión cerrada, una baja y una contraseña vieja no revivan. Luego intenta restaurar respaldos dañados, incompletos y con otra llave, y comprueba que no tocan nada.

El CI corre los dos en cada PR.

## Capacidad

Medido el 23-dic-2026 en una laptop compartida, con datos ficticios: 60,000 pacientes, 80,000 estudios, 1,000 pares en la cola y 500 conflictos. Son cifras para comparar, no una promesa. **Las de tiempo y las de la API salieron de una versión anterior de estas herramientas, que tenía errores: hay que repetirlas** (ver «Qué no está medido»).

**Memoria de Valkey.** Usó 613 MB, unos 10.7 KB por paciente. La mitad, 305 MB, son las firmas. **No cabe en los 512 MB de `valkey.conf`.** Al pasar del 75% de `maxmemory` ya hay que hacer algo, así que lo que cuenta es la columna de en medio:

| `maxmemory` | Pacientes al 75% | Con la memoria agotada |
|---|---|---|
| 512 MB, hoy | unas 37,500 | unas 50,000 |
| 1 GB | unas 75,000 | unas 100,000 |

La cuenta es lineal, y la base no lo es: las firmas, los reintentos, los conflictos y la bitácora, que no se recorta, crecen aunque no entren pacientes nuevas. `pnpm carga:memoria` hace la cuenta con la base que tengas.

Propuesta, sin aplicar todavía, porque cambia la máquina y el costo:

| | Hoy | Para 60,000 pacientes | Qué la respalda |
|---|---|---|---|
| `maxmemory` | 512 MB | 1 GB | Con 613 MB queda al 60% |
| `mem_limit` de Valkey | 1 GB | 2 GB | Nada todavía: falta medir cuánto pide al reescribir el AOF con teléfonos encima |
| `mem_limit` de la API | 512 MB | 1 GB | Nada todavía: solo se probó limitando la memoria de JavaScript, no la del contenedor |
| Máquina | t4g.small, 2 GB | 4 GB | Nada todavía: no se han probado juntos los dos servicios, el sistema y sus picos |

Comprimir la firma antes de cifrarla la bajó de unos 4,140 a 1,435 caracteres en una muestra. No está hecho: una versión anterior de la API no podría leerlas, y eso impide regresar.

**Tiempos**, en milisegundos, con 256 MB para JavaScript y Valkey sin disco. Otros procesos usaban la laptop, con carga de 11 a 38 en 10 núcleos, así que hay ruido: «Hernández» salió más lenta sola que con teléfonos, con 3 muestras. Con tan pocas, el p95 es simplemente la más lenta:

| Ruta | Sola, p50 | Sola, p95 | Con 20 teléfonos, p50 | Con 20 teléfonos, p95 |
|---|---|---|---|---|
| Abrir una ficha | 35 | 85 | 327 | 640 |
| Bajar una comunidad de 200 | 69 | 301 | 361 | 924 |
| Bajar una comunidad de 4,000 | 967 | 3,900 | 2,957 | 3,222 |
| Buscar «Hernández» | 4,159 | 4,219 | 1,046 | 1,289 |
| Seguimiento, médico | 125 | 245 | 401 | 615 |
| Unir dos fichas | 43 | 96 | 599 | 981 |
| Resumen | 2,040 | 2,230 | 16,811 | 32,200 |
| Bitácora de una paciente | 1,412 | 1,696 | 12,678 | 15,146 |

La lista de seguimiento de esa base era mucho más larga que la de una organización que sí atiende: el generador creía haber atendido lo viejo y no lo hacía. Los eventos que se decían subidos por los teléfonos contaban también los rechazados.

La meta era un p95 de 300 ms. Sola la cumplen las rutas de una ficha; con 20 teléfonos subiendo sin parar, casi ninguna. El límite es el procesador de la API, que atiende todo en un solo proceso: el script de Valkey que más tardó fue de 41 ms.

El primer arranque con esa base contesta de inmediato y tardó 90 s en terminar de poner los datos al día; los siguientes, menos de un segundo.

**El asistente** puede tumbar la API: lee a todas las pacientes y toda la bitácora del día. Se cayó con 256 MB para JavaScript y la bitácora de tres años fechada el mismo día, que es su peor caso y no el normal. El generador ahora reparte la bitácora en los tres años; el peor caso se reproduce con `pnpm carga:generar --bitacora-hoy`. La medición completa prueba los dos.

**Lo que se pierde.** Todo esto se probó con 2,000 pacientes inventadas; con la base llena, todavía no. Se comparó el contenido completo de cada ficha antes y después: resultado, clasificación, nota, visitas, firmas, seguimiento, índices, decisión y bitácora.

- **Caídas.** En una máquina de GitHub, con cuatro semillas por caso y en cada una seis muertes de la API, seis de Valkey y respuestas cortadas a la mitad:

  | Modo de Valkey | Disco normal | Disco frenado a 2 MB/s y 100 escrituras por segundo |
  |---|---|---|
  | `always`, el de producción | nada perdido, 35,500 eventos | nada perdido, 2,900 eventos |
  | `everysec` | nada perdido, 46,500 eventos | **perdió eventos ya confirmados** en una; las otras tres no terminaron |

  Con `everysec` Valkey contesta antes de escribir si el disco va lento. En una de esas corridas faltaron 229 registros que el teléfono ya daba por guardados, con su bitácora. En las otras tres quedaron de 4 a 7 eventos que nunca entraron; lo más probable es que se perdiera el alta de la que dependían, sin comprobarlo. `always` escribe antes de contestar, a cambio de ir más despacio con un disco lento. **No lo cambies**, y si algún día Valkey corre en un servicio administrado, comprueba que ofrezca lo mismo.

  La misma prueba detectó cinco versiones de la API descompuestas a propósito, así que un resultado limpio sí dice algo.
- **Memoria agotada a mitad de un lote.** Lo que ya entró se queda. Con `protocolo: 1` la API contesta 200 y dice evento por evento cuáles se aplicaron y cuáles se rechazaron, y el teléfono conserva esos. Sin `protocolo` contesta 500 aunque una parte ya se haya guardado; al reenviar el lote cuenta como repetida. En los dos casos no quedó ningún evento a medias, se pudo seguir leyendo y al haber lugar todo entró una vez.
- **Respaldo restaurado.** Un teléfono simulado notó solo el cambio de época y volvió a mandar lo de los últimos siete días. **No vuelve** lo que se confirmó hace más de siete días, ni lo que coordinación decidió en el panel después del respaldo, como una unión: esas decisiones no están en ningún teléfono.

**Cuándo ya no basta:** la memoria pasa del 75% de `maxmemory`, un script pasa de 50 ms en `SLOWLOG`, o el resumen tarda más de lo que coordinación acepta esperar.

**Qué no está medido:**

- Los tiempos y la memoria de la API con 60,000 pacientes, dentro de un contenedor con su límite completo y con el AOF encendido.
- El pico de Valkey al reescribir el AOF con esa base y teléfonos subiendo.
- Los desastres con la base llena.
- Un corte de luz. Matar el proceso no es apagar la máquina.
- Las apps de iPhone y Android recuperándose de un respaldo: se probó con un teléfono simulado que cumple el contrato.
- La máquina de AWS.

Un solo comando, desde `api/`, está hecho para medir los tres primeros puntos de esa lista: genera la base, la mide sola y con 20 teléfonos con la API en 512 MB y en 1 GB, la tumba, deja un resumen y borra sus contenedores. Usa un Valkey propio y no descarga imágenes:

```bash
pnpm carga:completa
```

El ensayo chico ya corrió completo, con `always` y con `everysec`, en unos 3 minutos. El de 60,000, todavía no.

Antes de empezar revisa que haya disco (calcula 4 GB libres para 60,000 pacientes; es una estimación) y espera a que la máquina se desocupe. Calcula entre 45 y 90 minutos, también sin medir. Con `--pacientes 2000 --memorias 512 --segundos 2 --caidas 4` es el ensayo chico. Sale con error si algo no cuadra, y `resumen.md` dice qué.

Por partes, en una base vacía. `carga:generar` se niega si la base tiene cualquier cosa, y los demás si no la creó él; las contraseñas y la llave son nuevas en cada corrida:

```bash
export VALKEY_URL=redis://127.0.0.1:6418
pnpm carga:generar && pnpm carga:memoria
pnpm carga:medir --contenedor <el de ese Valkey> --memoria 512
pnpm caidas --llena --contenedor <el de ese Valkey>
```

## Antes de guardar datos reales

- Un simulacro de restauración en la máquina de verdad, con una persona siguiendo estos pasos. La ida y vuelta la prueba un script, no se ha hecho en AWS.
- La llave de los respaldos y `CLAVE_DATOS` guardadas por separado, al alcance de dos personas.
- Autorización por recurso, bitácora de lecturas y firma del consentimiento en el servidor.
- El stack creado en una cuenta de AWS dedicada, contrato de encargo y aviso de privacidad.
- Cuánto tiempo se guardan los respaldos, decidido con quien lleve la parte legal.
- Revisión de una persona sobre el login.
