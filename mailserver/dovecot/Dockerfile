# Dovecot: IMAP, LMTP, Sieve and quotas for Mboux Mail. Build context: mailserver/
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends dovecot-core dovecot-imapd dovecot-lmtpd dovecot-sieve \
      dovecot-managesieved dovecot-sqlite dovecot-fts-xapian poppler-utils catdoc unzip curl ca-certificates openssl \
 && rm -rf /var/lib/apt/lists/* /etc/dovecot/conf.d /etc/dovecot/private \
 && groupadd -g 2525 mboux \
 && groupadd -g 5000 vmail && useradd -u 5000 -g vmail -d /var/vmail -M -s /usr/sbin/nologin vmail \
 && install -d -o 1000 -g 2525 -m 2750 /var/lib/mboux/directory \
 && install -d -m 0755 /usr/local/lib/dovecot/sieve-pipe
COPY dovecot/dovecot.conf /etc/dovecot/dovecot.conf.in
COPY dovecot/dovecot-sql.conf.ext dovecot/dovecot-sql-app.conf.ext /etc/dovecot/
COPY dovecot/sieve/ /etc/dovecot/sieve/
COPY dovecot/rspamd-learn /usr/local/lib/dovecot/rspamd-learn.in
COPY common/mboux-tls.sh common/mboux-tls-watch.sh common/wait-for-directory.sh dovecot/entrypoint.sh /usr/local/bin/
COPY dovecot/fts-decode.sh /usr/local/lib/dovecot/fts-decode
RUN chmod 0640 /etc/dovecot/dovecot-sql*.conf.ext && chgrp dovecot /etc/dovecot/dovecot-sql*.conf.ext \
 && chmod 0755 /usr/local/lib/dovecot/fts-decode
EXPOSE 993
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
