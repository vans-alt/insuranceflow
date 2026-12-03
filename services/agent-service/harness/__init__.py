"""Agent = Model + Harness.

The model (Claude) supplies reasoning. Everything else lives here:

  context.py     — what the model sees (context engineering)
  tools.py       — what the model can do (role-scoped tool registry → microservices)
  guardrails.py  — what the model must not do / see (input, output, PII, injection)
  memory.py      — what the model remembers (sessions, summaries, pending actions, audit)
  loop.py        — how it all runs (agent loop, budgets, human-in-the-loop, tracing)
"""
