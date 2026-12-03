#!/usr/bin/env bash
# Stop paying.
#   bash infra/azure/teardown.sh llm-only   # delete only the GPU endpoint (the expensive part); re-create with deploy_llm.sh
#   bash infra/azure/teardown.sh vm-stop    # deallocate the VM (disks + data kept, compute billing stops)
#   bash infra/azure/teardown.sh all        # delete the whole resource group: VM, data, PDFs, endpoint
set -euo pipefail
: "${RG:?run: source infra/azure/config.env}"
case "${1:-}" in
  llm-only) az ml online-endpoint delete -n "$AML_ENDPOINT" -g "$RG" -w "$AML_WORKSPACE" --yes ;;
  vm-stop)  az vm deallocate -n "$VM_NAME" -g "$RG" ;;
  all)      read -r -p "Delete resource group $RG and ALL data? Type the name to confirm: " ans
            [ "$ans" = "$RG" ] && az group delete -n "$RG" --yes --no-wait && echo "deleting $RG…" ;;
  *)        echo "usage: teardown.sh llm-only | vm-stop | all"; exit 1 ;;
esac
