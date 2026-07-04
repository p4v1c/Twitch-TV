#!/usr/bin/env bash
# Generate a self-signed TLS certificate for EmberTV so the Twitch player will
# load when you reach the app from a TV (any non-localhost host needs HTTPS).
# The cert covers this machine's hostname, <hostname>.local, localhost, and every
# LAN IPv4 address — so whichever URL the TV uses, the cert matches.
set -e
cd "$(dirname "$0")"
mkdir -p cert

SAN=$(node -e '
const os=require("os");const n=os.networkInterfaces();
const dns=new Set(["localhost",os.hostname(),os.hostname()+".local"]);
const ips=new Set(["127.0.0.1"]);
for(const k in n)for(const a of n[k])if(a.family==="IPv4"&&!a.internal)ips.add(a.address);
const parts=[...dns].filter(Boolean).map(d=>"DNS:"+d).concat([...ips].map(i=>"IP:"+i));
process.stdout.write(parts.join(","));')
CN=$(node -e 'process.stdout.write(require("os").hostname()+".local")')

echo "Generating self-signed certificate"
echo "  Common Name: $CN"
echo "  Valid for:   $SAN"
openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
  -keyout cert/key.pem -out cert/cert.pem \
  -subj "/CN=$CN" -addext "subjectAltName=$SAN" 2>/dev/null

chmod 600 cert/key.pem
echo
echo "Wrote cert/key.pem and cert/cert.pem"
echo "Now start the TV server with:  ./start-tv.sh"
