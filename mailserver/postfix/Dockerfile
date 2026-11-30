# Postfix: SMTP for Mboux Mail. Build context: mailserver/
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends postfix postfix-sqlite ca-certificates openssl \
 && rm -rf /var/lib/apt/lists/* \
 # Postfix's processes keep only their primary group, so that group gets the id the mail directory is shared
 # with (2525, "mboux" in the other containers).
 && old=$(getent group postfix | cut -d: -f3) \
 && groupmod -g 2525 postfix \
 && find / -xdev -group "$old" -exec chgrp -h postfix {} + \
 && install -d -o 1000 -g 2525 -m 2750 /var/lib/mboux/directory
COPY postfix/main.cf postfix/master.cf /etc/postfix/
COPY postfix/sqlite/ /etc/postfix/sqlite/
COPY common/mboux-tls.sh common/mboux-tls-watch.sh common/wait-for-directory.sh postfix/entrypoint.sh /usr/local/bin/
EXPOSE 25 465 587
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
