#!/bin/sh
# The TLS certificate Postfix and Dovecot share, in the "tls" volume (/etc/mboux/tls):
#   fullchain.pem  the certificate and its chain
#   privkey.pem    its private key
# Put a real certificate for MAIL_HOSTNAME there (for example from Let's Encrypt). Until you do, a self-signed one
# is made so the servers can start; other mail servers still deliver to it, but mail apps will warn about it.
set -eu
dir=/etc/mboux/tls
mkdir -p "$dir"
exec 9>"$dir/.lock"
flock 9
if [ ! -s "$dir/fullchain.pem" ] || [ ! -s "$dir/privkey.pem" ]; then
  echo "mboux-tls: no certificate in $dir, making a self-signed one for ${MAIL_HOSTNAME}" >&2
  umask 077
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=${MAIL_HOSTNAME}" \
    -addext "subjectAltName=DNS:${MAIL_HOSTNAME}" \
    -keyout "$dir/privkey.pem.tmp" -out "$dir/fullchain.pem.tmp" 2>/dev/null
  mv "$dir/privkey.pem.tmp" "$dir/privkey.pem"
  mv "$dir/fullchain.pem.tmp" "$dir/fullchain.pem"
  chmod 644 "$dir/fullchain.pem"
fi
