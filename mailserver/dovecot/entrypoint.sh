#!/bin/bash
set -euo pipefail
: "${MAIL_HOSTNAME:?Set MAIL_HOSTNAME, the public name of the server}"
RSPAMD_URL="${RSPAMD_URL:-http://rspamd:11334}"

sed "s|@MAIL_HOSTNAME@|${MAIL_HOSTNAME}|g" /etc/dovecot/dovecot.conf.in > /etc/dovecot/dovecot.conf
sed "s|@RSPAMD_URL@|${RSPAMD_URL%/}|g" /usr/local/lib/dovecot/rspamd-learn.in > /usr/local/lib/dovecot/sieve-pipe/rspamd-learn
chmod 755 /usr/local/lib/dovecot/sieve-pipe/rspamd-learn

/usr/local/bin/mboux-tls.sh
install -d -o vmail -g vmail -m 0750 /var/vmail
# The server's own scripts are compiled here, as root: at delivery Dovecot runs as vmail and can't write next to them.
for s in /etc/dovecot/sieve/*.sieve; do sievec "$s"; done
/usr/local/bin/wait-for-directory.sh
# Picks up the certificate Caddy obtains, and each renewal, without a restart.
/usr/local/bin/mboux-tls-watch.sh doveadm reload &
# Search index files written as root (by a doveadm command run as root) can't be opened by Dovecot's mail processes.
find /var/vmail/*/*/Maildir/xapian-indexes ! -user vmail -exec chown vmail:vmail {} + 2>/dev/null || true
# Mail stored before search indexing was set up (or restored from a backup) is indexed in the background. Mailboxes
# already indexed are checked in a moment and skipped.
(
  for _ in $(seq 1 60); do
    sleep 2
    doveadm index -A -q '*' >/dev/null 2>&1 && exit 0
  done
  echo "Couldn't queue search indexing; mailboxes are indexed when first searched instead." >&2
) &
exec dovecot -F
