#!/usr/bin/env bash
# PostToolUse hook — fast feedback loop: syntax-check whatever Claude just edited, and run
# the unit tests of pure-function modules. Exit 2 surfaces the error to Claude immediately.
set -uo pipefail

input="$(cat)"
path="$(printf '%s' "$input" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("tool_input",{}).get("file_path",""))')"
[ -f "$path" ] || exit 0
root="${CLAUDE_PROJECT_DIR:-$(pwd)}"

fail() { printf '%s\n' "$1" >&2; exit 2; }

case "$path" in
  *.js|*.cjs) out=$(node --check "$path" 2>&1) || fail "Syntax error in $path: $out" ;;
  *.py)       out=$(python3 -m py_compile "$path" 2>&1) || fail "Syntax error in $path: $out" ;;
  *.json)     python3 -m json.tool "$path" >/dev/null 2>&1 || fail "Invalid JSON in $path" ;;
esac

case "$path" in
  */quote-service/src/premium.js|*/quote-service/src/products.js)
    (cd "$root/services/quote-service" && node --test tests/*.test.js >/dev/null 2>&1) || fail "quote-service unit tests fail after editing $path — run: cd services/quote-service && node --test tests/*.test.js" ;;
  */fraud-service/src/rules.js)
    (cd "$root/services/fraud-service" && node --test tests/*.test.js >/dev/null 2>&1) || fail "fraud-service unit tests fail after editing $path" ;;
  */document-service/src/model.js|*/document-service/src/render.js|*/document-service/content/wordings/*.md)
    (cd "$root/services/document-service" && node --test tests/*.test.js >/dev/null 2>&1) || fail "document-service unit tests fail after editing $path — run: cd services/document-service && npm test" ;;
  */agent-service/harness/*.py|*/agent-service/rag/*.py)
    (cd "$root/services/agent-service" && EMBEDDINGS_PROVIDER=hash python3 -m pytest -q >/dev/null 2>&1) || fail "agent harness tests fail after editing $path — run: make test-agent" ;;
esac
exit 0
