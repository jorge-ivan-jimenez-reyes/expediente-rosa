#!/bin/sh
# Compila y prueba android/nucleo dentro de Docker: no hace falta tener JDK, Gradle ni el SDK de Android.
set -eu
raiz=$(cd "$(dirname "$0")/.." && pwd)
# gradle:9.9.4-jdk21-noble
imagen=gradle@sha256:69108f9fa0a38abd5493eb6e491e755f808517be5b6a87cb6dfe729844f59fc0
exec docker run --rm --cpus 2 --memory 2g \
  -v "$raiz/android:/repo/android" -v "$raiz/contrato:/repo/contrato:ro" \
  -v rosa-gradle:/cache -e GRADLE_USER_HOME=/cache \
  -w /repo/android "$imagen" gradle --no-daemon --max-workers=2 --console=plain -PsoloNucleo "${@:-:nucleo:test}"
