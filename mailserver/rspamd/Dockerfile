# Rspamd: spam filtering, DKIM/ARC signing and virus scanning (through ClamAV) for Mboux Mail. Build context: mailserver/
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends rspamd ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 2525 mboux && usermod -aG mboux _rspamd \
 && install -d -o 1000 -g 2525 -m 2750 /var/lib/mboux/dkim
COPY rspamd/local.d/ /etc/rspamd/local.d.in/
COPY rspamd/entrypoint.sh /usr/local/bin/
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
