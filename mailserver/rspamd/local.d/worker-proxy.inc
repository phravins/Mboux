# Postfix talks to Rspamd here as a milter (smtpd_milters = inet:rspamd:11332) and the proxy scans each message
# itself. "add header" results get "X-Spam: Yes", which Dovecot files in Junk (dovecot/sieve/before.sieve).
bind_socket = "*:11332";
milter = yes;
timeout = 120s;
spam_header = "X-Spam";
upstream "local" {
  default = yes;
  self_scan = yes;
}
