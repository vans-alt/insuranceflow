#!/usr/bin/env bash
# Deploy gpt-oss-20b (azureml://registries/azureml-openai-oss/models/gpt-oss-20b/versions/11) to an
# Azure ML managed online endpoint, then write the agent's LLM settings to infra/azure/.llm.env.
#
#   source infra/azure/config.env && bash infra/azure/deploy_llm.sh
#
# Cost: a GPU instance bills every hour it exists. `bash infra/azure/teardown.sh llm-only` removes it.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${RG:?run: source infra/azure/config.env}"

az extension add -n ml -y --upgrade >/dev/null
az group create -n "$RG" -l "$LOCATION" -o none

echo "▶ Azure ML workspace $AML_WORKSPACE ($AML_LOCATION)"
az ml workspace show -n "$AML_WORKSPACE" -g "$RG" -o none 2>/dev/null \
  || az ml workspace create -n "$AML_WORKSPACE" -g "$RG" -l "$AML_LOCATION" -o none

echo "▶ Endpoint $AML_ENDPOINT"
az ml online-endpoint show -n "$AML_ENDPOINT" -g "$RG" -w "$AML_WORKSPACE" -o none 2>/dev/null \
  || az ml online-endpoint create -f "$HERE/aml/endpoint.yml" --name "$AML_ENDPOINT" -g "$RG" -w "$AML_WORKSPACE" -o none

echo "▶ Deployment $AML_DEPLOYMENT: $AML_MODEL on $AML_SKU (15–30 min)"
if az ml online-deployment show -n "$AML_DEPLOYMENT" -e "$AML_ENDPOINT" -g "$RG" -w "$AML_WORKSPACE" -o none 2>/dev/null; then
  az ml online-deployment update -f "$HERE/aml/deployment.yml" -n "$AML_DEPLOYMENT" --endpoint-name "$AML_ENDPOINT" \
    -g "$RG" -w "$AML_WORKSPACE" --set model="$AML_MODEL" -o none
else
  az ml online-deployment create -f "$HERE/aml/deployment.yml" -n "$AML_DEPLOYMENT" --endpoint-name "$AML_ENDPOINT" \
    -g "$RG" -w "$AML_WORKSPACE" --set instance_type="$AML_SKU" model="$AML_MODEL" --all-traffic -o none
fi

SCORING_URI=$(az ml online-endpoint show -n "$AML_ENDPOINT" -g "$RG" -w "$AML_WORKSPACE" --query scoring_uri -o tsv)
KEY=$(az ml online-endpoint get-credentials -n "$AML_ENDPOINT" -g "$RG" -w "$AML_WORKSPACE" --query primaryKey -o tsv)
BASE="$(echo "$SCORING_URI" | sed -E 's#^(https://[^/]+).*#\1#')/v1"
H=(-H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -H "azureml-model-deployment: $AML_DEPLOYMENT")

echo "▶ Discovering the served model name"
MODEL=$(curl -sS "$BASE/models" "${H[@]}" | python3 -c 'import sys,json
try: print(json.load(sys.stdin)["data"][0]["id"])
except Exception: print("")')
echo "  model id: ${MODEL:-<none reported — requests will omit the model field>}"

echo "▶ Test prompt"
curl -sS "$BASE/chat/completions" "${H[@]}" \
  -d "{\"model\":\"$MODEL\",\"messages\":[{\"role\":\"user\",\"content\":\"In one sentence: what is a policy deductible?\"}],\"max_tokens\":300,\"reasoning_effort\":\"low\"}" \
  | python3 -c 'import sys,json; d=json.load(sys.stdin); print("  →", d.get("choices",[{}])[0].get("message",{}).get("content") or d)'

echo "▶ Checking native tool-calling support"
STATUS=$(curl -sS -o /tmp/toolcheck.json -w '%{http_code}' "$BASE/chat/completions" "${H[@]}" -d "{\"model\":\"$MODEL\",\"max_tokens\":200,
  \"messages\":[{\"role\":\"user\",\"content\":\"What policies do I have?\"}],
  \"tools\":[{\"type\":\"function\",\"function\":{\"name\":\"list_my_policies\",\"description\":\"List policies\",\"parameters\":{\"type\":\"object\",\"properties\":{}}}}],
  \"tool_choice\":\"auto\"}")
if [ "$STATUS" = "200" ]; then TOOL_MODE=auto; echo "  native tool calling: supported"; else TOOL_MODE=prompted; echo "  native tool calling: NOT supported (HTTP $STATUS) → agent will use prompted tool mode"; fi

cat > "$HERE/.llm.env" <<EOF
LLM_PROVIDER=openai
LLM_BASE_URL=$BASE
LLM_API_KEY=$KEY
LLM_MODEL=$MODEL
LLM_AZUREML_DEPLOYMENT=$AML_DEPLOYMENT
LLM_REASONING_EFFORT=low
LLM_TOOL_MODE=$TOOL_MODE
LLM_TIMEOUT_S=120
AGENT_MAX_OUTPUT_TOKENS=2500
EOF
chmod 600 "$HERE/.llm.env"
echo
echo "✔ gpt-oss-20b ready at $BASE"
echo "  Agent settings written to infra/azure/.llm.env (contains the endpoint key — never commit it)."
echo "  Local dev against Azure: cat infra/azure/.llm.env >> .env && make up"
