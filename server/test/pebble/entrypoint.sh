#!/bin/sh
# A throwaway CA for Pebble's own HTTPS (its ACME API), shared with Caddy through the "pebble-ca" volume.
set -eu
cd /pebble
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=Mboux test ACME API CA" -keyout ca.key -out ca.pem 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=pebble" -addext "subjectAltName=DNS:pebble" -keyout key.pem -out server.csr 2>/dev/null
openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -copy_extensions copy -out cert.pem 2>/dev/null
cp ca.pem /shared/ca.pem
exec pebble -config /pebble/pebble-config.json
