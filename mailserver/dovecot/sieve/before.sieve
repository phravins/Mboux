# Runs before everyone's own filters: mail Rspamd scored as spam goes to Junk, and nothing else happens to it
# (no forwarding, no auto-reply). Rspamd adds "X-Spam: Yes" (see rspamd/local.d/worker-proxy.inc).
require ["fileinto", "mailbox"];
if header :is "X-Spam" "Yes" {
  fileinto :create "Junk";
  stop;
}
