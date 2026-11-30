# Pebble, Let's Encrypt's ACME test server: only for server/test/mailserver.mjs. The certificates it issues are
# trusted by nobody. With PEBBLE_VA_ALWAYS_VALID it doesn't check the challenges, so no public DNS is needed.
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive PEBBLE_VA_ALWAYS_VALID=1 PEBBLE_VA_NOSLEEP=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends pebble openssl \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /pebble /shared
COPY pebble-config.json entrypoint.sh /pebble/
RUN chmod +x /pebble/entrypoint.sh
ENTRYPOINT ["/pebble/entrypoint.sh"]
