#!/usr/bin/env sh
# Smoke test against a running GroundSnap: ./deploy/ci/smoke.sh http://127.0.0.1:8080
# Used by CI after `docker compose up` and after the Kind deployment.
set -eu
BASE="${1:-http://127.0.0.1:8080}"
fail() { echo "FAIL: $*" >&2; exit 1; }

i=0
until curl -fsS "$BASE/health" >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -ge 60 ] && fail "no answer from $BASE/health after 60 s"; sleep 1
done
echo "ok   /health"

code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/widgets")
[ "$code" = "401" ] || fail "/widgets without a token answered $code, expected 401"
echo "ok   /widgets needs a token"

curl -fsS "$BASE/.well-known/oauth-protected-resource" | grep -q '"scopes_supported"' || fail "OAuth resource metadata missing"
echo "ok   OAuth resource metadata"

code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/plugins/photos/photo?p=2020/01/01/x.jpg&exp=1&sig=x")
[ "$code" = "403" ] || fail "external plugin icloud-photos not mounted (got $code, expected 403)"
echo "ok   external plugin icloud-photos loaded"
