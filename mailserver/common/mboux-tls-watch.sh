#!/bin/sh
# Runs in the background next to Postfix or Dovecot: every TLS_CHECK_SECONDS it installs a renewed certificate
# (mboux-tls.sh), and when the certificate this server uses has changed, runs the reload command it was given.
# Each server keeps its own record, so both reload even though only one of them copies the new files.
cert=/etc/mboux/tls/fullchain.pem
last=$(sha256sum "$cert" 2>/dev/null | cut -d' ' -f1)
while sleep "${TLS_CHECK_SECONDS:-600}"; do
  /usr/local/bin/mboux-tls.sh || continue
  now=$(sha256sum "$cert" 2>/dev/null | cut -d' ' -f1)
  if [ -n "$now" ] && [ "$now" != "$last" ]; then
    echo "mboux-tls: the certificate changed, reloading: $*" >&2
    "$@" && last=$now
  fi
done
