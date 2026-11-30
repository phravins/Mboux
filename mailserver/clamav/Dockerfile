# ClamAV: virus scanning for Mboux Mail, asked by Rspamd. Build context: mailserver/
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends clamav-daemon clamav-freshclam ca-certificates \
 && rm -rf /var/lib/apt/lists/* /var/lib/clamav/*
COPY clamav/clamd.conf clamav/freshclam.conf /etc/clamav/
COPY clamav/entrypoint.sh /usr/local/bin/
EXPOSE 3310
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
