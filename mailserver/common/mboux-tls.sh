#!/bin/sh
# The TLS certificate Postfix and Dovecot share, in the "tls" volume (/etc/mboux/tls): fullchain.pem and privkey.pem.
#
#   1. A certificate the caddy service obtained for MAIL_HOSTNAME (Let's Encrypt; compose.yaml mounts Caddy's data
#      at /etc/mboux/acme) is installed, and installed again whenever Caddy renews it.
#   2. A certificate you put there yourself is kept: it is never replaced.
#   3. With neither, a self-signed certificate is made so the servers can start. Other mail servers still deliver
#      to it, but mail apps will warn about it until a real one arrives.
set -eu
dir=/etc/mboux/tls
acme=/etc/mboux/acme
host=$(printf '%s' "${MAIL_HOSTNAME}" | tr 'A-Z' 'a-z')
mkdir -p "$dir"
exec 9>"$dir/.lock"
flock 9

issuer() { openssl x509 -in "$1" -noout -issuer -nameopt RFC2253 2>/dev/null | sed 's/^issuer=//'; }
subject() { openssl x509 -in "$1" -noout -subject -nameopt RFC2253 2>/dev/null | sed 's/^subject=//'; }
# Ours to replace: nothing there yet, one installed from Caddy, or a self-signed one.
replaceable() {
  [ ! -s "$dir/fullchain.pem" ] || [ "$(cat "$dir/.source" 2>/dev/null)" = caddy ] || [ "$(issuer "$dir/fullchain.pem")" = "$(subject "$dir/fullchain.pem")" ]
}
# The key really belongs to the certificate (so a file caught half-written during a renewal is never installed).
matches() {
  a=$(openssl x509 -in "$1" -noout -pubkey 2>/dev/null | openssl sha256) || return 1
  b=$(openssl pkey -in "$2" -pubout 2>/dev/null | openssl sha256) || return 1
  [ -n "$a" ] && [ "$a" = "$b" ]
}

crt=$(ls -t "$acme"/caddy/certificates/*/"$host"/"$host".crt 2>/dev/null | head -n 1 || true)
key="${crt%.crt}.key"
if [ -n "$crt" ] && [ -s "$key" ] && ! cmp -s "$crt" "$dir/fullchain.pem"; then
  if ! replaceable; then
    [ -f "$dir/.kept-own" ] || echo "mboux-tls: keeping the certificate you put in $dir (not using Caddy's)" >&2
    touch "$dir/.kept-own"
  elif matches "$crt" "$key"; then
    umask 077
    cp "$key" "$dir/privkey.pem.tmp"
    cp "$crt" "$dir/fullchain.pem.tmp"
    chmod 644 "$dir/fullchain.pem.tmp"
    mv "$dir/privkey.pem.tmp" "$dir/privkey.pem"
    mv "$dir/fullchain.pem.tmp" "$dir/fullchain.pem"
    echo caddy > "$dir/.source"
    echo "mboux-tls: installed the certificate Caddy obtained for $host ($(openssl x509 -in "$dir/fullchain.pem" -noout -enddate))" >&2
  fi
fi

if [ ! -s "$dir/fullchain.pem" ] || [ ! -s "$dir/privkey.pem" ]; then
  echo "mboux-tls: no certificate yet, making a self-signed one for $host" >&2
  umask 077
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=$host" -addext "subjectAltName=DNS:$host" \
    -keyout "$dir/privkey.pem.tmp" -out "$dir/fullchain.pem.tmp" 2>/dev/null
  mv "$dir/privkey.pem.tmp" "$dir/privkey.pem"
  mv "$dir/fullchain.pem.tmp" "$dir/fullchain.pem"
  chmod 644 "$dir/fullchain.pem"
  echo self-signed > "$dir/.source"
fi
