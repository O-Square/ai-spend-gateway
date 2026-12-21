#!/usr/bin/env bash
# Checks a running gateway from the outside: auth, tags, routing, cost,
# streaming, masking, budgets and the report. Needs only bash and curl.
#
#   scripts/smoke.sh                       # http://localhost:3000, demo key
#   BASE_URL=https://gw.example.com GATEWAY_KEY=sk-gw-... scripts/smoke.sh
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"
KEY="${GATEWAY_KEY:-sk-gw-demo-acme}"
pass=0

check() {
  local name="$1" expected="$2" actual="$3"
  if [[ "$actual" == *"$expected"* ]]; then
    echo "  ok    $name"
    pass=$((pass + 1))
  else
    echo "  FAIL  $name"
    echo "        expected to find: $expected"
    echo "        got: ${actual:0:400}"
    exit 1
  fi
}

chat() {
  curl -sS -X POST "$BASE_URL/v1/chat/completions" \
    -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' "$@"
}

echo "Smoke test against $BASE_URL"

for _ in $(seq 1 30); do
  curl -fsS "$BASE_URL/health/ready" >/dev/null 2>&1 && break
  sleep 1
done
check "ready" '"database":"up"' "$(curl -sS "$BASE_URL/health/ready")"

check "no key: 401" 'missing_api_key' \
  "$(curl -sS -X POST "$BASE_URL/v1/chat/completions" -H 'Content-Type: application/json' -d '{}')"

check "no team tag: 400" 'missing_tag' \
  "$(chat -d '{"model":"auto","messages":[{"role":"user","content":"hi"}]}')"

answer=$(chat -D - -H 'X-Gateway-Team: support' -H 'X-Gateway-Feature: ticket-tags' \
  -d '{"model":"auto","messages":[{"role":"user","content":"Tag this ticket please"}]}')
check "auto routing by feature" 'x-gateway-model: fake-small' "$answer"
check "cost header" 'x-gateway-cost-usd: 0.' "$answer"

masked=$(chat -H 'X-Gateway-Team: support' -H 'X-Gateway-Feature: reply-drafts' \
  -d '{"model":"auto","messages":[{"role":"user","content":"Dear Anna Schmidt, reply to anna@example.com"}]}')
check "masked on the way out, restored on the way back" 'anna@example.com' "$masked"

stream=$(chat -N -H 'X-Gateway-Team: support' -H 'X-Gateway-Feature: reply-drafts' \
  -d '{"model":"auto","stream":true,"stream_options":{"include_usage":true},"messages":[{"role":"user","content":"Stream this"}]}')
check "streaming ends with [DONE]" 'data: [DONE]' "$stream"
check "streaming reports usage" '"completion_tokens"' "$stream"

check "budgets" '"scope":"team:support"' \
  "$(curl -sS "$BASE_URL/v1/budgets" -H "Authorization: Bearer $KEY")"

check "monthly report" 'Spend per team' \
  "$(curl -sS "$BASE_URL/v1/reports/monthly?format=text" -H "Authorization: Bearer $KEY")"

echo "All $pass checks passed."
