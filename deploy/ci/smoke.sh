#!/usr/bin/env sh
# Smoke test against a running GroundSnap:
#   ./deploy/ci/smoke.sh http://127.0.0.1:8080 [http://127.0.0.1:8090]
# The second address is the network listener, checked when given (CI config: WireGuard identity).
set -eu
BASE="${1:-http://127.0.0.1:8080}"
NETWORK="${2:-}"
fail() { echo "FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

i=0
until curl -fsS "$BASE/health" >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -ge 60 ] && fail "no answer from $BASE/health after 60 s"; sleep 1
done
echo "ok   /health"

[ "$(status "$BASE/widgets")" = "401" ] || fail "/widgets without a token did not answer 401"
echo "ok   /widgets needs a token"

curl -fsS "$BASE/.well-known/oauth-protected-resource" | grep -q '"scopes_supported"' || fail "OAuth resource metadata missing"
echo "ok   OAuth resource metadata"

code=$(status -H 'X-Forwarded-For: 10.8.0.2' -H 'Tailscale-User-Login: someone@example.com' "$BASE/plugins/photos/photo/2020/01/01/x.jpg")
[ "$code" = "401" ] || fail "photo route of the external icloud-photos plugin: got $code, expected 401 (mounted and guarded)"
echo "ok   external plugin icloud-photos loaded; network identity ignored on the main listener"

if [ -n "$NETWORK" ]; then
  curl -fsS "$NETWORK/health" >/dev/null || fail "network listener does not answer"
  code=$(status -H 'X-Forwarded-For: 10.8.0.2' "$NETWORK/widgets")
  [ "$code" = "401" ] || fail "a known but not yet allowed device got $code on the network listener, expected 401"
  echo "ok   network listener up; devices need the owner's approval"
fi
