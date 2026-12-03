"""The OpenAI-compatible adapter (Groq, Ollama, …) must be a drop-in for the Anthropic client."""
import json

import httpx
import pytest
from conftest import CLIENT

from harness.llm import LLMError, OpenAICompatClient, from_openai, to_openai_messages


def test_translates_tool_round_trip_to_openai_shape():
    msgs = to_openai_messages("SYS", [
        {"role": "user", "content": "list my policies"},
        {"role": "assistant", "content": [{"type": "text", "text": "Checking."}, {"type": "tool_use", "id": "t1", "name": "list_my_policies", "input": {}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": "[]", "is_error": False}]},
    ])
    assert msgs[0] == {"role": "system", "content": "SYS"}
    assert msgs[2]["tool_calls"][0]["function"] == {"name": "list_my_policies", "arguments": "{}"}
    assert msgs[3] == {"role": "tool", "tool_call_id": "t1", "content": "[]"}


def test_parses_openai_tool_call_into_anthropic_blocks():
    r = from_openai({"choices": [{"finish_reason": "tool_calls", "message": {"content": None, "tool_calls": [
        {"id": "c1", "type": "function", "function": {"name": "get_claim", "arguments": '{"id": "c9"}'}}]}}],
        "usage": {"prompt_tokens": 50, "completion_tokens": 5}})
    assert r.stop_reason == "tool_use"
    assert r.content[0].name == "get_claim" and r.content[0].input == {"id": "c9"}
    assert r.usage.input_tokens == 50


def test_malformed_arguments_become_validation_errors_not_crashes():
    r = from_openai({"choices": [{"message": {"tool_calls": [{"id": "c1", "function": {"name": "get_claim", "arguments": "{oops"}}]}}]})
    assert r.content[0].input == {"_unparseable_arguments": "{oops"}


async def test_retries_on_rate_limit_then_succeeds(monkeypatch):
    calls = {"n": 0}

    def handler(req: httpx.Request):
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(429, headers={"retry-after": "0"}, json={"error": "rate limited"})
        assert req.url.path == "/openai/v1/chat/completions"
        assert req.headers["authorization"] == "Bearer gsk_test"
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": "hi"}}]})

    c = OpenAICompatClient("https://api.groq.com/openai/v1", "gsk_test", transport=httpx.MockTransport(handler))
    r = await c.messages.create(model="m", max_tokens=10, messages=[{"role": "user", "content": "x"}])
    assert r.content[0].text == "hi" and calls["n"] == 2


async def test_non_retryable_error_raises():
    c = OpenAICompatClient("http://x/v1", "k", transport=httpx.MockTransport(lambda r: httpx.Response(401, text="bad key")))
    with pytest.raises(LLMError):
        await c.messages.create(model="m", max_tokens=10, messages=[{"role": "user", "content": "x"}])


async def test_full_harness_turn_through_adapter(make_harness, gw_recorder):
    """Whole agent loop on an OpenAI-compatible model: tool call → gateway → final answer."""
    replies = iter([
        {"choices": [{"finish_reason": "tool_calls", "message": {"content": None, "tool_calls": [
            {"id": "c1", "type": "function", "function": {"name": "list_my_policies", "arguments": "{}"}}]}}]},
        {"choices": [{"finish_reason": "stop", "message": {"content": "You have one active health policy."}}]},
    ])
    seen = []

    def handler(req):
        seen.append(json.loads(req.content))
        return httpx.Response(200, json=next(replies))

    h, _ = make_harness([])
    h.client = OpenAICompatClient("http://groq/openai/v1", "k", transport=httpx.MockTransport(handler))
    r = await h.run(CLIENT, None, "what policies do I have?")
    assert r.reply == "You have one active health policy."
    assert gw_recorder.calls == [("GET", "/api/policies", "Bearer client-token")]
    assert all(t["function"]["name"] != "decide_claim" for t in seen[0]["tools"])  # role scoping still applies
    assert seen[1]["messages"][-1]["role"] == "tool"


async def test_rate_limited_model_degrades_gracefully(make_harness):
    h, _ = make_harness([])
    h.client = OpenAICompatClient("http://x/v1", "k", max_retries=0, transport=httpx.MockTransport(lambda r: httpx.Response(429, text="slow down")))
    r = await h.run(CLIENT, None, "hello")
    assert "try again" in r.reply


# ───────────────────── gpt-oss-20b on Azure ML (vLLM, OpenAI-compatible) ─────────────────────
async def test_azureml_headers_reasoning_effort_and_empty_model():
    seen = {}

    def handler(req: httpx.Request):
        seen["headers"], seen["body"] = req.headers, json.loads(req.content)
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": "ok", "reasoning_content": "thinking…"}}]})

    c = OpenAICompatClient("https://ep.eastus2.inference.ml.azure.com/v1", "aml-key", transport=httpx.MockTransport(handler),
                           extra_headers={"azureml-model-deployment": "gptoss20b"}, reasoning_effort="low")
    r = await c.messages.create(model="", max_tokens=10, messages=[{"role": "user", "content": "x"}])
    assert r.content[0].text == "ok"
    assert seen["headers"]["azureml-model-deployment"] == "gptoss20b" and seen["headers"]["authorization"] == "Bearer aml-key"
    assert seen["body"]["reasoning_effort"] == "low" and "model" not in seen["body"]


async def test_reasoning_budget_exhaustion_gives_a_readable_reply():
    r = from_openai({"choices": [{"finish_reason": "length", "message": {"content": None, "reasoning_content": "…"}}]})
    assert r.content and "ran out of room" in r.content[0].text


async def test_auto_mode_falls_back_to_prompted_tools(make_harness, gw_recorder):
    """Endpoint without server-side tool calling: the harness still works through prompted tool calls."""
    bodies = []
    replies = iter([
        httpx.Response(400, json={"error": {"message": '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set'}}),
        httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": 'Let me check.\n```tool_call\n{"name": "list_my_policies", "arguments": {}}\n```'}}]}),
        httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": "You have one active health policy."}}]}),
    ])

    def handler(req):
        bodies.append(json.loads(req.content))
        return next(replies)

    h, _ = make_harness([])
    h.client = OpenAICompatClient("http://aml/v1", "k", transport=httpx.MockTransport(handler), tool_mode="auto")
    r = await h.run(CLIENT, None, "what policies do I have?")
    assert r.reply == "You have one active health policy."
    assert h.client.tool_mode == "prompted"
    assert gw_recorder.calls == [("GET", "/api/policies", "Bearer client-token")]
    assert "tools" not in bodies[1] and "<tool_protocol>" in bodies[1]["messages"][0]["content"]
    assert "decide_claim" not in bodies[1]["messages"][0]["content"]  # role scoping holds in prompted mode too
    assert "<tool_result" in bodies[2]["messages"][-1]["content"]


def test_prompted_parser_ignores_unknown_tools_and_bad_json():
    from harness.llm import parse_prompted

    msg = lambda c: {"choices": [{"finish_reason": "stop", "message": {"content": c}}]}
    assert parse_prompted(msg('```tool_call\n{"name": "decide_claim", "arguments": {}}\n```'), {"get_claim"}).stop_reason == "end_turn"
    assert parse_prompted(msg("```tool_call\n{oops}\n```"), {"get_claim"}).stop_reason == "end_turn"
    r = parse_prompted(msg('{"name": "get_claim", "arguments": {"id": "c1"}}'), {"get_claim"})
    assert r.stop_reason == "tool_use" and r.content[0].input == {"id": "c1"}


def test_azure_openai_gpt41_gets_api_key_header_and_no_azureml_header():
    from app.main import llm_extra_headers

    h = llm_extra_headers("https://insureflow-aoai.openai.azure.com/openai/v1", "aoai-key", "")
    assert h["api-key"] == "aoai-key"
    assert "azureml-model-deployment" not in {k for k, v in h.items() if v}
    assert "api-key" not in llm_extra_headers("https://ep.eastus2.inference.ml.azure.com/v1", "k", "gptoss20b")


async def test_gpt41_request_shape_native_tools_no_reasoning_effort():
    seen = {}

    def handler(req: httpx.Request):
        seen["url"], seen["headers"], seen["body"] = str(req.url), req.headers, json.loads(req.content)
        return httpx.Response(200, json={"choices": [{"finish_reason": "tool_calls", "message": {"content": None, "tool_calls": [
            {"id": "call_1", "type": "function", "function": {"name": "list_my_policies", "arguments": "{}"}}]}}]})

    c = OpenAICompatClient("https://insureflow-aoai.openai.azure.com/openai/v1", "aoai-key", transport=httpx.MockTransport(handler),
                           extra_headers={"api-key": "aoai-key"}, tool_mode="native")
    r = await c.messages.create(model="gpt-41", max_tokens=100, messages=[{"role": "user", "content": "policies?"}],
                                tools=[{"name": "list_my_policies", "description": "d", "input_schema": {"type": "object", "properties": {}}}])
    assert seen["url"] == "https://insureflow-aoai.openai.azure.com/openai/v1/chat/completions"
    assert seen["headers"]["api-key"] == "aoai-key" and seen["body"]["model"] == "gpt-41"
    assert "reasoning_effort" not in seen["body"] and seen["body"]["tools"][0]["function"]["name"] == "list_my_policies"
    assert r.stop_reason == "tool_use" and r.content[0].name == "list_my_policies"


def test_deepseek_style_content_is_normalised_to_plain_text():
    from harness.llm import content_text

    assert content_text([{"type": "text", "text": "Hello "}, {"type": "reasoning", "text": "secret"}, {"type": "text", "text": "there"}]) == "Hello there"
    assert content_text("<think>internal chain of thought</think>A deductible is the part you pay.") == "A deductible is the part you pay."
    assert content_text("<think>never closed") == ""
    assert content_text(None) == ""
    r = from_openai({"choices": [{"finish_reason": "stop", "message": {"content": [{"type": "text", "text": "ok"}]}}]})
    assert r.content[0].text == "ok"
