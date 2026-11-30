#!/bin/bash
# Caddy for Mboux Mail: HTTPS for the web app (PUBLIC_URL), and a certificate for MAIL_HOSTNAME, which Postfix and
# Dovecot pick up from the shared "caddy-data" volume (common/mboux-tls.sh). Let's Encrypt is used unless ACME_CA
# names another ACME server.
set -euo pipefail
: "${MAIL_HOSTNAME:?Set MAIL_HOSTNAME, the public name of the mail server}"
host_re='^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
mail_host=$(printf '%s' "$MAIL_HOSTNAME" | tr 'A-Z' 'a-z')
[[ "$mail_host" =~ $host_re ]] || { echo "caddy: MAIL_HOSTNAME \"$MAIL_HOSTNAME\" isn't a host name" >&2; exit 1; }

# The web app's host, when PUBLIC_URL is an https:// address.
web_host=""
if [[ "${PUBLIC_URL:-}" =~ ^https://([^/:]+)(:[0-9]+)?(/.*)?$ ]]; then
  web_host=$(printf '%s' "${BASH_REMATCH[1]}" | tr 'A-Z' 'a-z')
  [[ "$web_host" =~ $host_re ]] || { echo "caddy: the host in PUBLIC_URL isn't a host name" >&2; exit 1; }
fi
[ -z "${ACME_EMAIL:-}" ] || [[ "$ACME_EMAIL" =~ ^[^[:space:]@{}\"]+@[^[:space:]@{}\"]+$ ]] || { echo "caddy: ACME_EMAIL isn't an email address" >&2; exit 1; }
[ -z "${ACME_CA:-}" ] || [[ "$ACME_CA" =~ ^https://[^[:space:]{}\"]+$ ]] || { echo "caddy: ACME_CA must be an https:// URL" >&2; exit 1; }
[ -z "${ACME_CA_ROOT:-}" ] || [ -r "$ACME_CA_ROOT" ] || { echo "caddy: can't read ACME_CA_ROOT $ACME_CA_ROOT" >&2; exit 1; }
upstream="${MBOUX_UPSTREAM:-mboux:8787}"

{
  echo '{'
  [ -n "${ACME_EMAIL:-}" ] && echo "	email ${ACME_EMAIL}"
  [ -n "${ACME_CA:-}" ] && echo "	acme_ca ${ACME_CA}"
  [ -n "${ACME_CA_ROOT:-}" ] && echo "	acme_ca_root ${ACME_CA_ROOT}"
  echo '}'
  if [ -n "$web_host" ]; then
    echo "${web_host} {"
    echo "	reverse_proxy ${upstream}"
    echo '}'
  fi
  if [ "$web_host" != "$mail_host" ]; then
    # Here only so Caddy keeps a certificate for the mail server; visitors are sent to the web app.
    echo "${mail_host} {"
    if [ -n "${PUBLIC_URL:-}" ] && [[ "$PUBLIC_URL" =~ ^https?://[^[:space:]{}\"]+$ ]]; then
      echo "	redir ${PUBLIC_URL%/}{uri}"
    else
      echo "	respond \"${mail_host}: Mboux Mail server\" 200"
    fi
    echo '}'
  fi
} > /etc/caddy/Caddyfile

caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
echo "caddy: certificates for ${web_host:+$web_host and }${mail_host}${ACME_CA:+ from $ACME_CA}" >&2
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
