# Our own containers (Mboux, and Dovecot's forwards and auto-replies). Only their own addresses, not the whole network.
# DKIM signing doesn't rely on this (see dkim_signing.conf).
local_addrs = ["127.0.0.0/8", "::1", "@MBOUX_IP@", "@DOVECOT_IP@"];
# Lets the special GTUBE test strings (add header, rewrite subject, …) work too, for testing a setup.
gtube_patterns = "all";
dns {
  timeout = 2s;
  retransmits = 2;
}
