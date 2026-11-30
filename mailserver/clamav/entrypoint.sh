#!/bin/bash
set -euo pipefail
db=/var/lib/clamav
install -d -o clamav -g clamav "$db" /run/clamav

have_db() { ls "$db"/*.cvd "$db"/*.cld "$db"/*.hdb >/dev/null 2>&1; }

if [ "${CLAMAV_TEST_SIGNATURES:-}" = "1" ]; then
  # Only for testing a setup on a machine that can't download signatures: recognises the EICAR test file and
  # nothing else. Never use this for real mail.
  echo "clamav: CLAMAV_TEST_SIGNATURES=1, using the EICAR test signature only. This scans for NOTHING real." >&2
  echo "44d88612fea8a8f36de82e1278abb02f:68:Eicar-Test-Signature" > "$db/mboux-test.hdb"
  chown clamav:clamav "$db/mboux-test.hdb"
else
  rm -f "$db/mboux-test.hdb"
  # The first download is a few hundred MB. Until it's done, Rspamd asks senders to try again later.
  until have_db; do
    echo "clamav: downloading virus signatures…" >&2
    freshclam --foreground --stdout --config-file=/etc/clamav/freshclam.conf || sleep 60
  done
  freshclam --daemon --config-file=/etc/clamav/freshclam.conf
fi
exec clamd --foreground --config-file=/etc/clamav/clamd.conf
