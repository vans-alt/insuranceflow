#!/usr/bin/env bash
# PreToolUse hook — blocks edits to files Claude must never change.
# Exit code 2 = block the tool call; stderr is shown to Claude so it can adjust.
set -euo pipefail

input="$(cat)"
path="$(printf '%s' "$input" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("tool_input",{}).get("file_path",""))')"
name="$(basename "$path")"

case "$name" in
  .env|.env.local|.env.development|.env.production|.env.test)
    echo "BLOCKED: $path holds secrets. Edit .env.example instead and tell the user which variable to set." >&2
    exit 2 ;;
  package-lock.json|yarn.lock|pnpm-lock.yaml)
    echo "BLOCKED: lockfiles are generated. Change package.json and run npm install." >&2
    exit 2 ;;
esac

case "$path" in
  */infra/postgres/init.sql)
    echo "BLOCKED: init.sql only runs on an empty volume. Put schema changes in the service's migrate() instead." >&2
    exit 2 ;;
  */services/agent-service/harness/guardrails.py)
    echo "NOTICE: guardrails.py is security-critical — update tests/test_guardrails.py in the same change." >&2 ;;
esac
exit 0
