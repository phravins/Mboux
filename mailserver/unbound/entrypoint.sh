#!/bin/bash
set -euo pipefail
: "${MAIL_SUBNET:?Set MAIL_SUBNET, the private network the mail containers share}"
[[ "$MAIL_SUBNET" =~ ^[0-9.]+/[0-9]+$ ]] || { echo "unbound: MAIL_SUBNET \"$MAIL_SUBNET\" isn't an IPv4 network" >&2; exit 1; }
sed -e "s|@MAIL_SUBNET@|${MAIL_SUBNET}|" -e "s|@DO_IP6@|${UNBOUND_IPV6:-no}|" /etc/unbound/unbound.conf.in > /etc/unbound/unbound.conf

# The DNSSEC root trust anchor: kept up to date by Unbound itself (RFC 5011) once it has a starting copy.
install -d -o unbound -g unbound /var/lib/unbound
[ -s /var/lib/unbound/root.key ] || install -o unbound -g unbound -m 644 /usr/share/dns/root.key /var/lib/unbound/root.key

unbound-checkconf /etc/unbound/unbound.conf >/dev/null
exec unbound -d -c /etc/unbound/unbound.conf
