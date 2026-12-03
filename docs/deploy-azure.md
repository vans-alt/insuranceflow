# Deploying InsureFlow to Azure (with gpt-oss-20b + Blob Storage)

```
                     Internet (HTTPS)
                           │
              ┌────────────▼─────────────┐      Azure ML managed online endpoint (GPU)
              │  Azure VM (Ubuntu 24.04) │      gpt-oss-20b  ← azureml://registries/azureml-openai-oss/
              │  Caddy :443 (Let's Encrypt)     │            models/gpt-oss-20b/versions/11
              │   └ frontend (nginx) → api-gateway ─▶ 11 services ──── agent-service ──▶ /v1/chat/completions
              │  RabbitMQ · Postgres · MySQL · Mongo · Redis · Cassandra · Neo4j · Qdrant  (private network)
              └────────────┬─────────────┘
                           │ document-service only
                 Azure Storage account ─ container `insureflow-documents` (private, soft delete + versioning)
```

The platform runs as the same `docker-compose.yml` you use locally, plus `infra/azure/docker-compose.azure.yml`.
That overlay publishes only Caddy, points document-service at the real storage account, and turns Azurite off.
Running everything on one VM is the fastest route to a working, HTTPS-protected deployment of all 7 database engines.
See "Going further" for the managed-services path.

## Prerequisites
- Azure CLI (`az login`) and a subscription where you can create resources.
- **GPU quota for Azure ML** in the region you choose for the model (portal → Azure Machine Learning → Quotas).
  gpt-oss-20b needs about 16 GB of GPU memory: A10 (`Standard_NV36ads_A10_v5`), A100 (`Standard_NC24ads_A100_v4`) or H100.
- A bash shell: Linux, macOS, WSL, Git Bash, or **Azure Cloud Shell** (upload the repo zip and unzip it there).

## 1. Configure
```bash
cd insurance-platform
# edit SUFFIX (makes names unique), LOCATION, AML_LOCATION, AML_SKU
nano infra/azure/config.env
source infra/azure/config.env
```

## 2. Deploy the model (gpt-oss-20b on Azure ML)
```bash
make deploy-llm          # = bash infra/azure/deploy_llm.sh   (15–30 min the first time)
```
This creates the workspace, a key-auth endpoint, and a deployment of
`azureml://registries/azureml-openai-oss/models/gpt-oss-20b/versions/11` on `$AML_SKU`. It then:
- discovers the served model name (`GET <endpoint>/v1/models`) and sends a test prompt,
- **checks whether the endpoint supports native tool calling**: if it doesn't, the agent uses prompted tool calls
  (`LLM_TOOL_MODE=prompted`). With either mode the harness enforces the same role scoping, validation and confirmation.
- writes everything the agent needs to `infra/azure/.llm.env` (contains the key, so it's git-ignored).

The script uses these commands, if you'd rather run them by hand:
```bash
az ml online-endpoint create -f infra/azure/aml/endpoint.yml --name $AML_ENDPOINT -g $RG -w $AML_WORKSPACE
az ml online-deployment create -f infra/azure/aml/deployment.yml --endpoint-name $AML_ENDPOINT -g $RG -w $AML_WORKSPACE \
  --set instance_type=$AML_SKU model=$AML_MODEL --all-traffic
az ml online-endpoint show -n $AML_ENDPOINT -g $RG -w $AML_WORKSPACE --query scoring_uri -o tsv
az ml online-endpoint get-credentials -n $AML_ENDPOINT -g $RG -w $AML_WORKSPACE --query primaryKey -o tsv
```

**Try it locally first (optional):** `cat infra/azure/.llm.env >> .env && make up`. Your laptop stack now uses gpt-oss on Azure.

## 2b. Alternative: an Azure OpenAI model (e.g. gpt-4.1-nano) instead of gpt-oss
Azure OpenAI models run on Microsoft-managed capacity: no GPU SKU or GPU quota, you pay per token.
1. Foundry portal → create an **Azure OpenAI / Foundry resource** (any region that offers the model and the deployment
   type you need — it doesn't have to match the resource group's region).
2. **Deployments → Deploy model → gpt-4.1-nano (2025-04-14)** → deployment type (Global / Data Zone / Standard) → name `gpt-41-nano`.
3. **Keys and Endpoint** → copy the endpoint and Key 1.
4. In `.env`: `LLM_PROVIDER=openai`, `LLM_BASE_URL=https://<resource>.openai.azure.com/openai/v1`, `LLM_API_KEY=<key>`,
   `LLM_MODEL=gpt-41-nano`, `LLM_TOOL_MODE=native`, and leave `LLM_AZUREML_DEPLOYMENT` and `LLM_REASONING_EFFORT` empty.
   The agent adds the `api-key` header automatically for `*.openai.azure.com` endpoints.
Note: Microsoft lists gpt-4.1 / 4.1-mini / 4.1-nano (2025-04-14) as deprecated, retiring 2027-04-14 — switching to a newer
model later is just a new deployment + `LLM_MODEL` change.

## 3. Deploy the platform
```bash
make deploy-azure        # = bash infra/azure/deploy_vm.sh   (~10 min the first time)
```
1. Creates a **storage account** (ZRS, TLS 1.2, no public blob access, 30-day soft delete, blob versioning) and the
   `insureflow-documents` container.
2. Creates an **Ubuntu VM** with Docker (cloud-init), opens 80/443, and limits SSH to your current IP.
3. Generates secrets once (`infra/azure/.secrets.env`: JWT secret, DB passwords, admin password).
4. Uploads the code, writes `.env` on the VM (secrets + LLM settings + storage connection string + `SITE_ADDRESS`),
   and runs `docker compose -f docker-compose.yml -f infra/azure/docker-compose.azure.yml up -d --build`.

It prints `https://<label>.<region>.cloudapp.azure.com` and the admin login. Caddy obtains the TLS certificate on first visit.

## 4. Verify
```bash
API=https://<fqdn>/api ADMIN_PASSWORD=<printed> AGENT_SMOKE=1 bash scripts/smoke-test.sh
```
This runs register → buy → pay → **schedule PDF in Blob** → download → claim → approve → **decision letter PDF** → payout,
then asks Ira a question answered from the customer's own schedule. In the portal you'll see the blobs under
`customers/<userId>/policies/…` and `wordings/<PRODUCT>/v1.pdf`.

## Day-2
| Task | Command |
|---|---|
| Ship a code change | `make deploy-azure` (re-syncs code, rebuilds changed images, restarts) |
| Logs | `ssh azureuser@<ip> 'cd insureflow && docker compose logs -f document-service agent-service'` |
| Re-index RAG (e.g. new embedding model) | `POST /api/agent/knowledge/reindex` as admin |
| Edit a product wording | change `services/document-service/content/wordings/<CODE>.md` → deploy → it's re-rendered as v+1 and re-indexed |
| Pause the GPU (largest cost) | `make azure-teardown-llm` → later `make deploy-llm` |
| Pause the VM | `bash infra/azure/teardown.sh vm-stop` |
| Delete everything | `bash infra/azure/teardown.sh all` |

## Troubleshooting
- **Deployment fails with a quota or SKU error:** request quota, or try another SKU/region:
  `AML_SKU=Standard_NV36ads_A10_v5 AML_LOCATION=swedencentral make deploy-llm`.
- **Agent says it can't reach the model:** `ssh azureuser@<ip> 'cd insureflow && docker compose exec agent-service python -c "import urllib.request as u; print(u.urlopen(\"http://localhost:8000/health\").read().decode())"'`
  shows `llm_configured` and `tool_mode`. Raise `LLM_TIMEOUT_S` if the GPU is cold.
- **Answers cut off:** reasoning tokens count against `AGENT_MAX_OUTPUT_TOKENS`. Keep `LLM_REASONING_EFFORT=low`, or raise the limit.
- **No schedule PDF:** `docker compose logs document-service`. It needs `policy.activated`, so the policy must be paid first.
- **Certificate not issued:** ports 80/443 must be open and `SITE_ADDRESS` must equal the VM's DNS name.

## Security notes
- Only Caddy is exposed. Databases, RabbitMQ, the gateway and admin UIs are on the private Docker network.
- The storage container is private. PDFs are served only via `GET /api/documents/:id/download` after an ownership check.
- The endpoint key, storage connection string and secrets live in `.env` on the VM (mode 600) and in git-ignored local files.
  Next step: Azure Key Vault plus a managed identity. document-service already supports `AZURE_STORAGE_ACCOUNT_URL` with
  `DefaultAzureCredential` (grant *Storage Blob Data Contributor*).
- The internal DB user passwords in `infra/postgres/init.sql` / compose are dev defaults on a private network. Rotate them
  before storing real customer data.

## Going further: managed services
| Component | Managed option on Azure |
|---|---|
| Stateless services | Azure Container Apps or AKS (images from Azure Container Registry) |
| PostgreSQL (auth, payment, document) | Azure Database for PostgreSQL Flexible Server |
| MySQL (policy) | Azure Database for MySQL Flexible Server |
| MongoDB (customer, notification) | Azure Cosmos DB for MongoDB (vCore) |
| Redis (quotes) | Azure Cache for Redis / Azure Managed Redis |
| Cassandra (claims) | Azure Managed Instance for Apache Cassandra |
| Neo4j (fraud) | Neo4j AuraDB (Azure Marketplace) or AKS StatefulSet |
| Qdrant (agent) | Qdrant Cloud on Azure, or AKS |
| RabbitMQ | AKS (RabbitMQ operator) or CloudAMQP; Azure Service Bus would need an EventBus adapter |
| Secrets | Azure Key Vault + managed identities |
Each service reads its connection string from env, so moving one engine is a config change plus a data migration.
