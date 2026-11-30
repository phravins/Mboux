# Caddy: HTTPS for the Mboux web app, and the TLS certificate for Postfix and Dovecot. Build context: mailserver/
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive XDG_DATA_HOME=/data XDG_CONFIG_HOME=/config
RUN apt-get update \
 && apt-get install -y --no-install-recommends caddy ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data /config
COPY caddy/entrypoint.sh /usr/local/bin/
EXPOSE 80 443
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
