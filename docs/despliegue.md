# Despliegue en un servidor

Una sola máquina con Docker: Valkey, la API con el panel y, si hace falta, un proxy con TLS. **Todavía no es apto para datos reales**; lo que falta está al final.

## Primera vez

```bash
git clone https://github.com/jorge-ivan-jimenez-reyes/expediente-rosa.git && cd expediente-rosa
umask 077
cat > .env <<FIN
VERSION=$(git rev-parse --short HEAD)
VALKEY_CONTRASENA=$(openssl rand -hex 24)
CLAVE_DATOS=$(openssl rand -base64 32)
DOMINIO=expediente.ejemplo.org
FIN
docker compose -f compose.prod.yml --profile tls up -d --build --wait
```

Guarda `CLAVE_DATOS` también fuera del servidor. Sin ella no se pueden leer las notas ni los consentimientos, tampoco los de un respaldo.

Si la máquina ya tiene nginx, omite `--profile tls` y apúntalo a `127.0.0.1:8787` con `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`. Sin ese encabezado, el límite de intentos cuenta a todas las personas como una sola. La búsqueda lleva nombres en la URL: en ese sitio usa un formato de log con `$uri`, sin `$request` ni `$args`, y para `/api/jornada/<comunidad>/en-vivo` apaga `proxy_buffering`.

## Cuentas

```bash
docker compose -f compose.prod.yml exec api node dist/usuario.js alta <login> <rol> "<Nombre>" [cédula]
docker compose -f compose.prod.yml exec api node dist/usuario.js baja <login>
```

Roles: `enfermeria`, `medico`, `coordinacion`, `patologia`. La contraseña se muestra una sola vez.

## Actualizar

```bash
git pull && sed -i "s/^VERSION=.*/VERSION=$(git rev-parse --short HEAD)/" .env
docker compose -f compose.prod.yml up -d --build --wait
curl -s localhost:8787/api/salud   # "version" es el commit nuevo
```

Para regresar, pon en `VERSION` el commit anterior, cuya imagen sigue en la máquina, y repite el `up` sin `--build`.

## Comprobar

`scripts/probar-produccion.sh` levanta una copia aparte con secretos desechables y revisa puertos, permisos de Valkey, sesión obligatoria, cifrado, que lo confirmado sobreviva a matar Valkey y que la API se niegue a arrancar mal configurada. El CI lo corre en cada PR.

## Antes de guardar datos reales

- Respaldo diario fuera de la máquina, con una restauración probada. Hoy no hay ninguno.
- Autorización por recurso, bitácora de lecturas y firma del consentimiento en el servidor.
- Un servidor dedicado con disco cifrado, contrato de encargo y aviso de privacidad.
- Revisión de una persona sobre el login.
