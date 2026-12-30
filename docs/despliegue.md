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

### Detrás de un nginx que ya existe

Si el servidor ya tiene nginx con su certificado, no levantes el proxy de este repo: los puertos 80 y 443 ya están ocupados. Omite `--profile tls` y `DOMINIO`:

```bash
docker compose -f compose.prod.yml up -d --build --wait
```

Así la API queda publicada solo en `127.0.0.1:${PUERTO_API}`, 8787 si no pones `PUERTO_API` en `.env`. Desde afuera no se llega a ese puerto; solo entra lo que nginx le pase. Un sitio de ejemplo, con el certificado que ya tengas:

```nginx
# Sin nombres en el log: la búsqueda los lleva en la URL. $uri no trae lo que va después de «?».
log_format sin_consulta '$remote_addr [$time_local] $request_method $uri $status $body_bytes_sent';

server {
    listen 443 ssl;
    http2 on;                      # nginx 1.25.1 o más; antes, `listen 443 ssl http2;`
    server_name expediente.ejemplo.org;

    ssl_certificate     /etc/ssl/ejemplo.org/fullchain.pem;
    ssl_certificate_key /etc/ssl/ejemplo.org/privkey.pem;

    access_log /var/log/nginx/expediente.log sin_consulta;
    client_max_body_size 2m;       # un lote de sincronización llega a 2 MB; el tope de fábrica es 1

    add_header Strict-Transport-Security "max-age=31536000" always;

    location / {
        proxy_pass http://127.0.0.1:8787;   # el valor de PUERTO_API
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;   # con muchos teléfonos subiendo a la vez, un lote pasó de un minuto
    }

    # El tablero en vivo es una conexión que se queda abierta.
    location ~ ^/api/jornada/[^/]+/en-vivo$ {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}

server {
    listen 80;
    server_name expediente.ejemplo.org;
    return 301 https://$host$request_uri;
}
```

Revisa con `nginx -t` antes de recargar. Qué hace cada cosa:

- **`X-Forwarded-For` con la IP real.** `compose.prod.yml` arranca la API con `PROXY_CONFIANZA=1`: en vez de la IP de la conexión, que detrás de un proxy siempre es la del proxy, toma el **último** valor de ese encabezado como el origen de cada intento de entrar. `$proxy_add_x_forwarded_for` agrega al final la IP de quien se conectó a nginx, que es justo esa. Sin el encabezado, todas las personas cuentan como un solo origen: 18 contraseñas mal escritas entre todas y nadie más entra desde un aparato nuevo durante 15 minutos.
- **Por qué importa `PROXY_CONFIANZA`.** Ese encabezado lo puede escribir cualquiera. La API le cree solo porque a su puerto no llega nadie más que el proxy. Si publicas el puerto hacia afuera (`0.0.0.0`, una regla del firewall, otro proxy que no lo reescriba), quien llegue directo inventa una IP distinta en cada intento y el límite por origen deja de servir. Al revés, si corres la API sin proxy, déjala sin `PROXY_CONFIANZA`.
- **Otro proxy delante de nginx** (un balanceador o una CDN). Entonces quien se conecta a nginx es ese proxy y el último valor sería su IP. Configura `set_real_ip_from` con sus rangos y `real_ip_header` en nginx, para que `$remote_addr` vuelva a ser la persona.
- **HSTS.** La API no manda `Strict-Transport-Security` en esta configuración: le toca a quien tiene el certificado. Con `always` va también en las respuestas de error. Ponlo cuando el sitio ya funcione bien por https, porque los navegadores lo recuerdan un año.
- **`Host` y `X-Forwarded-Proto`.** La API de hoy no decide nada con ellos; van para que lo que corra detrás sepa con qué nombre y por https llegó la petición, y no haya que tocar nginx cuando lo necesite. La cookie de sesión ya sale marcada `Secure` en producción.
- **IPv6.** Si nginx escucha en IPv6, la API cuenta cada dirección por su red /64. No hace falta quitar el registro AAAA, como en el camino de AWS.

Para comprobarlo, desde otra máquina: `HUMO_USUARIO=… HUMO_CONTRASENA=… scripts/humo.sh https://expediente.ejemplo.org`, y `curl -sI https://expediente.ejemplo.org/api/salud | grep -i strict` tiene que mostrar el encabezado una sola vez. En el servidor, `docker compose -f compose.prod.yml port api 8787` tiene que decir `127.0.0.1:` y el puerto.

## Sin Docker

Para una máquina que ya tiene `node` 22 o más y `valkey-server` (una Mac, por ejemplo). Valkey y la API escuchan solo en `127.0.0.1`; los ajustes están en `despliegue/nativo/env.ejemplo` y los secretos se inventan en esa máquina, en la carpeta `.rosa` (o donde diga `ROSA_DIR`).

```bash
despliegue/nativo/rosa.sh preparar    # secretos, cuentas de Valkey y api/dist
despliegue/nativo/rosa.sh levantar    # espera a que /api/salud conteste
despliegue/nativo/rosa.sh demo        # cuentas con contraseñas nuevas y las pacientes ficticias de seed/
despliegue/nativo/rosa.sh humo        # scripts/humo.sh contra esta instalación
despliegue/nativo/rosa.sh respaldar   # copia la base y comprueba que se puede cargar
```

Valkey arranca con el mismo `despliegue/valkey.conf` y las mismas cuentas recortadas que en Docker. Lo que este camino no trae: reinicio solo si la máquina se apaga (hay que darlo de alta en `launchd` o `systemd`), el proxy con https y `restaurar.sh`. Para salir a internet pon delante un proxy que dé https (con nginx, el sitio de «Detrás de un nginx que ya existe» sirve igual) y, en `.rosa/.env`, `PROXY_CONFIANZA=1`; si ese proxy no puede agregar cabeceras, también `HSTS=1`. El respaldo sin `RESPALDO_LLAVE_PUBLICA` queda sin cifrar: solo con datos ficticios.

`scripts/humo.sh <url>` sirve contra cualquier instalación, también por https: prueba salud, cabeceras, login, un alta por `/sync`, que se pueda volver a bajar y el panel. Deja una paciente ficticia con id fijo.

## En AWS

`despliegue/aws/expediente-rosa.yml` crea todo en una cuenta: red, una EC2 ARM con disco cifrado, su IP, el bucket de respaldos y tres alarmas por correo. No abre SSH; se entra con Session Manager. Hay un stack por organización. **Crear el stack cuesta dinero y necesita autorización de quien paga la cuenta.**

La región de México, `mx-central-1`, viene apagada en las cuentas: hay que activarla una vez, con una persona que tenga el permiso `account:EnableRegion`. No cuesta, y tarda de unos minutos a unas horas:

```bash
aws account enable-region --region-name mx-central-1
aws account get-region-opt-status --region-name mx-central-1   # seguir cuando diga ENABLED
```

También se activa en la consola, en la lista de regiones de la cuenta. Si la cuenta es parte de una organización de AWS, puede que solo la cuenta administradora pueda hacerlo. Si no la puedes activar, usa cualquier otra región cambiando `AWS_REGION`: la plantilla no trae la región escrita. Antes revisa ahí que exista `t4g.small` y los precios, que la tabla de abajo es de México, y decide con quien lleve la parte legal si los datos pueden vivir en ese país.

```bash
export AWS_REGION=mx-central-1
aws cloudformation deploy --stack-name expediente-rosa --template-file despliegue/aws/expediente-rosa.yml \
  --capabilities CAPABILITY_IAM --parameter-overrides \
  Dominio=expediente.ejemplo.org CorreoAlertas=alertas@ejemplo.org \
  LlavePublicaRespaldo=age1... Version=$(git rev-parse HEAD) \
  Imagen=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 --query Parameter.Value --output text)
```

1. Apunta el registro A del dominio a la salida `Ip`, sin registro AAAA: la red de Docker no tiene IPv6 y todas esas conexiones llegarían con la misma IP, así que compartirían el límite de intentos. Luego acepta el correo de confirmación de las alarmas.
2. Entra con `aws ssm start-session --target <Instancia>` y luego `sudo -i`. El primer arranque terminó cuando `cloud-init status --wait` dice `done`.
3. Copia `CLAVE_DATOS` de `/opt/expediente-rosa/.env` al gestor de contraseñas. La máquina la inventó y no hay otra copia.
4. Pon el archivo de la organización, agrega `ORGANIZACION` y `ORGANIZACION_DIR` a ese `.env` (ver «La organización») y levanta otra vez con `docker compose -f compose.prod.yml --profile tls up -d --wait`.
5. Crea las cuentas y haz el primer respaldo con `systemctl start respaldo`. Hasta entonces, la alarma `SinRespaldo` está encendida.

La máquina y la memoria se escogen juntas con `Tamano=chica`, `mediana` o `grande`; sin decirlo es `chica` (ver «Tamaños»). `Imagen` y `DiscoGB` no se cambian en un stack con datos, porque CloudFormation reemplazaría la máquina. El sistema se actualiza desde adentro, una vez al mes: `dnf upgrade -y --releasever=latest && reboot`.

| Costo al mes en mx-central-1 | USD |
|---|---|
| EC2 t4g.small, 730 h a 0.0176 | 12.85 |
| Disco gp3, 20 GB a 0.084 | 1.68 |
| IPv4 pública, 730 h a 0.005 | 3.65 |
| S3, hasta 15 GB de respaldos a 0.02415 | 0.36 |
| CloudWatch, dos métricas y tres alarmas | 0.90 |
| **Total**, sin impuestos ni tráfico de salida | **19.44** |

La cuenta es del tamaño `chica`. Los otros dos cambian solo el renglón de EC2; su precio está en la misma lista. Precios bajo demanda de la [lista pública de AWS](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/mx-central-1/index.csv), consultada el 23-dic-2026.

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

## Servidor de demostración

Para una instalación con datos ficticios que cualquiera puede probar: `scripts/demo-prod-reset.sh` la regresa a su punto de partida. **Borra toda la base**, así que tiene tres candados, y lo que no puede comprobar lo toma como un no:

1. **El archivo `.env` trae la línea `DEMO=1`.** Se lee el archivo de la carpeta del repo y nada más: la línea exacta, sin comentar, y la última si se repite. Un `DEMO=1` heredado del entorno no cuenta, y sin `.env`, o con uno que no se puede leer, no corre. `DEMO_CUENTAS` se lee igual.
2. **La base trae la marca de demostración.** Al sembrar, el reinicio deja la llave `demo:marca`, y en las corridas siguientes la exige. Una base con datos y sin esa marca no la sembró este script, y no se toca. La orden que borra vuelve a revisarla en el mismo paso en que borra.
3. **Las cuentas de la base son las del archivo.** Ni una de más, y cada una con el rol y la contraseña del archivo. Que se llamen igual no basta: una clínica de verdad también puede tener `enfermera`, `medico` y `coordinacion`, pero no con esas contraseñas.

La primera vez no hay marca, y por eso solo se acepta una base vacía: una instalación nueva, donde no hay nada que perder. No hay opción para saltarse la marca. Si el servidor de demostración ya tenía datos sembrados a mano, hay que quitarlos a mano una vez, con el volumen de Valkey (`docker compose -f compose.prod.yml down` y `docker volume rm` del volumen de datos), y después correr el reinicio.

Nunca pongas `DEMO=1` en el `.env` de un servidor con datos reales.

| En `.env` | |
|---|---|
| `DEMO` | `1`, escrito así en el archivo. Sin eso el script no toca nada. |
| `DEMO_CUENTAS` | Archivo con las cuentas, fuera del repo. Obligatorio, y también tiene que estar en el archivo. |
| `DEMO_SEED` | Las pacientes ficticias. Por omisión, `seed/pacientes.json`. |
| `DEMO_URL` | Por dónde entra la prueba de humo, por ejemplo `https://demo.ejemplo.org`. Por omisión, `http://127.0.0.1:8787`. |
| `ORGANIZACION` | La de siempre; el script no elige ninguna. Con datos ficticios, `ejemplo`. |

El archivo de cuentas lleva una por línea: `login rol contraseña [Nombre completo]`. Las líneas que empiezan con `#` no cuentan. Las contraseñas necesitan al menos 10 caracteres y no cambian entre un reinicio y otro, así que quien ya las tiene sigue entrando. Por lo mismo, si cambias una contraseña o un rol en el archivo, el siguiente reinicio se niega, porque la base ya no coincide: para cambiarlos hay que empezar con una base vacía, como la primera vez. Hace falta una cuenta de `coordinacion`: con ella se cargan las pacientes y corre el humo.

```bash
(umask 077; cat > /etc/expediente-rosa/cuentas-demo.txt <<FIN
enfermera enfermeria $(openssl rand -hex 8) Rocío Hernández (ficticia)
medico medico $(openssl rand -hex 8) Dr. Martín Cruz (ficticio)
coordinacion coordinacion $(openssl rand -hex 8) Ana López (ficticia)
patologia patologia $(openssl rand -hex 8) Dra. Patricia Ruiz (ficticia)
FIN
)
printf 'DEMO=1\nDEMO_CUENTAS=/etc/expediente-rosa/cuentas-demo.txt\n' >> .env
scripts/demo-prod-reset.sh
```

Lo que hace, en orden: revisa los candados; si hay `RESPALDO_LLAVE_PUBLICA`, corre `scripts/respaldar.sh` y no borra si el respaldo falla; detiene la API y vacía la base; la arranca, crea las cuentas, con todas las comunidades porque los datos son ficticios, y carga las pacientes; termina con `scripts/humo.sh`. Son unos segundos sin servicio. Queda exactamente lo del seed más la paciente del humo. Las sesiones abiertas se cierran y la base estrena época, así que un teléfono con capturas pendientes ve que la base es otra.

Termina con 0 si quedó lista; con 1 si se negó o falló antes de borrar, y la base quedó como estaba; y con 2 si falló con el borrado ya empezado, y entonces la demostración quedó vacía o a medias: vuelve a correrlo, que la marca se borra al final y la base se sigue reconociendo. En los dos casos dice en qué paso quedó y, si la API estaba detenida, la vuelve a levantar.

No corre a la vez que otro reinicio, un respaldo, una restauración o una actualización: `demo-prod-reset.sh`, `respaldar.sh`, `restaurar.sh` y `actualizar.sh` toman el mismo candado, la carpeta `.candado-operacion` en la raíz del repo, con el número del proceso que lo tiene. El que llega segundo sale con error sin tocar nada.

Un candado que quedó de una operación cortada no detiene a nadie: se releva solo si el proceso anotado ya no existe, si ese número ahora es de otro programa, o si no trae número y lleva más de un minuto así. Una operación que sigue viva no pierde el candado por tardar. Si varios llegan a la vez a un candado muerto, lo releva uno y los demás salen con error. El respaldo diario además nunca se queda sin correr por culpa del candado: si quien lo corre no puede escribir en la carpeta del repo, avisa y respalda sin candado, como hacía antes de que existiera. Los otros tres, en ese caso, se niegan y dicen que es por permiso.

En la máquina necesita `node` y `curl`, que usa el humo. En cron:

```
0 4 * * * /ruta/a/expediente-rosa/scripts/demo-prod-reset.sh
```

Si el servidor de demostración también respalda, pon el reinicio después del respaldo; cada reinicio hace el suyo y cuenta para `RESPALDO_CONSERVAR`.

### Comunidades de cada cuenta

El rol dice qué puede hacer una cuenta; las comunidades asignadas dicen con qué pacientes.

```bash
docker compose -f compose.prod.yml exec api node dist/usuario.js comunidades <login> "Comunidad Uno" "Comunidad Dos"
docker compose -f compose.prod.yml exec api node dist/usuario.js comunidades <login> --todas   # entra a todas, dicho a propósito
docker compose -f compose.prod.yml exec api node dist/usuario.js comunidades <login> --ninguna # quita la asignación: no ve pacientes
docker compose -f compose.prod.yml exec api node dist/usuario.js lista                          # dice quién tiene cuáles
```

- Una cuenta con comunidades asignadas solo lee y cambia a las pacientes cuya ficha dice una de ellas. Los nombres se comparan sin mayúsculas ni acentos.
- Coordinación ve todo, tenga o no asignación.
- **Una cuenta sin asignación no entra a ninguna paciente.** Así nacen las cuentas nuevas de enfermería, médico y patología, y así quedan las que ya existían al actualizar. `alta` lo avisa y `lista` las marca con «SIN COMUNIDADES». Para que una cuenta que no es de coordinación vea todas hay que decirlo con `--todas`; queda en la bitácora.
- **Al actualizar desde una versión sin comunidades:** las cuentas de enfermería, médico y patología dejan de ver pacientes hasta que se les asigne. Justo después de actualizar corre `lista` y dale a cada una sus comunidades (o `--todas` si de verdad atiende todas). No hay nada que migrar en la base: solo se agrega el campo `comunidades` a cada cuenta. Las cuentas del `demo` nacen con todas. Mientras tanto la cuenta entra, pero sus listas salen vacías, cada paciente contesta como si no existiera y lo que mande el teléfono se queda en su cola (`otra-comunidad`), sin perderse.
- **Cómo saber si quedó alguna sin asignar:** al arrancar, la API escribe en su registro `[alcance] N cuenta(s) activa(s) sin comunidades asignadas…`, y `curl -s https://expediente.ejemplo.org/api/salud` trae `"cuentasSinComunidades": N`. Es solo el número, sin nombres (para verlas, `lista`); no cuenta a coordinación, a las que tienen `--todas` ni a las suspendidas. Se vuelve a contar a lo más cada minuto, así que tras asignar puede tardar ese minuto en bajar; `null` quiere decir que no se pudieron contar.
- Aplica en la siguiente petición, sin volver a entrar. Un tablero en vivo ya abierto se cierra antes del siguiente aviso si a la cuenta le quitaron esa comunidad. Cambiar la contraseña con `alta` conserva la asignación; `baja` la borra con la cuenta. Cada asignación queda en la bitácora (`comunidades-asignadas`, con la cuenta y la lista).
- Manda la comunidad de la ficha, no el lugar de la visita.

Qué recibe una cuenta cuando pide algo de otra comunidad:

- Por id (una paciente o un estudio): exactamente lo que la ruta contesta cuando el id no existe (estado, cuerpo y cabeceras, también con el cuerpo mal), para que probar ids no diga cuáles hay. La respuesta la da la propia ruta con un id inventado. Un id que de verdad no existe da esa misma vuelta, para que tampoco el tiempo lo diga: a una cuenta con comunidades asignadas un 404 por id le cuesta dos pasadas por la API. En las rutas por estudio queda una diferencia de una o dos consultas a Valkey (buscar de quién es el estudio), que no se igualó.
- Una comunidad entera (`/api/pacientes?comunidad=`, el tablero de una jornada): 403 con `motivo: "otra-comunidad"`.
- En las listas (seguimiento, patología, búsqueda, jornadas) no aparece. La búsqueda aparta las ajenas antes de cada corte, así que no le quitan el lugar a las propias: con valkey-search el índice busca solo entre las comunidades de la cuenta; si alguna tiene más de una palabra o signos, esa cuenta busca por bloques.
- En `/api/sync` (protocolo 1) se rechaza solo ese registro, con `motivo: "otra-comunidad"` y `reintentable: false`; lo demás del envío se guarda. El registro se queda en la cola del teléfono, que ya no lo manda solo: la persona puede reintentarlo cuando coordinación le asigne esa comunidad a la cuenta, o descartarlo. Con `reintentable: true` el teléfono lo reenviaría en cada sincronización, sin fin y sin poder quitarlo. Los registros que dependen de un alta rechazada así se rechazan igual.
- En `/api/sync` con el formato de antes (sin `protocolo`), que no sabe rechazar un registro, se rechaza el envío entero con 403 y no se guarda nada.
- Si un alta se parece a una ficha de otra comunidad, el teléfono no recibe ni el id ni en qué se parece: solo `duplicadosFuera`, cuántas hay. El par queda en la cola de duplicados de coordinación. El compromiso, aceptado a propósito: ese número confirma que alguien con ese nombre y nacimiento tiene ficha en otra comunidad. Se dice porque callarlo deja a quien captura sin saber que hay que avisar a coordinación, y la paciente termina con dos expedientes sin que nadie los una. Para averiguarlo hay que mandar un alta, y cada alta queda en la bitácora con la cuenta y el dispositivo: sondear deja rastro y deja fichas que coordinación ve. Quien captura no puede abrir la ficha que ya existía, así que se registra otra vez y coordinación las une después.
- En `GET /api/decisiones` (las fichas que coordinación unió o separó) solo llegan las decisiones cuyas dos fichas son de comunidades de la cuenta. El cursor avanza igual.
- Volver a una versión anterior de la API no rompe nada, pero esa versión ignora la asignación: todas las cuentas vuelven a ver todo.

Dos compromisos aceptados a propósito:

- **`/api/sync` sí distingue una paciente de otra comunidad de una que no existe.** Para la que no existe contesta `paciente-pendiente`, reintentable; para la de otra comunidad, `otra-comunidad`, no reintentable (el formato de antes: 403 con cuántos registros eran ajenos). Si contestara igual, el teléfono reenviaría ese registro en cada sincronización, sin fin. Lo que se filtra es un solo hecho: ese id existe en una comunidad que la cuenta no tiene. La respuesta no dice cuál comunidad ni trae ningún dato de la paciente, los ids son UUID al azar que no se adivinan, y cada envío queda en la bitácora con la cuenta y el dispositivo.
- **Un id de otra comunidad tarda un poco más en contestar que uno que no existe**, porque la ruta se corre otra vez con un id inventado para que la respuesta sea idéntica. Alguien que mida tiempos con muchas repeticiones podría notar la diferencia; no se iguala porque para probar tendría que adivinar un UUID, y el límite de peticiones y la bitácora lo dejan a la vista.

Qué regla sigue cada ruta está en `api/src/alcance.ts`. Una ruta nueva sin regla responde 403 y hace fallar `api/test/alcance.casos.ts`.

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

## Si Valkey no arranca

Mira por qué con `docker compose -f compose.prod.yml logs --tail 20 valkey`. Mientras tanto los teléfonos siguen capturando y guardan lo suyo.

- **`Can't recover from AOF write error`: se llenó el disco.** Valkey se detiene en vez de confirmar algo que no guardó, y vuelve a caer con cada escritura hasta que haya lugar. Libera espacio y arranca solo. Probado el 23-dic-2026: 143 escrituras confirmadas, disco lleno dos veces, 0 perdidas.
- **`Bad file format reading the append only file`: el archivo está dañado.** Restaura el último respaldo con `--reemplazar`, que aparta la base dañada sin borrarla y les avisa a los teléfonos para que reenvíen lo de los últimos días. No uses `valkey-check-aof --fix` sobre la única copia: borra todo lo que sigue al daño y los teléfonos no se enteran.

La alarma `DiscoLleno` avisa por correo al pasar del 75 %. Las copias `anterior-*` que deja `restaurar.sh` ocupan disco hasta que se borran.

## Actualizar

```bash
scripts/actualizar.sh            # a origin/main; o scripts/actualizar.sh <rama de origin, etiqueta o commit>
```

Hace, en orden: respalda con `scripts/respaldar.sh` si `.env` trae `RESPALDO_LLAVE_PUBLICA`, anota el commit que corre, baja la referencia, pone `VERSION` en `.env` con el commit corto, construye, levanta con `docker compose -f compose.prod.yml up -d --build --wait` y revisa que `/api/salud` conteste con la versión nueva y con Valkey en `PONG`. Si `.env` o el entorno traen `HUMO_USUARIO` y `HUMO_CONTRASENA`, corre además `scripts/humo.sh` contra la API local; ese humo deja una paciente ficticia en la base, así que decide si lo quieres en una instalación con datos reales, y necesita `node` en el servidor.

Si el respaldo falla, no cambia nada. Si falla la construcción, regresa el código y lo que corría nunca se detuvo. Si falla el arranque, la revisión de salud o el humo, regresa sola al commit anterior y lo vuelve a levantar, sin construir: la imagen anterior sigue en la máquina. En los tres casos termina con error y dice qué falló y qué versión quedó. Hace lo mismo si se corta la sesión o alguien lo interrumpe. Regresar no toca la base: si la versión nueva alcanzó a arrancar, lo que haya escrito (una migración, la paciente del humo) se queda, y el script lo avisa.

| Termina con | |
|---|---|
| 0 | Corre la versión nueva. |
| 1 | No cambió nada, o regresó a la anterior y está corriendo. |
| 2 | Tampoco levantó la anterior: no hay servicio y hay que entrar a ver. |

Usa el perfil `tls` si el proxy ya corre. Solo recrea Valkey y el proxy cuando cambió algo en `despliegue/`, que es cuando hace falta para que tomen sus archivos nuevos; son unos segundos sin servicio. Se niega a correr si alguien editó archivos del repo en el servidor, y también si `/api/salud` no reporta el commit en el que está la carpeta: eso pasa cuando una actualización se cortó sin poder regresar, y «la anterior» sería un commit que nunca corrió. Deja la carpeta en el commit que corre o usa `--forzar`. `VERSION` se cambia en una copia de `.env` que luego toma su lugar, así que un disco lleno no lo deja a medias. `--sin-respaldo` es para una base vacía, que `respaldar.sh` no respalda.

Para regresar a mano a una versión que ya había pasado, `scripts/actualizar.sh <commit anterior>`. Restaura el respaldo solo si la versión nueva dañó los datos, porque se pierde lo capturado desde entonces.

Hay una excepción: la versión de antes de `idExterno` (el commit `e12eea5` y los anteriores). Al arrancar, esta versión pasa el campo `idEira` de cada ficha a `idExterno` y borra el nombre viejo. La API anterior arranca sobre esa base, pero busca `idEira` y ya no lo encuentra: el identificador de la organización deja de verse y de poder corregirse. Para regresar a esa versión hay que restaurar el respaldo que se hizo antes de actualizar. `scripts/verificar-migracion.sh` lo comprueba de ida y de vuelta con datos ficticios, sin Docker.

Otra: si encendiste `FIRMAS_COMPRIMIDAS`, antes de regresar a una versión que no las lee hay que descomprimirlas. Los pasos están en «Firmas comprimidas», dentro de «Capacidad».

## Comprobar

`scripts/probar-produccion.sh` levanta una copia aparte con secretos desechables y revisa puertos, permisos de Valkey, sesión obligatoria, cifrado, que lo confirmado sobreviva a matar Valkey y que la API se niegue a arrancar mal configurada.

`scripts/probar-respaldo.sh` siembra datos ficticios, respalda mientras la API escribe, destruye el volumen, restaura y compara una huella de todo el contenido. Comprueba que una sesión cerrada, una baja y una contraseña vieja no revivan. Luego intenta restaurar respaldos dañados, incompletos y con otra llave, y comprueba que no tocan nada.

`scripts/probar-actualizar.sh` prueba `actualizar.sh` sin Docker, con un repo de juguete: la ida, y el regreso cuando la versión nueva no construye, no arranca o no pasa el humo.

`scripts/probar-demo-reset.sh` comprueba el reinicio del servidor de demostración. Sin `DEMO=1` en el archivo `.env` (con `DEMO=0`, con `#DEMO=1` o sin archivo, y siempre con `DEMO=1` heredado en el entorno), con una cuenta que no es de la demostración, o con las mismas cuentas pero sin la marca o con otras contraseñas, no detiene la API ni borra una sola llave. Si el respaldo falla no borra, y si falla después de vaciar avisa y sale con 2. Con todo en orden quedan exactamente las pacientes del seed y la del humo, y las cuentas entran con las contraseñas de siempre. La primera parte no usa Docker (`SIN_DOCKER=1` corre solo esa).

El CI corre los cuatro en cada PR.

## Vigilancia

`scripts/vigilar.sh` revisa el servidor y solo habla si algo anda mal: una línea por problema y termina en error. Si todo está bien no imprime nada y termina en 0. Lo que no pudo revisar lo cuenta como problema. Cada llamada a Docker, a la API o al disco se corta a los 20 segundos (`VIGILAR_LIMITE_SEGUNDOS`, de 1 a 60 para que una corrida nunca alcance a la siguiente), y eso también es un problema. Necesita el comando `timeout`, de coreutils; sin él no revisa nada y lo dice.

| Revisa | Avisa cuando |
|---|---|
| `/api/salud` | no responde `ok` con Valkey contestando |
| Memoria de Valkey | pasa de 75 % de `maxmemory`, o Valkey quedó sin tope. Al llegar al tope, Valkey rechaza las escrituras. El porcentaje se cambia con `VIGILAR_MEMORIA_PCT` |
| Disco de `DIR_DATOS` (por omisión, `/var/lib/docker`) | queda menos de 15 % libre |
| `SLOWLOG` de Valkey | hubo comandos de más de 50 ms desde la revisión anterior. Dice cuántos y el nombre del más lento, nunca sus argumentos |
| Último respaldo en `RESPALDO_DIR` (por omisión, `respaldos/`) | tiene más de 26 horas o no hay ninguno. Uno vacío no cuenta. Solo si `RESPALDO_LLAVE_PUBLICA` está en `.env` |

Prográmalo cada 15 minutos. Cron manda por correo lo que el script imprime, si la máquina tiene correo:

```
*/15 * * * * /ruta/a/expediente-rosa/scripts/vigilar.sh
```

Para recibirlo en otro lado, pon en `.env` un comando en `VIGILAR_AVISO_CMD`. Recibe el texto del aviso como último argumento:

```
VIGILAR_AVISO_CMD=/usr/local/bin/avisar-al-equipo
```

Un problema se avisa cuando aparece. Mientras siga, el script termina en error pero no lo vuelve a decir hasta pasadas 24 horas (`VIGILAR_REPETIR_HORAS`), salvo que empeore: un disco que baja de 5 % libre o una memoria que pasa de 90 % se avisan de inmediato. Cuando se arregla lo dice una vez con `resuelto:`. Los comandos lentos se avisan una sola vez. Si `VIGILAR_AVISO_CMD` falla, lo intenta de nuevo en la corrida siguiente. Lo ya avisado queda en `.vigilar/`, junto al repo; ahí mismo pone un candado para que dos corridas no se encimen.

Si no puede ni empezar (Docker no contesta, no pudo leer la configuración, otra corrida sigue en marcha o no puede escribir en `.vigilar/`) lo dice por la salida de error en cada corrida y también lo manda por `VIGILAR_AVISO_CMD`: una vez, y de nuevo pasadas las mismas 24 horas. Con el disco lleno no tiene dónde anotar que ya avisó; entonces avisa una vez por hora, en la corrida del primer cuarto, hasta que pueda escribir. Como en ese momento Docker puede ser justo lo que falla, el comando de aviso lo toma del entorno o de `.env` sin pasar por Docker.

En un servidor instalado antes de que existiera este script, la cuenta `api` de Valkey todavía no puede leer `SLOWLOG` y el script lo dice. Toma el permiso al reiniciar Valkey, que deja la API sin responder unos segundos: `docker compose -f compose.prod.yml restart valkey`.

`scripts/probar-vigilar.sh` lo comprueba en una copia aparte, y el CI lo corre en cada PR.

## Bitácora

La bitácora es evidencia: cada renglón dice quién hizo qué y cuándo, y no se edita. Vive en Valkey, en el stream `eventos`.

**Índice por paciente.** Cada renglón que nombra a una paciente queda anotado también en `bitacora:paciente:<id>`, en la misma operación que lo escribe. Con eso «Bitácora de una paciente» lee solo sus renglones en vez de recorrer todo. Medido el 29-dic-2026 en una laptop, con `pnpm carga:generar --pacientes 6000` (35,225 renglones ficticios) y 40 pacientes, la API en el mismo proceso:

| | p50 | p95 |
|---|---|---|
| Recorriendo toda la bitácora | 175 ms | 283 ms |
| Con el índice | 3.9 ms | 8.4 ms |

Las dos formas devolvieron los mismos renglones. Es una décima parte de la escala de [Capacidad](#capacidad), donde esa ruta tardó 3.4 segundos; falta repetir `pnpm carga:completa` para tener la cifra a 60,000.

Lo que ya estaba escrito se indexa solo al arrancar la API: avanza desde donde se quedó (`migracion:bitacora-paciente-v1`), y repetirlo no duplica nada. Esa llave es un cursor, no un dato: cada arranque la adelanta al último renglón, así que cambia al restaurar un respaldo y arrancar aunque el contenido sea el mismo. Por eso `scripts/probar-respaldo.sh` la deja fuera de su comparación, por su nombre exacto; el índice y la bitácora sí se comparan. Mientras no termina, la ruta contesta recorriendo todo, como antes. Para regresar a una versión anterior no hay que hacer nada: lee la misma bitácora e ignora el índice, y lo que escriba sin índice se recoge al volver a subir.

**Archivado.** Por omisión la bitácora se queda completa en Valkey y crece sin límite. Para sacar lo viejo:

| En `.env` | |
|---|---|
| `BITACORA_ARCHIVAR_DIAS` | Cuántos días se quedan en Valkey. Vacía, no se archiva ni se borra nada. |
| `RESPALDO_LLAVE_PUBLICA` | La misma de los respaldos. Obligatoria para archivar. |
| `BITACORA_ARCHIVO_DIR` | Carpeta local. Por omisión, `archivo-bitacora/`. |
| `BITACORA_ARCHIVO_S3` | Opcional, `s3://bucket/carpeta`. Si está, nada se borra de Valkey antes de subir: si la subida falla o falta `aws`, el comando termina en error sin borrar. Vale igual con Docker y sin Docker. |

```
scripts/archivar-bitacora.sh              # con Docker
despliegue/nativo/rosa.sh archivar        # sin Docker
```

El orden es siempre el mismo, y cada paso se puede cortar sin perder nada:

1. Escribe los renglones anteriores a esa fecha en `bitacora-<fecha>-<azar>.jsonl.age`, cifrado con age, uno por línea con su id y sus campos. Cada corrida usa un nombre propio y nunca escribe sobre un archivo que ya existe.
2. Comprueba que lo que quedó en disco es, byte por byte, lo que entregó age en esa corrida (peso exacto y huella), y escribe su manifiesto (`.json`) y su `.sha256`. Sin manifiesto, el archivo no cuenta y nada se borra.
3. Lo sube, si hay `BITACORA_ARCHIVO_S3`.
4. Vuelve a comprobar el archivo contra su huella y borra de Valkey por bloques. Antes de cada bloque compara lo que hay en Valkey con lo que se archivó; si no coincide, se detiene.

Si se corta a la mitad, la siguiente corrida termina de borrar lo que ya estaba archivado antes de empezar otro archivo. Los archivos no se borran nunca solos y no hay límite de cuántos se conservan: son la única copia de esos renglones. **Guarda una copia fuera del servidor** (para eso es `BITACORA_ARCHIVO_S3`, en un bucket sin ciclo de vida que los borre) y programa el comando después del respaldo de la noche.

**Una corrida a la vez.** El script entero toma un candado en la carpeta de los archivos (`.candado-corrida`, hecho con `mkdir`); otra corrida que llegue mientras tanto termina con error sin hacer nada, y si la dueña del candado murió, la siguiente lo toma. Además, mientras se archiva o se borra hay un candado en Valkey (`candado:bitacora-archivado`) que vence solo en un minuto si la corrida muere. Aun sin candados, dos corridas no se pisan: cada una tiene su archivo, un bloque solo se borra si en ese instante es idéntico a lo archivado, y **el borrado recibe por nombre los archivos que esa misma corrida subió y confirmó**: lo que otra corrida haya archivado entre tanto no está en esa lista y no se toca. Un archivo a medias (`.parcial`) que dejó una corrida muerta se limpia en la corrida siguiente.

**Con qué reloj se corta.** Con el de Valkey (su comando `TIME`), que es el que puso los ids de la bitácora; el reloj del proceso que archiva no decide nada. Hay tres frenos, y ninguno archiva ni borra cuando se niega:

1. Si el reloj del proceso y el de Valkey difieren más de un día, se niega: uno de los dos está mal.
2. Si desde la corrida anterior el reloj de Valkey avanzó más de 8 días (o más de `BITACORA_ARCHIVAR_DIAS`, si son menos), se niega: o el reloj saltó, o el archivado estuvo detenido. Por eso conviene programarlo diario. La hora de la última corrida aceptada queda en Valkey, en `bitacora:archivado`.
3. Si nadie ha escrito en más de `BITACORA_ARCHIVAR_DIAS` días, el corte de reloj se llevaría la bitácora entera. No se la lleva: los días se cuentan desde el último renglón escrito, así que siempre se conservan los últimos días de actividad. No es un error: el comando lo avisa y termina bien, aunque no haya nada que archivar.

Para los dos primeros, revisa la fecha con `date` y, si es correcta, repite con `--reloj-revisado`. Para archivar todo aunque nadie haya escrito, `--bitacora-entera`:

```
scripts/archivar-bitacora.sh --reloj-revisado
despliegue/nativo/rosa.sh archivar --bitacora-entera
```

Lo que los frenos no cubren: en la **primera** corrida no hay corrida anterior con qué comparar, y un salto de reloj menor a 8 días archiva antes de tiempo lo que tenga hasta esos días de menos. En los dos casos nada se pierde: queda en el archivo cifrado.

**La API avisa que hay historia archivada.** Cuando ya se borraron renglones de Valkey, `GET /api/bitacora` contesta la misma lista de siempre y agrega dos encabezados: `X-Bitacora-Archivada-Hasta` (lo anterior a esa fecha puede estar solo en los archivos) y `X-Bitacora-Archivados` (cuántos renglones). Va en encabezados porque la respuesta es una lista y así la leen el panel y las apps.

**Si un pendiente se atora.** Si alguien tocó la bitácora entre archivar y borrar, un bloque ya no coincide con el archivo: el comando se detiene sin borrar ese bloque, el archivo queda pendiente y las corridas siguientes se niegan a empezar otro. La salida no borra nada:

```
scripts/archivar-bitacora.sh pendientes                # cuál es
scripts/archivar-bitacora.sh apartar bitacora-<fecha>-<azar>.jsonl.age
despliegue/nativo/rosa.sh archivar apartar bitacora-<fecha>-<azar>.jsonl.age   # sin Docker
```

`apartar` renombra el manifiesto a `.json.apartado`: ese archivo deja de contar como pendiente. No toca Valkey ni el archivo cifrado. Lo que seguía en Valkey se archiva completo otra vez en la corrida siguiente. **No borres el archivo apartado**: es la única copia de los bloques que sí alcanzaron a borrarse, y `verificar` lo sigue revisando. Antes de apartar, averigua por qué cambió la bitácora: nada del sistema edita renglones ya escritos.

**El servidor no descifra.** No tiene la llave privada, igual que con los respaldos, así que no puede saber si un archivo se abre. Antes de borrar comprueba tres cosas: el peso exacto del archivo, que empieza con la cabecera de age, y que su huella SHA-256 es la de los bytes que age entregó. Eso descarta un archivo cortado, cambiado o mezclado, pero no prueba que el contenido se descifre ni que la llave pública sea la tuya. La comprobación de verdad se hace con la llave privada, fuera del servidor, sobre una copia de la carpeta (los archivos con su `.json`):

```
BITACORA_ARCHIVO_DIR=carpeta-con-los-archivos pnpm bitacora verificar --llave llave-privada.txt
age -d -i llave-privada.txt bitacora-<fecha>-<azar>.jsonl.age | sha256sum   # igual a sha256Claro en su .json
age -d -i llave-privada.txt bitacora-<fecha>-<azar>.jsonl.age | grep <id de la paciente>
```

`verificar` abre cada archivo y compara su contenido con el manifiesto; termina en error si alguno no abre o no coincide. Hazlo con el primer archivo antes de confiar en el archivado, y después cada cierto tiempo: si la llave pública de `.env` no es la pareja de tu llave privada, solo aquí se nota.

Lo archivado ya no aparece en el panel ni en `/api/bitacora`. Volver a meterlo a Valkey no está hecho.

## Capacidad

Medido el 23-dic-2026 en una máquina de GitHub con 4 núcleos y nada más corriendo, con `pnpm carga:completa` y datos ficticios: 60,000 pacientes, 80,000 estudios, 1,000 pares en la cola, 500 conflictos y 352,000 renglones de bitácora. Valkey y la API corrieron como en producción, cada uno en su contenedor con límite y con el AOF en `always`. Es una sola corrida y no es la máquina de AWS: son cifras para comparar, no una promesa.

**Memoria de Valkey.** Usó 612 MB, unos 10.7 KB por paciente. La mitad son las firmas. **No cabe en los 512 MB de `valkey.conf`.** Al pasar del 75% de `maxmemory` ya hay que hacer algo, así que lo que cuenta es la columna de en medio:

| `maxmemory` | Pacientes al 75% | Con la memoria agotada |
|---|---|---|
| 512 MB, hoy | unas 37,500 | unas 50,000 |
| 1 GB | unas 75,000 | unas 100,000 |

La cuenta es lineal, y la base no lo es: las firmas, los reintentos, los conflictos y la bitácora crecen aunque no entren pacientes nuevas. `pnpm carga:memoria` hace la cuenta con la base que tengas. La bitácora es lo único de esa lista que se puede sacar de Valkey sin perderlo: ver [Bitácora](#bitácora).

Propuesta, que es el tamaño `mediana` de «Tamaños». Por omisión sigue `chica`, porque cambia la máquina y el costo:

| | Hoy | Para 60,000 pacientes | Qué la respalda |
|---|---|---|---|
| `maxmemory` | 512 MB | 1 GB | Con 613 MB queda al 60% |
| `mem_limit` de Valkey | 1 GB | 2 GB | Al reescribir el AOF con 20 teléfonos encima llegó a 902 MB, 1,053 con la caché de disco |
| `mem_limit` de la API | 512 MB | 512 MB, igual | Lo más que usó fueron 326 MB con 20 teléfonos, y 384 en el peor caso del asistente |
| Máquina | t4g.small, 2 GB | 4 GB | Los picos de los dos suman más de 1.4 GB, sin contar el sistema ni los respaldos |

### Tamaños

El tamaño son tres ajustes de `.env` que van juntos. Sin ellos queda `chica`, lo de siempre.

| | `chica` | `mediana` | `grande` |
|---|---|---|---|
| Máquina | 2 GB, t4g.small | 4 GB, t4g.medium | 8 GB, t4g.large |
| `VALKEY_MAXMEMORY` | `512mb` | `1gb` | `2gb` |
| `VALKEY_MEM_LIMIT`, el tope del contenedor de Valkey | `1g` | `2g` | `4g` |
| `API_MEM_LIMIT`, el tope del contenedor de la API | `512m` | `512m` | `1g` |
| Pacientes al 75% de `maxmemory` | unas 37,500 | unas 75,000 | unas 150,000 |
| De dónde sale | lo medido | la propuesta de arriba | la misma cuenta al doble, **sin medir** |

Las pacientes son la cuenta lineal de arriba, con sus mismas reservas. `grande` no se ha corrido: antes de confiar en ella, `pnpm carga:completa --pacientes 120000 --maxmemory 2048 --memoria-valkey 4096`.

`VALKEY_MAXMEMORY` se escribe como `512mb` o `1gb`, y los topes como `512m` o `1g`: son las unidades que Valkey y Docker entienden igual. Valkey no arranca si `VALKEY_MAXMEMORY` pasa de la mitad de `VALKEY_MEM_LIMIT`, y el log dice por qué: al reescribir el AOF llegó a usar 1.7 veces lo que tenía guardado. `scripts/probar-tamanos.sh` arranca Valkey sin ajustes y con los tres tamaños, y falla si no fueron los cuatro.

**Cambiar de tamaño en un servidor propio.** Agranda primero la máquina. Luego pon los tres renglones en `.env` y `docker compose -f compose.prod.yml up -d --wait`: Valkey y la API se reinician, unos segundos sin servicio. La base no se toca. Para achicar, primero `VALKEY_MAXMEMORY=512mb pnpm carga:memoria`, con el valor nuevo: si lo guardado no cabe en el `maxmemory` nuevo, Valkey arranca pero rechaza todo lo que escriba.

**En AWS.** Al crear el stack, `Tamano` pone la máquina y escribe los tres renglones en `.env`. En un stack que ya existe solo cambia la máquina, y para eso la apaga y la prende, unos minutos: el `.env` se escribe una sola vez, así que los tres renglones se ponen a mano como arriba, después de agrandar o antes de achicar. El disco ya está cifrado y no cambia con el tamaño. Si tu stack usaba `TipoInstancia=t4g.medium`, ese parámetro ya no existe: pasa `Tamano=mediana` al actualizar, o la máquina regresa a t4g.small.

### Firmas comprimidas

Comprimir la firma antes de cifrarla la baja de unos 4,110 a 1,430 caracteres, un 65% menos: `pnpm carga:firmas` lo mide con 2,000 firmas ficticias, sin Valkey. Como las firmas son la mitad de la memoria, es cerca de un tercio de lo que ocupa cada paciente. Esa cuenta sale de la muestra: no se ha repetido `carga:completa` con las firmas comprimidas.

Una API anterior a este cambio no sabe leer una firma comprimida. Le fallan `GET /pacientes/:id/consentimientos`, `/sync` cuando un teléfono reenvía un consentimiento que ya está guardado comprimido (para saber si es el mismo tiene que abrirlo) y abrir o decidir el conflicto de ese consentimiento. Por eso viene apagado y se enciende en dos pasos. **Antes de regresar a una versión anterior a esta hay que correr `descomprimir`**, abajo.

1. **Despliega esta versión con el ajuste apagado**, como en «Actualizar». Lee los dos formatos y sigue escribiendo el de siempre, así que regresar a la versión anterior no pide nada. No lo enciendas en la misma actualización: si algo falla, `actualizar.sh` regresa sola a la versión anterior, que no las lee.
2. **Enciende la escritura** cuando ya no pienses regresar a una versión que no las lea: pon `FIRMAS_COMPRIMIDAS=1` en `.env` y recrea la API. Desde ahí las firmas nuevas se guardan comprimidas; las que ya estaban se quedan igual y se siguen leyendo.

   ```bash
   docker compose -f compose.prod.yml up -d --force-recreate --wait api
   firmas() { docker compose -f compose.prod.yml exec api node dist/firmas.js "$@"; }
   firmas estado      # cuántas hay de cada formato y cuánto ocupan; solo lee
   firmas comprimir   # opcional: comprime también las que ya estaban
   ```

**Para regresar** a una versión que no las lee, primero deja todas sin comprimir, con esta versión todavía corriendo:

```bash
firmas() { docker compose -f compose.prod.yml exec api node dist/firmas.js "$@"; }
scripts/respaldar.sh
sed -i 's/^FIRMAS_COMPRIMIDAS=.*/FIRMAS_COMPRIMIDAS=/' .env
docker compose -f compose.prod.yml up -d --force-recreate --wait api   # deja de escribir comprimidas
firmas descomprimir
firmas estado      # tiene que decir 0 comprimidas y ninguna sin leer
```

Y luego el regreso de «Actualizar». `comprimir` y `descomprimir` se corren con la API atendiendo, se pueden cortar y repetir, y cambian cada firma solo si sigue como la leyeron. El contenido de la firma no se interpreta: queda byte por byte como estaba. Las que no se pueden leer (otra `CLAVE_DATOS`, dañadas) no se tocan ni detienen a las demás: el comando sigue, al final dice cuáles son por su llave y termina con error. Mientras `firmas estado` no diga 0 comprimidas y nada sin leer, no regreses. Descomprimir vuelve a ocupar la memoria de antes: revisa `pnpm carga:memoria` antes de hacerlo en una base que ya no cabría. Sin Docker es `node dist/firmas.js` en `api/`, con `VALKEY_URL` y `CLAVE_DATOS` de esa instalación.

Los conflictos que traen una firma se guardan sin comprimir, y sin `CLAVE_DATOS` (la demo local) tampoco se comprime.

**Tiempos**, en milisegundos, con la API en 512 MB. Donde hay menos de 20 muestras, el p95 es simplemente la más lenta:

| Ruta | Sola, p50 | Sola, p95 | Con 20 teléfonos, p50 | Con 20 teléfonos, p95 |
|---|---|---|---|---|
| Abrir una ficha | 2 | 4 | 592 | 706 |
| Buscar | 81 | 172 | 1,264 | 1,801 |
| Buscar «Hernández» | 215 | 417 | 2,522 | 3,207 |
| Bajar una comunidad de 200 | 28 | 314 | 765 | 1,431 |
| Bajar una comunidad de 4,000 | 429 | 536 | 5,012 | 7,142 |
| Seguimiento, médico | 176 | 196 | 3,034 | 3,119 |
| Seguimiento, enfermería | 1,205 | 1,359 | 21,005 | 24,027 |
| Estudios incompletos | 1,136 | 1,172 | 24,284 | 31,674 |
| Unir dos fichas | 82 | 182 | 1,532 | 2,421 |
| Resumen | 3,228 | 3,271 | 24,063 | 24,519 |
| Bitácora de una paciente | 3,370 | 3,416 | 34,027 | 37,848 |
| Asistente | 6,256 | 6,372 | 35,607 | 36,982 |

La meta era un p95 de 300 ms. Sola la cumplen casi todas las rutas de una ficha. Las que recorren a todas las pacientes, no: seguimiento de enfermería sin elegir comunidad, incompletos, resumen, bitácora de una paciente y asistente.

**El resumen ya no recorre a todas.** La fila «Resumen» de la tabla es de antes de este cambio y falta repetirla con la medición completa. Ahora la API lleva las sumas por estado y comunidad: cada escritura anota, en el mismo script de Valkey que guarda el dato, a qué paciente tocó, y al pedir el resumen solo se vuelve a sumar a las anotadas. Medido en escala chica, con la API y un Valkey sin disco en la misma máquina, una petición a la vez, en milisegundos:

| Pacientes | Antes, p50 | Antes, p95 | Ahora, p50 | Ahora, p95 | Ahora, una comunidad, p95 | Rehacer las sumas | Memoria de las sumas |
|---|---|---|---|---|---|---|---|
| 6,000 | 101 | 173 | 2.9 | 3.3 | 4.3 | 179 | 0.9 MB |
| 20,000 | 330 | 392 | 3.4 | 4.6 | 7.9 | 485 | 2.6 MB |

El tiempo de ahora depende de cuántas comunidades hay, unas 2,000 en esas bases, y de cuántas pacientes cambiaron desde el resumen anterior. Lo que no está medido: 60,000 pacientes, la API con memoria limitada, los 20 teléfonos subiendo a la vez y cuánto le agrega la anotación a cada escritura.

El cálculo de antes sigue ahí para comprobar: `GET /api/resumen?completo=1` recorre a todas y tiene que dar las mismas cifras. Las sumas se rehacen completas en cada arranque de la API (la columna «Rehacer las sumas»), así que después de restaurar un respaldo, de cargar datos directo en Valkey o de haber corrido una versión anterior basta con reiniciarla. Las llaves son `resumen:lugares`, `resumen:aporte`, `resumen:sucias` y `resumen:reloj`; se pueden borrar con la API apagada y vuelven solas. Si al arrancar no se pueden rehacer, la API arranca igual, lo dice en el registro (`[resumen]`) y el resumen recorre a todas hasta el siguiente arranque. Un renglón de estudio que no se puede leer no cuenta en el resumen, ni en el rápido ni en el completo. Una versión anterior de la API las ignora.

«Con 20 teléfonos» es el peor caso: suben sin parar durante toda la medición. La API aplicó unos 47 eventos por segundo, así que un día de 20 teléfonos con 100 eventos cada uno entra en menos de un minuto. El límite es el procesador de la API, que atiende todo en un solo proceso; lo que más detuvo a Valkey fueron 43 ms. Darle 1 GB en vez de 512 MB no cambió eso.

**Con esa base y los 20 subiendo a la vez, un lote de 200 tardó 83 segundos.** Las apps mandan 100 y esperan 30 segundos, 45 en la web: por la cuenta, varios envíos se cortarían de su lado. El servidor termina el lote de todos modos y al reintentar salen como repetidos, así que nada se pierde ni se duplica, pero tarda más y gasta de más. No está probado con las apps.

Con 2,000 pacientes y los mismos 20 teléfonos, el seguimiento y los incompletos quedaron por debajo de 0.8 segundos.

**Seguimiento de enfermería e incompletos ya no recorren a todas.** La tabla de arriba es de antes de este cambio. La API anota en dos índices (`indice:por-avisar` e `indice:incompletos`) las fichas que tienen algo por avisar o algo incompleto, en el mismo script de Valkey que guarda, cambia o une el estudio, y las dos listas buscan solo ahí. A cada ficha del índice se le aplica la regla de siempre, así que una ficha de más no cambia la lista.

Medido en escala chica, sin Docker, con la API y un Valkey sin disco en la misma laptop y la laptop ocupada en otras cosas: 6,000 pacientes ficticias, 7,246 estudios, 405 por avisar y 282 incompletos, 20 lecturas por ruta.

| Ruta | p50 antes | p95 antes | p50 después | p95 después |
|---|---|---|---|---|
| Seguimiento, enfermería | 72 | 118 | 19 | 63 |
| Estudios incompletos | 125 | 233 | 28 | 110 |

Lo que queda depende de cuántas fichas tienen algo pendiente y ya no de cuántas pacientes hay. **Falta repetir la medición completa con 60,000 pacientes** para confirmar el p95 de 300 ms: aquí no se pudo porque pide Docker.

- **Bases que ya existen.** No hay nada que correr a mano. Cada vez que arranca, la API reconstruye los dos índices completos: agrega las fichas que faltan y saca las que sobran. Con 6,000 pacientes tardó 45 ms. Mientras termina, las dos listas se calculan como antes, recorriendo a todas.
- **Regresar a la versión anterior.** Se puede: no conoce esas dos llaves y las ignora. Al volver a la nueva, el arranque las reconstruye con lo que la anterior haya guardado. Si quieres borrarlas, `DEL indice:por-avisar indice:incompletos`, pero solo con la versión anterior corriendo: con la nueva atendiendo, borrarlas deja vacías las dos listas hasta que la API reinicie y las reconstruya.
- **No corras la versión anterior y la nueva a la vez contra la misma base.** La anterior guarda estudios sin anotarlos y a la nueva le faltarían en esas listas hasta su siguiente arranque.

El primer arranque con la base llena tardó 55 segundos en poner los datos al día; los siguientes, medio segundo.

**Lo que se pierde.** Se comparó el contenido completo de cada ficha antes y después: resultado, clasificación, nota, visitas, firmas, seguimiento, índices, decisión y bitácora.

- **Caídas.** Con la base llena, 82,712 pacientes, diez muertes de la API y diez de Valkey en `always`: nada perdido. Con 2,000 pacientes, cuatro semillas por caso y en cada una seis muertes de la API, seis de Valkey y respuestas cortadas a la mitad:

  | Modo de Valkey | Disco normal | Disco frenado a 2 MB/s y 100 escrituras por segundo |
  |---|---|---|
  | `always`, el de producción | nada perdido, 35,500 eventos | nada perdido, 2,900 eventos |
  | `everysec` | nada perdido, 46,500 eventos | **perdió eventos ya confirmados** en una; las otras tres no terminaron |

  Con `everysec` Valkey contesta antes de escribir si el disco va lento. En una de esas corridas faltaron 229 registros que el teléfono ya daba por guardados, con su bitácora. En las otras tres quedaron de 4 a 7 eventos que nunca entraron; lo más probable es que se perdiera el alta de la que dependían, sin comprobarlo. `always` escribe antes de contestar, a cambio de ir más despacio con un disco lento. **No lo cambies**, y si algún día Valkey corre en un servicio administrado, comprueba que ofrezca lo mismo.

  La misma prueba detectó cinco versiones de la API descompuestas a propósito, así que un resultado limpio sí dice algo.
- **Memoria agotada a mitad de un lote.** Lo que ya entró se queda. Con `protocolo: 1` la API contesta 200 y dice evento por evento cuáles se aplicaron y cuáles se rechazaron, y el teléfono conserva esos. Sin `protocolo` contesta 500 aunque una parte ya se haya guardado; al reenviar el lote cuenta como repetida. En los dos casos no quedó ningún evento a medias, se pudo seguir leyendo y al haber lugar todo entró una vez.
- **Respaldo restaurado.** Un teléfono simulado notó solo el cambio de época y volvió a mandar lo de los últimos siete días. **No vuelve** lo que se confirmó hace más de siete días, ni lo que coordinación decidió en el panel después del respaldo, como una unión: esas decisiones no están en ningún teléfono.

**Cuándo ya no basta:** la memoria pasa del 75% de `maxmemory`, un script pasa de 50 ms en `SLOWLOG`, o el resumen tarda más de lo que coordinación acepta esperar.

**Varios procesos de la API (`PROCESOS`, experimental).** El tope de arriba es un solo procesador. Con `PROCESOS=2` en `.env` la API levanta dos trabajadores que atienden en el mismo puerto contra el mismo Valkey, y un proceso principal que no atiende: confirma la llave, corre las migraciones de arranque una sola vez y repone al trabajador que se caiga. Sin el ajuste, o con `PROCESOS=1`, todo sigue en un solo proceso, igual que antes. No cambia nada de lo guardado: se regresa quitando el ajuste y reiniciando la API.

Por qué es seguro compartir la base: cada evento ya se aplicaba en una sola orden de Valkey (un script), que es lo que protege de dos peticiones simultáneas dentro de un mismo proceso, y eso vale igual entre procesos. Las sesiones, los límites de intentos y los avisos del tablero en vivo ya vivían en Valkey. `pnpm e2e` lo prueba con dos trabajadores; el CI no lo corre, solo `pnpm test`, así que hay que correrlo a mano antes de cambiar algo de esto: 24 teléfonos simulados suben a la vez sobre la misma ficha, cada lote dos veces, y cada evento queda una sola vez en la ficha, en la bitácora y en el tablero.

Por qué sigue siendo experimental:

- **No está medido.** Falta repetir `pnpm carga:completa` con dos procesos para saber cuánto sube de los 47 eventos por segundo. Valkey sigue siendo uno y con el AOF en `always` cada escritura espera al disco: el tope puede pasar a ser él.
- **La memoria.** Cada trabajador usó hasta 326 MB con 20 teléfonos y el principal, que no atiende, unos 90 MB en reposo en una laptop: dos trabajadores no caben en el `mem_limit` de 512 MB de la API. Hace falta 350 MB por trabajador más 100 MB, y eso cuenta contra la máquina, que ya va justa. Para que no se encienda por accidente, con `PROCESOS` mayor que 1 la API lee el límite de su contenedor y no arranca si no alcanza: junto con `PROCESOS=2` hay que poner `API_MEM_LIMIT=800m` en `.env`. Sin esas dos variables el contenedor queda igual que antes, con 512 MB. Fuera de Docker, o con `API_MEM_LIMIT=0`, que quita el límite, no hay nada que leer: la API arranca y deja un aviso `[config] PROCESOS=2 sin límite de memoria` en el registro, porque ya nadie comprobó que quepan.
- **Si ningún trabajador logra atender**, por ejemplo con el puerto ocupado, el principal lo intenta cinco veces y sale con error; mientras quede uno atendiendo no se rinde y sigue reponiendo al otro, con pausas de hasta 30 segundos, para que Docker lo reinicie en vez de dejar un proceso vivo que no contesta.
- **Solo sirve con más de un núcleo libre.** En una máquina de 2 núcleos, Valkey y los respaldos también los usan.
- **No se puede con `ASISTENTE_MODELO=1`**: el modelo atiende una llamada a la vez y esa fila es de cada proceso. La API no arranca con las dos cosas.
- La verificación de contraseñas de aparatos nuevos se limita a dos a la vez por proceso, así que el total crece con `PROCESOS`, a 32 MB cada una.

**Qué no está medido:**

- Un corte de luz. Matar el proceso no es apagar la máquina.
- Las apps de iPhone y Android recuperándose de un respaldo: se probó con un teléfono simulado que cumple el contrato.
- La máquina de AWS.

Un solo comando, desde `api/`, repite toda la medición: genera la base, la mide sola y con 20 teléfonos con la API en 512 MB y en 1 GB, la tumba, deja un resumen y borra sus contenedores. Usa un Valkey propio y no descarga imágenes:

```bash
pnpm carga:completa
```

Antes de empezar revisa que haya disco, unos 4 GB libres para 60,000 pacientes, y espera a que la máquina se desocupe. Tardó 45 minutos. Con `--pacientes 2000 --memorias 512 --segundos 2 --caidas 4` es el ensayo chico, de unos 3 minutos. Sale con error si algo no cuadra, y `resumen.md` dice qué.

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
- Las comunidades de cada cuenta asignadas (ver «Comunidades de cada cuenta»): una cuenta que no es de coordinación y no tiene comunidades no ve a ninguna paciente; `usuario lista` las marca.
- Firma del consentimiento en el servidor. La bitácora de lecturas ya está: ver abajo.
- El stack creado en una cuenta de AWS dedicada, contrato de encargo y aviso de privacidad.
- Cuánto tiempo se guardan los respaldos, decidido con quien lleve la parte legal.
- Revisión de una persona sobre el login.

## Bitácora de lecturas

Además de la bitácora de cambios hay otra que anota quién leyó fichas. Va en su propio stream de Valkey, `lecturas`.

**Qué guarda.** Un renglón por petición que entregó datos de pacientes: la ruta, el nombre y el login de la cuenta, su rol, la hora y de quién eran las fichas. Si fue una, su id; si fueron hasta 50, la lista de ids; si fueron más, solo cuántas y, cuando se pidió por comunidad, de cuál. No guarda nombres, folios, resultados ni lo que se tecleó para buscar. Lleva los mismos identificadores que la bitácora de cambios, en claro como ahí: ninguno de los datos que van cifrados con `CLAVE_DATOS`.

**Qué rutas.** Abrir una ficha, bajar una comunidad, buscar, seguimiento e incompletos, la cola de patología, duplicados, conflictos, firmas, la bitácora de cambios, el asistente cuando su respuesta nombra pacientes, y la propia bitácora de lecturas. Las que solo dan cifras o escriben están en `SIN_LECTURA` (`api/src/index.ts`) con su porqué. Una ruta nueva que no lleve `lee()` ni esté en esa lista hace fallar las pruebas (`api/test/lecturas.ts`).

**Con el alcance por comunidad.** La revisión de alcance va antes: lo que rechaza (403, o el 404 de una paciente ajena) no deja renglón, porque no se leyó nada; esos rechazos tampoco se anotaban en la bitácora de cambios, y siguen sin anotarse. De una lista a la que se le quitaron las pacientes de otras comunidades, el renglón nombra solo a las que se entregaron.

**Qué no cuenta como lectura.** Lo que no entregó fichas: un 404, un 403, una lista vacía, y un 304, porque el teléfono ya tenía esas fichas y bajarlas quedó anotado la primera vez. Abrir o reconectar el tablero en vivo tampoco: trae conteos. El renglón del tablero se escribe con el primer aviso que le llega a esa conexión, que es el primero que trae el folio de una paciente, y es uno por conexión.

**Quién la ve.** Solo coordinación, igual que la de cambios, y consultarla también queda anotado:

```bash
GET /api/bitacora/lecturas?pacienteId=<id>&limite=50   # quién abrió la ficha de una paciente
GET /api/bitacora/lecturas?login=<cuenta>              # qué leyó una cuenta
GET /api/bitacora/lecturas?limite=500&antes=<id>       # la página anterior: <id> es el del último renglón recibido
```

Una descarga de más de 50 fichas no nombra a cada paciente: para saber quién se llevó la ficha de alguien hay que mirar también las descargas de su comunidad. El panel todavía no tiene pantalla para esto.

### Si no se puede anotar, no se entrega

El renglón se escribe antes de contestar. Si Valkey rechaza esa escritura, la ruta contesta 503 con `"motivo": "lectura-sin-anotar"` y no manda la ficha. Es a propósito: una lectura sin rastro es justo lo que esta bitácora existe para evitar.

La consecuencia hay que conocerla. Valkey corre con `maxmemory` y `noeviction`, así que **con la memoria llena nadie puede abrir una ficha, bajar una comunidad ni buscar**, además de no poder capturar. Lo que no lleva fichas (totales, resumen, jornadas, entrar) sigue contestando. No se pierde nada y no hay que reiniciar: en cuanto hay memoria, se entrega otra vez.

Cómo se ve:

- `curl -s https://expediente.ejemplo.org/api/salud` trae `"lecturas":{"ok":false,"desde":"…"}`. En `true` todo va bien. `ok` de arriba sigue en `true` porque la API está viva: quien vigile tiene que mirar también `lecturas.ok`.
- En la bitácora de la API, un renglón por lectura rechazada: `[lecturas] no se pudo anotar GET /pacientes/:id; no se entrega: OOM command not allowed…`, y `[lecturas] ya se pueden anotar otra vez` cuando vuelve.
- En el teléfono y en el panel, el mensaje «No se pudo anotar esta consulta en la bitácora de lecturas, así que no se entrega».

Qué hacer: subir `maxmemory` (`valkey-cli config set maxmemory 1gb` y luego en `despliegue/valkey.conf`) o bajar `LECTURAS_DIAS` y reiniciar la API. No hay alarma para esto: quien vigile el servidor tiene que mirar `used_memory` contra `maxmemory` (`valkey-cli info memory`) y actuar al pasar del 75%.

El simulacro `pnpm caidas --llena --contenedor NOMBRE` lo comprueba abriendo una ficha de verdad con la memoria llena: espera 503, `lecturas.ok` en `false`, los totales en 200 y, al haber lugar, la ficha en 200.

### Cuánto se guarda y cuánto ocupa

Al anotar cada lectura se recorta lo que ya venció, así que el stream no crece sin tope. `LECTURAS_DIAS` dice cuántos días se guardan; por omisión, 365. Va en `.env` y se aplica al reiniciar la API. El recorte es aproximado: Valkey suelta bloques enteros, así que suele quedar un poco más de lo pedido. Los días se cuentan hacia atrás desde el renglón recién escrito, con la hora que le puso Valkey: el reloj de la API no interviene, y aunque vaya adelantado no se pierde nada antes de tiempo. Lo que sí importa es el reloj de la máquina de Valkey: si brinca hacia adelante, lo que venza según esa hora se recorta y no vuelve, así que mantenlo sincronizado (NTP o chrony). Un número mayor que el tiempo transcurrido desde 1970 (unos 20,800 días) equivale a no recortar nunca.

**Una organización puede estar obligada a guardar más.** Las normas de expediente clínico y de protección de datos de cada país fijan plazos, a veces de varios años. Antes de guardar datos reales, pregunta cuál te aplica y pon ese número, o exporta antes de que se recorte:

```bash
# Con una sesión de coordinación, de la más nueva a la más vieja, 500 por página.
curl -s -H "Authorization: Bearer $TOKEN" "https://expediente.ejemplo.org/api/bitacora/lecturas?limite=500" > lecturas-1.json
# Repite con antes=<id del último renglón del archivo anterior> hasta que llegue una lista vacía.
```

El respaldo de `scripts/respaldar.sh` también la lleva completa, tal como estaba ese día. Si la exportas cada mes y guardas los archivos donde guardas los respaldos, no se pierde nada al recortar.

Medido el 29-dic-2026 en una laptop, con Valkey 8.1 y el AOF en `always` (`pnpm test reto1` imprime las cifras): un renglón de una ficha tarda de 3 a 4 ms en escribirse, casi todo el `fsync` (el recorte es un segundo comando que, si no borra nada, no toca el disco), y ocupa 134 bytes; uno con lista de 50 fichas ocupa 2,078. Abrir una ficha con su renglón quedó en 10 ms de p50 y 12 ms de p95. No es la máquina de AWS: con un disco más lento el renglón tarda lo que tarde su `fsync`.

Lo que ocupa un año, con 365 días guardados. El uso es un supuesto: cuenta tus renglones de un día con `valkey-cli xlen lecturas` y ajusta.

| Lecturas al día | Todas de una ficha | Una de cada cinco con lista de 50 |
|---|---|---|
| 500, una brigada chica | 24 MB | 95 MB |
| 2,000 | 98 MB | 382 MB |
| 5,000 | 245 MB | 954 MB |

Con `maxmemory` en 512 MB y las pacientes ocupando lo suyo (unos 10.7 KB cada una), 2,000 lecturas al día con listas ya no caben un año: sube `maxmemory` o guarda menos días y exporta. Las listas pesan porque llevan los ids; la descarga de una comunidad de más de 50 fichas pesa lo mismo que una ficha.

**Regresar.** Una versión anterior de la API ignora el stream `lecturas` y lee la base igual. No hay migración.

