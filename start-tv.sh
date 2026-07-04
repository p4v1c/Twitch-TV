#!/usr/bin/env bash
# Start EmberTV over HTTPS so a TV on your LAN can play real Twitch streams.
# Uses your existing config.json (client id/secret/port) and just adds TLS —
# your credentials file is never modified.
set -e
cd "$(dirname "$0")"

# Make a certificate the first time.
if [ ! -f cert/cert.pem ] || [ ! -f cert/key.pem ]; then
  ./make-cert.sh
  echo
fi

export HTTPS_KEY="$PWD/cert/key.pem"
export HTTPS_CERT="$PWD/cert/cert.pem"
exec node server.js
