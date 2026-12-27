"""Models of other companies: what is asked, what is accepted and what it cost."""

from __future__ import annotations

import json

import httpx
import pytest

from app import cli_common
from app.cli_common import MissingApiKeyError, build_provider, prices_of
from app.config import Settings
from app.llm.anthropic_provider import AnthropicProvider
from app.llm.base import ChatTurn, PreparedImage, PromptSpec, ProviderError
from app.llm.openrouter import Offer, OpenRouterProvider, catalog, plain_schema
from app.llm.schema import (
    ExplanationPayload,
    HintPayload,
    PositionedPayload,
    PracticePayload,
    RecognitionPayload,
    RecognizedStep,
    SolutionPayload,
)
from app.llm.usage import ModelPrice, UnknownModelPriceError
from app.schemas import Usage

PROMPT = PromptSpec(text="system text", version="v1")
IMAGE = PreparedImage(data=b"png", media_type="image/png", width=1, height=1)
HINT = {"step_id": "s3", "error_type": "sign", "topic": None, "hint": "Revisa el signo."}
USAGE = {"prompt_tokens": 900, "completion_tokens": 80, "cost": 0.00013}


def answer(text, finish="stop", usage=USAGE):
    choice = {"message": {"content": text}, "finish_reason": finish}
    return httpx.Response(200, json={"choices": [choice], "usage": usage})


def provider_with(response, **options):
    sent = []

    def reply(request):
        sent.append(request)
        return response

    client = httpx.Client(transport=httpx.MockTransport(reply))
    return OpenRouterProvider("a/model", "key", client=client, **options), sent


def test_it_asks_for_the_schema_and_records_what_was_charged():
    provider, sent = provider_with(answer(json.dumps(HINT)), effort="high")
    draft = provider.write_hint(PROMPT, "the instruction", IMAGE)

    assert (draft.step_id, draft.hint) == ("s3", "Revisa el signo.")
    assert (draft.usage.cost_usd, draft.usage.input_tokens) == (0.00013, 900)
    assert draft.usage.model == "a/model" and draft.usage.endpoint == "hint"
    request = json.loads(sent[0].content)
    assert sent[0].headers["authorization"] == "Bearer key"
    assert request["reasoning"] == {"effort": "high"}
    assert request["provider"] == {"require_parameters": True}
    assert request["response_format"]["json_schema"]["strict"] is True
    assert request["messages"][0] == {"role": "system", "content": "system text"}
    blocks = request["messages"][1]["content"]
    assert blocks[0]["image_url"]["url"] == "data:image/png;base64,cG5n"
    assert blocks[1] == {"type": "text", "text": "the instruction"}


def test_an_answer_wrapped_in_a_code_block_is_read_all_the_same():
    provider, _ = provider_with(answer(f"```json\n{json.dumps(HINT)}\n```"))
    assert provider.write_hint(PROMPT, "x", None).step_id == "s3"


@pytest.mark.parametrize(
    ("response", "said"),
    [
        (httpx.Response(401, json={"error": {"message": "no"}}), "rechazó la clave"),
        (httpx.Response(402, json={"error": {"message": "no"}}), "no tiene saldo"),
        (httpx.Response(429, json={"error": {"message": "no"}}), "Intenta en un minuto"),
        (httpx.Response(404, json={"error": {"message": "No endpoints"}}), "404: No endpoints"),
        (httpx.Response(200, json={"error": {"message": "upstream"}}), "upstream"),
        (httpx.Response(502, text="<html>"), "502"),
        (answer("", finish="length"), "truncó"),
        (answer("", finish="content_filter"), "declinó"),
        (answer('{"hint": 3}'), "mal formada"),
        (answer(""), "mal formada"),
        # Without the price the spending limit would stop counting.
        (answer(json.dumps(HINT), usage=None), "cuánto cobró"),
    ],
)
def test_what_goes_wrong_is_explained(response, said):
    provider, _ = provider_with(response)
    with pytest.raises(ProviderError, match=said):
        provider.write_hint(PROMPT, "x", None)


@pytest.mark.parametrize(
    "shape",
    [
        ExplanationPayload,
        HintPayload,
        PositionedPayload,
        PracticePayload,
        RecognitionPayload,
        RecognizedStep,
        SolutionPayload,
    ],
)
def test_every_schema_is_one_a_strict_vendor_accepts(shape):
    def look(node):
        if isinstance(node, list):
            for item in node:
                look(item)
        if not isinstance(node, dict):
            return
        assert not {"$ref", "$defs", "minimum", "maximum"} & set(node)
        if node.get("type") == "object":
            assert node["additionalProperties"] is False
            assert set(node["required"]) == set(node["properties"])
        for value in node.values():
            look(value)

    look(plain_schema(shape))


def stream(*pieces):
    lines = [": OPENROUTER PROCESSING", ""]
    lines += [f"data: {json.dumps(p)}\n" for p in pieces] + ["data: [DONE]", ""]
    return httpx.Response(200, text="\n".join(lines))


def piece(text, finish=None):
    return {"choices": [{"delta": {"content": text}, "finish_reason": finish}]}


def test_chat_streams_text_then_reports_its_cost():
    provider, sent = provider_with(
        stream(piece("Hola, "), piece("mira.", "stop"), {"choices": [], "usage": USAGE}),
        chat_model="a/small",
    )
    turns = [ChatTurn("user", "¿por qué?"), ChatTurn("assistant", "así"), ChatTurn("user", "¿y?")]
    out = list(provider.chat(PROMPT, "estado", turns, IMAGE))

    assert out[:2] == ["Hola, ", "mira."]
    assert isinstance(out[2], Usage) and (out[2].model, out[2].cost_usd) == ("a/small", 0.00013)
    request = json.loads(sent[0].content)
    assert request["model"] == "a/small" and request["stream"] is True
    assert request["messages"][0]["content"] == "system text\n\nestado"
    assert [b["type"] for b in request["messages"][1]["content"]] == ["image_url", "text"]
    assert request["messages"][2] == {"role": "assistant", "content": "así"}


def test_a_chat_that_breaks_or_is_cut_says_so():
    turns = [ChatTurn("user", "a")]
    provider, _ = provider_with(stream(piece("a medias", "length"), {"usage": USAGE}))
    assert "se cortó" in list(provider.chat(PROMPT, "", turns, None))[1]
    for broken in (
        stream(piece("a"), {"error": {"message": "upstream"}}),
        httpx.Response(402, json={"error": {"message": "no"}}),
    ):
        provider, _ = provider_with(broken)
        with pytest.raises(ProviderError):
            list(provider.chat(PROMPT, "", turns, None))


def test_the_catalog_gives_prices_per_million():
    listed = {
        "data": [
            {
                "id": "a/model",
                "pricing": {"prompt": "0.0000001", "completion": "0.0000005"},
                "architecture": {"input_modalities": ["text", "image"]},
            }
        ]
    }
    client = httpx.Client(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=listed))
    )
    offer = catalog(client)["a/model"]
    assert offer.sees_images
    assert offer.price.input_per_mtok == pytest.approx(0.1)
    assert offer.price.output_per_mtok == pytest.approx(0.5)


def test_an_unknown_model_is_refused_with_the_names_that_exist(monkeypatch):
    monkeypatch.setattr(cli_common, "catalog", lambda: {"a/new": Offer(ModelPrice(1, 2), True)})
    assert prices_of(["a/new", "claude-haiku-5-5"])["a/new"].output_per_mtok == 2
    with pytest.raises(UnknownModelPriceError, match="a/new"):
        prices_of(["a/old"])


def test_the_name_decides_who_answers():
    def settings(**options):
        return Settings(_env_file=None, **{"anthropic_api_key": "k", **options})

    assert isinstance(build_provider(settings()), AnthropicProvider)
    other = settings(anthropic_model="a/model", openrouter_api_key="k", anthropic_api_key="")
    assert isinstance(build_provider(other), OpenRouterProvider)
    with pytest.raises(MissingApiKeyError, match="OPENROUTER_API_KEY"):
        build_provider(settings(anthropic_model="a/model"))
    with pytest.raises(MissingApiKeyError, match="los dos"):
        build_provider(settings(anthropic_model_chat="a/model"))
    # The privacy notice names Anthropic: with accounts, nobody else gets the pages.
    with pytest.raises(MissingApiKeyError, match="aviso de privacidad"):
        build_provider(other.model_copy(update={"accounts_enabled": True}))
