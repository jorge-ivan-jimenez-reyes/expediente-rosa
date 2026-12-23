# age, para cifrar los respaldos. No hay imagen oficial: se baja el binario publicado y se
# compara con su huella. Subir de versión es cambiar las tres líneas.
FROM valkey/valkey:8.1-alpine@sha256:082126f460d612af52b7266ca1b20e870a2f03487c680fabd1d6c053f6d2d6b1 AS descargar
ARG TARGETARCH
RUN set -eu; version=1.4.0; \
  case "$TARGETARCH" in \
    arm64) huella=2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436 ;; \
    amd64) huella=63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd ;; \
  esac; \
  wget -qO /tmp/age.tgz "https://github.com/FiloSottile/age/releases/download/v$version/age-v$version-linux-$TARGETARCH.tar.gz"; \
  echo "$huella  /tmp/age.tgz" | sha256sum -c -; \
  tar -xzf /tmp/age.tgz -C /tmp

FROM scratch
COPY --from=descargar /tmp/age/age /tmp/age/age-keygen /
USER 65534:65534
ENTRYPOINT ["/age"]
