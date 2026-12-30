#!/usr/bin/env bash
# Local HTTPS development certificate for `pnpm dev`.
#
# The site sets `secure` on its first-party cookies, and Safari (unlike Chromium) does not accept a
# `Secure` cookie over http://localhost — MDN: "except on localhost, although this exception is not
# supported by Safari". Development therefore runs over HTTPS so the local setup matches production
# and no cookie path needs a protocol branch. Certificates live in .certs/ (git-ignored).
#
# Usage: bash scripts/make-dev-certs.sh [extra DNS or IP ...]
set -euo pipefail
cd "$(dirname "$0")/.."

LAN_IP="${LAN_IP:-$({ hostname -I 2>/dev/null || true; } | awk '{print $1}')}"
SAN="DNS:localhost,IP:127.0.0.1"
[ -n "$LAN_IP" ] && SAN="$SAN,IP:$LAN_IP"
# Accept a bare value as well as a prefixed one: `openssl -addext` rejects an unprefixed entry with
# a bare "missing value", which reads like a script bug rather than a usage mistake.
for extra in "$@"; do
  case "$extra" in
    DNS:*|IP:*|email:*|URI:*) SAN="$SAN,$extra" ;;
    *[!0-9.]*|'') SAN="$SAN,DNS:$extra" ;;
    *) SAN="$SAN,IP:$extra" ;;
  esac
done

mkdir -p .certs
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout .certs/localhost-key.pem -out .certs/localhost.pem \
  -subj "/CN=localhost" -addext "subjectAltName=$SAN" 2>/dev/null

echo "wrote .certs/localhost.pem and .certs/localhost-key.pem"
echo "subjectAltName: $SAN"
echo "start with: pnpm dev"
