---
description: Give the Ira agent a new capability (tool) safely
argument-hint: <what the agent should be able to do>
---

Goal: let the agent "$ARGUMENTS". Load the `agent-harness` skill first and follow its recipe.

Before writing code, answer in 3 lines:
- Which existing endpoint does this call? (If none, stop and propose the endpoint via the backend-service skill.)
- Which role(s) need it — narrowest possible?
- READ or WRITE? Anything that changes state is WRITE (human confirmation).

Then: args model + Tool entry in `harness/tools.py` → prompt guidance in `prompts/role_<role>.md` →
test in `tests/test_harness.py` → eval in `evals/cases.yaml` → `make test-agent`.
Refuse (and explain) if the capability moves money or touches another user's data.
