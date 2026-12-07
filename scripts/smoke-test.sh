#!/usr/bin/env bash
# End-to-end happy path across all services and events.
#   register → quote → buy → invoice → pay → ACTIVE → schedule PDF (Blob) → claim → fraud score → admin approve
#   → decision letter PDF → payout → PAID   ·   AGENT_SMOKE=1 also asks Ira a question answered from the PDF
# Requires: running stack (make up), curl, jq.
set -euo pipefail
API="${API:-http://localhost:8080/api}"
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@insureflow.io}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-Admin@12345}"
EMAIL="smoke+$(date +%s)@example.com"

say() { printf '\n\033[1;36m▶ %s\033[0m\n' "$*"; }
call() { # method path token [json]
  curl -sS -f -X "$1" "$API$2" -H 'content-type: application/json' ${3:+-H "authorization: Bearer $3"} ${4:+-d "$4"} ${5:+-H "$5"}
}
wait_for() { # description, command that must print "true"
  for _ in $(seq 1 30); do [ "$(eval "$2")" = "true" ] && return 0; sleep 1; done
  echo "timed out waiting for: $1" >&2; exit 1
}

say "Gateway health"; curl -sS "$API/health" | jq -c .

say "Register $EMAIL"
TOKEN=$(call POST /auth/register "" "{\"fullName\":\"Smoke Tester\",\"email\":\"$EMAIL\",\"password\":\"Smoke@1234\"}" | jq -r .accessToken)

say "Profile + KYC (KYC must be VERIFIED before buying)"
call PUT /customers/me "$TOKEN" '{"dob":"1994-05-10","phone":"9876501234","gender":"FEMALE","address":{"line1":"1 FC Road","city":"Pune","state":"MH","postalCode":"411004"}}' >/dev/null
PAN="ABCPT$(printf '%04d' $((RANDOM % 10000)))$(echo {A..Z} | tr ' ' '\n' | shuf -n1)"
call POST /customers/me/kyc "$TOKEN" "{\"documentType\":\"PAN\",\"documentNumber\":\"$PAN\"}" | jq -c '{status}'
ADMIN=$(call POST /auth/login "" "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" | jq -r .accessToken)
CUSTOMER_ID=$(call GET /customers/me "$TOKEN" | jq -r .id)
sleep 2 # no document uploaded → the AI verifier refers it to a person; the KYC officer verifies
call PATCH "/customers/$CUSTOMER_ID/kyc" "$ADMIN" '{"status":"VERIFIED","note":"Smoke test: verified by officer"}' | jq -c '{kyc: .kyc.status}'

say "Quote HEALTH ₹5L / 1y / age 30"
QUOTE=$(call POST /quotes "$TOKEN" '{"productCode":"HEALTH","sumInsured":500000,"termMonths":12,"applicant":{"age":30}}')
echo "$QUOTE" | jq -c '{id, premium: .premium.totalPremium}'
QUOTE_ID=$(echo "$QUOTE" | jq -r .id)

say "Buy policy"
POLICY_ID=$(call POST /policies "$TOKEN" "{\"quoteId\":\"$QUOTE_ID\"}" | jq -r .id)
echo "policy $POLICY_ID"

say "Wait for invoice (policy.created → payment-service)"
wait_for invoice "call GET /payments/invoices $TOKEN | jq 'length > 0'"
INVOICE_ID=$(call GET /payments/invoices "$TOKEN" | jq -r '.[0].id')

say "Pay invoice (UPI, idempotent)"
call POST "/payments/invoices/$INVOICE_ID/pay" "$TOKEN" '{"method":"UPI"}' "Idempotency-Key: smoke-$INVOICE_ID" | jq -c '{id, status}'

say "Wait for ACTIVE (payment.completed → policy-service)"
wait_for active "call GET /policies/$POLICY_ID $TOKEN | jq '.status == \"ACTIVE\"'"

say "Wait for policy schedule PDF (policy.activated → document-service → Azure Blob)"
wait_for schedule "call GET '/documents?policyId=$POLICY_ID&docType=POLICY_SCHEDULE' $TOKEN | jq '.items | length > 0'"
DOC_ID=$(call GET "/documents?policyId=$POLICY_ID&docType=POLICY_SCHEDULE" "$TOKEN" | jq -r '.items[0].id')
curl -sS -f "$API/documents/$DOC_ID/download" -H "authorization: Bearer $TOKEN" -o /tmp/insureflow-schedule.pdf
[ "$(head -c 5 /tmp/insureflow-schedule.pdf)" = "%PDF-" ] && echo "schedule PDF OK ($(wc -c < /tmp/insureflow-schedule.pdf) bytes → /tmp/insureflow-schedule.pdf)"
call GET "/documents?docType=POLICY_WORDING" "$TOKEN" | jq -r '.items[] | "public wording: \(.title) v\(.version)"'

if [ "${AGENT_SMOKE:-0}" = "1" ]; then
  say "Ask Ira about the schedule (RAG over the customer's own PDF)"
  sleep 5 # give the agent a moment to index document.published
  call POST /agent/chat "$TOKEN" '{"message":"What is the sum insured on my health policy schedule?"}' | jq -r '.reply, (.sources | map(.source) | unique | join(" · "))'
fi

say "File claim"
TODAY=$(date -u +%F)   # services use UTC dates
CLAIM_ID=$(call POST /claims "$TOKEN" "{\"policyId\":\"$POLICY_ID\",\"claimType\":\"HOSPITALISATION\",\"amount\":45000,\"incidentDate\":\"$TODAY\",\"description\":\"Admitted for dengue fever, 4 days in general ward\"}" | jq -r .id)
echo "claim $CLAIM_ID"

say "Admin login"
ADMIN=$(call POST /auth/login "" "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" | jq -r .accessToken)

say "Wait for fraud score (claim.filed → fraud-service → fraud.scored → claims)"
wait_for scored "call GET /claims/$CLAIM_ID $ADMIN | jq '.status == \"UNDER_REVIEW\"'"
call GET "/fraud/claims/$CLAIM_ID" "$ADMIN" | jq -c '{fraudScore, riskBand, fraudFlags}'

say "Approve claim"
call POST "/claims/$CLAIM_ID/decision" "$ADMIN" '{"decision":"APPROVED","note":"Hospital bills verified."}' | jq -c '{status, approvedAmount}'

say "Wait for PAID (claim.approved → payout → payout.completed → claims)"
wait_for paid "call GET /claims/$CLAIM_ID $TOKEN | jq '.status == \"PAID\"'"

say "Claim decision letter PDF (claim.approved → document-service)"
wait_for letter "call GET '/documents?claimId=$CLAIM_ID' $TOKEN | jq '.items | length > 0'"
call GET "/documents?claimId=$CLAIM_ID" "$TOKEN" | jq -c '.items[0] | {title, version, docType}'

say "Customer notifications"
call GET /notifications "$TOKEN" | jq -r '.items[].subject'

printf '\n\033[1;32m✔ Smoke test passed\033[0m\n'
