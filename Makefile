.PHONY: up down logs ps test test-node test-agent smoke evals clean install deploy-llm deploy-azure azure-teardown-llm

up:            ## Build and start everything
	docker compose up --build -d

down:          ## Stop everything
	docker compose down

clean:         ## Stop and delete all data volumes
	docker compose down -v

logs:          ## Tail logs (make logs s=claims-service)
	docker compose logs -f $(s)

ps:
	docker compose ps

install:       ## Install deps locally for tests
	cd libs/common && npm install
	for s in quote-service fraud-service document-service claims-service; do (cd services/$$s && npm install); done
	cd services/agent-service && pip install -r requirements.txt

test: test-node test-agent

test-node:     ## Pure-function unit tests (no DB required)
	cd services/quote-service && node --test tests/*.test.js
	cd services/fraud-service && node --test tests/*.test.js
	cd services/document-service && node --test tests/*.test.js
	cd services/claims-service && node --test tests/*.test.js

test-agent:    ## Harness unit tests (fake model, no network)
	cd services/agent-service && EMBEDDINGS_PROVIDER=hash python -m pytest -q

smoke:         ## End-to-end happy path against a running stack
	./scripts/smoke-test.sh

evals:         ## Agent behaviour evals against the real model
	cd services/agent-service && python -m evals.run_evals

# ── Azure (see docs/deploy-azure.md). Run `source infra/azure/config.env` in your shell first.
deploy-llm:    ## gpt-oss-20b → Azure ML managed online endpoint; writes infra/azure/.llm.env
	bash infra/azure/deploy_llm.sh

deploy-azure:  ## Blob Storage + VM running the whole stack behind HTTPS (re-run to update)
	bash infra/azure/deploy_vm.sh

azure-teardown-llm: ## delete the GPU endpoint (stops the biggest cost)
	bash infra/azure/teardown.sh llm-only
