#!/bin/bash
set -euo pipefail
: "${MBOUX_IP:?}" "${DOVECOT_IP:?}"
DKIM_SELECTOR="${MAIL_DKIM_SELECTOR:-sig1}"

for f in /etc/rspamd/local.d.in/*; do
  sed -e "s|@MBOUX_IP@|${MBOUX_IP}|g" -e "s|@DOVECOT_IP@|${DOVECOT_IP}|g" -e "s|@DKIM_SELECTOR@|${DKIM_SELECTOR}|g" \
    "$f" > "/etc/rspamd/local.d/$(basename "$f")"
done
# The packaged config sets the controller password to "q1": always replace it. Without RSPAMD_PASSWORD a random one
# is used, so only the secure_ip addresses (Dovecot, Mboux) get in.
pw="${RSPAMD_PASSWORD:-$(head -c 32 /dev/urandom | base64)}"
hash=$(rspamadm pw -p "$pw")
printf 'password = "%s";\nenable_password = "%s";\n' "$hash" "$hash" >> /etc/rspamd/local.d/worker-controller.inc
unset pw
# The resolver for blocklist, SPF, DKIM and DMARC lookups: the stack's own Unbound (UNBOUND_IP), because most
# blocklists refuse queries that come through public resolvers. RSPAMD_DNS names another; "system" uses the
# container's own.
dns="${RSPAMD_DNS:-${UNBOUND_IP:-}}"
if [ -n "$dns" ] && [ "$dns" != "system" ]; then
  [[ "$dns" =~ ^[0-9A-Fa-f.:]+$ ]] || { echo "rspamd: RSPAMD_DNS \"$dns\" isn't an address" >&2; exit 1; }
  sed -i "s|^dns {|dns {\n  nameserver = [\"${dns}\"];|" /etc/rspamd/local.d/options.inc
fi

install -d -o _rspamd -g _rspamd /run/rspamd /var/lib/rspamd
configtest=$(rspamadm configtest 2>&1) || { echo "$configtest" >&2; exit 1; }
# The DKIM keys are shared with group "mboux" (2525), so that is the group Rspamd runs as.
exec rspamd -f -u _rspamd -g mboux
