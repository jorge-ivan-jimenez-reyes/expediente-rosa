# Android

Todavía no hay una app de Android que se pueda instalar. En Android se usará la PWA.

Lo que hay es `nucleo/`, un módulo de Kotlin sin pantallas y sin SDK de Android, para que una app futura no empiece de cero:

- `Coincidencias`: el mismo motor que `api/src/coincidencias.ts`. Pasa `contrato/casos-coincidencias.json` con los mismos números.
- `Contrato`: los tipos de `POST /api/sync`, comprobados contra `contrato/ejemplos/` y `contrato/sync.schema.json`.
- `ColaEventos`: la cola de lo capturado sin señal. Cada evento lleva su llave desde que se captura y solo se borra cuando el servidor lo confirma.

Faltan las pantallas, Room, el cliente HTTP, el inicio de sesión, la firma del consentimiento y WorkManager.

## Cuándo se construye la app

Cuando se cumplan las dos: la organización que la va a usar trabaja con teléfonos Android, y la PWA falla en un equipo barato en modo avión durante una sesión de práctica.

## Probar

Solo hace falta Docker:

```sh
android/probar.sh
```

La primera vez baja Gradle y las dependencias al volumen `rosa-gradle`. Para borrarlo: `docker volume rm rosa-gradle`.

## Cambiar un caso o el contrato

- Un caso nuevo de coincidencias va en `contrato/casos-coincidencias.json`. El puntaje es el que da TypeScript (`pnpm test` lo muestra al fallar). `defecto` marca un resultado conocido que está mal.
- El contrato se cambia en `api/src/esquemas.ts` y se regenera con `pnpm contrato` dentro de `api/`.
