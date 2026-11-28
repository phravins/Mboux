# The controller (statistics, learning, web interface) listens on the private network only; it isn't published.
# Dovecot (learning from Junk moves) and Mboux are trusted without a password. RSPAMD_PASSWORD, if set, protects
# everything else (the entrypoint adds it).
bind_socket = "*:11334";
secure_ip = ["127.0.0.1", "::1", "@MBOUX_IP@", "@DOVECOT_IP@"];
