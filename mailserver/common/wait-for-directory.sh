#!/bin/sh
# Postfix and Dovecot read the mail directory Mboux writes. Wait for Mboux to create it on its first start.
f="${MAIL_DIRECTORY:-/var/lib/mboux/directory/directory.db}"
i=0
until [ -s "$f" ]; do
  [ $i -eq 0 ] && echo "Waiting for Mboux to create $f…" >&2
  i=$((i + 1))
  [ $i -gt 300 ] && { echo "Gave up waiting for $f. Is the mboux service running with MAIL_DOMAIN set?" >&2; exit 1; }
  sleep 1
done
