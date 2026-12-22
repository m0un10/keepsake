# keepsake in a container: for hosts that only need API-token sources, or a
# viewer. Sources that read a desktop browser's cookies are disabled in here.
# The release workflow builds this from the already-compiled linux binaries.
FROM debian:bookworm-slim
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates wget && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 keepsake
COPY dist/release/keep-linux-x64 dist/release/keep-linux-arm64 /tmp/
RUN if [ "$TARGETARCH" = "arm64" ]; then mv /tmp/keep-linux-arm64 /usr/local/bin/keep; else mv /tmp/keep-linux-x64 /usr/local/bin/keep; fi \
 && rm -f /tmp/keep-linux-* && chmod +x /usr/local/bin/keep \
 && mkdir -p /data && chown keepsake:keepsake /data
USER keepsake
ENV KEEPSAKE_HOME=/data KEEPSAKE_HOST=0.0.0.0 KEEPSAKE_PORT=4340 KEEPSAKE_CONTAINER=1
VOLUME /data
EXPOSE 4340
HEALTHCHECK --interval=30s --timeout=5s CMD wget -q -O /dev/null http://127.0.0.1:4340/healthz || exit 1
ENTRYPOINT ["keep"]
CMD ["serve"]
