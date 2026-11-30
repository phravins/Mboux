#!/bin/bash
set -euo pipefail
: "${MAIL_HOSTNAME:?Set MAIL_HOSTNAME, the public name of the server (its MX host)}"
: "${MAIL_DOMAIN:?Set MAIL_DOMAIN, the domain people get addresses at}"
: "${MBOUX_IP:?}" "${DOVECOT_IP:?}"

postconf -e "myhostname=${MAIL_HOSTNAME}" "mydomain=${MAIL_DOMAIN}" "inet_protocols=${POSTFIX_INET_PROTOCOLS:-ipv4}"
[ -n "${POSTFIX_MESSAGE_SIZE_LIMIT:-}" ] && postconf -e "message_size_limit=${POSTFIX_MESSAGE_SIZE_LIMIT}"
[ -n "${POSTFIX_RELAYHOST:-}" ] && postconf -e "relayhost=${POSTFIX_RELAYHOST}"

# Only these containers may use the private, plain-text ports (see master.cf).
echo "${MBOUX_IP}/32 OK" > /etc/postfix/mboux-clients.cidr
echo "${DOVECOT_IP}/32 OK" > /etc/postfix/dovecot-clients.cidr

# MAIL_DNS_CHECKS=no drops the checks that need working DNS (for a test machine without it). Keep them on otherwise.
if [ "${MAIL_DNS_CHECKS:-yes}" = "no" ]; then
  postconf -e "smtpd_sender_restrictions=permit_mynetworks, reject_non_fqdn_sender" \
              "smtpd_recipient_restrictions=reject_non_fqdn_recipient, reject_unlisted_recipient, check_policy_service inet:dovecot:12340"
fi

/usr/local/bin/mboux-tls.sh
/usr/local/bin/wait-for-directory.sh

# The queue lives in a volume: make sure its owners and modes are what Postfix expects.
postfix set-permissions >/dev/null 2>&1 || true
postfix check
# Picks up the certificate Caddy obtains, and each renewal, without a restart.
/usr/local/bin/mboux-tls-watch.sh postfix reload &
exec postfix start-fg
