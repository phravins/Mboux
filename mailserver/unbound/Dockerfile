# Unbound: the mail server's own recursive DNS resolver. Build context: mailserver/
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends unbound dns-root-data \
 && rm -rf /var/lib/apt/lists/* /etc/unbound/unbound.conf.d/*
COPY unbound/unbound.conf /etc/unbound/unbound.conf.in
COPY unbound/entrypoint.sh /usr/local/bin/
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
