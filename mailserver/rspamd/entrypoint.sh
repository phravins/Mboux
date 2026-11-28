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
# RSPAMD_DNS: the resolver to use, e.g. a local unbound (public resolvers are refused by most blocklists).
if [ -n "${RSPAMD_DNS:-}" ]; then
  sed -i "s|^dns {|dns {\n  nameserver = [\"${RSPAMD_DNS}\"];|" /etc/rspamd/local.d/options.inc
fi

install -d -o _rspamd -g _rspamd /run/rspamd /var/lib/rspamd
configtest=$(rspamadm configtest 2>&1) || { echo "$configtest" >&2; exit 1; }
# The DKIM keys are shared with group "mboux" (2525), so that is the group Rspamd runs as.
exec rspamd -f -u _rspamd -g mboux
