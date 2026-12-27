"""Models from other companies, all through OpenRouter: one account, one key.

It exists so that which model Write uses is decided by a measurement and not by
which SDK happens to be installed (SPEC 12.3). A model is one of these when its
name has a slash, `company/model`, which is how OpenRouter names them.

Vendors differ in how strictly they follow a schema, so the answer is always
validated here, and `require_parameters` leaves out the ones that would ignore it.
"""

from __future__ import annotations

import base64
import json
import re
import time
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import httpx
from pydantic import BaseModel, ValidationError

from app.llm.base import ChatTurn, PreparedImage, PromptSpec, ProviderError
from app.llm.structured import MAX_OUTPUT_TOKENS, StructuredProvider
from app.llm.usage import ModelPrice
from app.schemas import Usage

BASE_URL = "https://openrouter.ai/api/v1"
#: Limits some vendors refuse in a strict schema. Pydantic checks them here anyway.
UNSUPPORTED = {"title", "minimum", "maximum", "default"}


def is_openrouter(model: str) -> bool:
    return "/" in model


@dataclass(frozen=True)
class Offer:
    price: ModelPrice
    sees_images: bool


def catalog(client: httpx.Client | None = None) -> dict[str, Offer]:
    """Every model on sale with today's list price. Needs no key and costs nothing."""
    client = client or httpx.Client(timeout=30)
    try:
        response = client.get(f"{BASE_URL}/models")
        response.raise_for_status()
        listed = response.json()["data"]
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        raise ProviderError(f"No se pudo leer la lista de precios de OpenRouter: {exc}") from exc
    offers = {}
    for item in listed:
        price = item.get("pricing") or {}
        offers[item["id"]] = Offer(
            ModelPrice(
                input_per_mtok=float(price.get("prompt") or 0) * 1e6,
                output_per_mtok=float(price.get("completion") or 0) * 1e6,
            ),
            "image" in ((item.get("architecture") or {}).get("input_modalities") or []),
        )
    return offers


def plain_schema(model: type[BaseModel]) -> dict[str, Any]:
    """The JSON schema with its references written out and nothing vendors refuse."""
    whole = model.model_json_schema()
    shared = whole.pop("$defs", {})

    def walk(node: Any) -> Any:
        if isinstance(node, list):
            return [walk(item) for item in node]
        if not isinstance(node, dict):
            return node
        if "$ref" in node:
            rest = {k: v for k, v in node.items() if k != "$ref"}
            return walk({**shared[node["$ref"].rsplit("/", 1)[-1]], **rest})
        return {
            # Under "properties" the keys are the app's own field names, not keywords.
            key: {name: walk(field) for name, field in value.items()}
            if key == "properties"
            else walk(value)
            for key, value in node.items()
            if key not in UNSUPPORTED
        }

    return walk(whole)


def _reason(status: int, body: Any) -> str:
    error = body.get("error") if isinstance(body, dict) else None
    said = str(error.get("message") or "") if isinstance(error, dict) else ""
    if status == 401:
        return "OpenRouter rechazó la clave. Revisa OPENROUTER_API_KEY en el .env del servidor."
    if status == 402:
        return "Tu cuenta de OpenRouter no tiene saldo. Agrégalo en openrouter.ai, sección Credits."
    if status == 429:
        return "El modelo pide esperar: demasiadas peticiones seguidas. Intenta en un minuto."
    return f"OpenRouter respondió {status}: {said or 'sin explicación'}"


class OpenRouterProvider(StructuredProvider):
    name = "openrouter"

    def __init__(
        self,
        model: str,
        api_key: str,
        effort: str | None = None,
        chat_model: str | None = None,
        client: httpx.Client | None = None,
    ) -> None:
        self.model = model
        self.chat_model = chat_model or model
        self._effort = effort
        self._headers = {"Authorization": f"Bearer {api_key}"}
        # As patient as the Anthropic adapter: a request sent twice is paid twice.
        self._client = client or httpx.Client(timeout=600)

    def ask[T: BaseModel](
        self,
        system_prompt: PromptSpec,
        instruction: str,
        image: PreparedImage | None,
        output_format: type[T],
        endpoint: str,
    ) -> tuple[T, Usage]:
        started = time.perf_counter()
        request = self._request(
            self.model,
            [
                {"role": "system", "content": system_prompt.text},
                {"role": "user", "content": self._content(instruction, image)},
            ],
        )
        request["response_format"] = {
            "type": "json_schema",
            "json_schema": {
                "name": output_format.__name__,
                "strict": True,
                "schema": plain_schema(output_format),
            },
        }
        request["provider"] = {"require_parameters": True}
        try:
            response = self._client.post(
                f"{BASE_URL}/chat/completions", json=request, headers=self._headers
            )
            body = response.json()
        except httpx.HTTPError as exc:
            raise ProviderError(f"No se pudo conectar con OpenRouter: {exc}") from exc
        except ValueError as exc:
            raise ProviderError(f"OpenRouter respondió {response.status_code} sin datos.") from exc
        # A vendor that fails half way comes back as a 200 with the error inside.
        if response.status_code != 200 or not body.get("choices"):
            raise ProviderError(_reason(response.status_code, body))

        choice = body["choices"][0]
        self._check_ending(choice.get("finish_reason"))
        text = (choice.get("message") or {}).get("content") or ""
        fenced = re.fullmatch(r"\s*```(?:json)?\s*(.*?)\s*```\s*", text, re.DOTALL)
        try:
            payload = output_format.model_validate_json(fenced[1] if fenced else text)
        except ValidationError as exc:
            raise ProviderError("El modelo devolvió una respuesta mal formada. Repite.") from exc
        return payload, self._usage_of(body.get("usage"), started, endpoint, self.model)

    def chat(
        self,
        system_prompt: PromptSpec,
        context: str,
        turns: list[ChatTurn],
        image: PreparedImage | None,
    ) -> Iterator[str | Usage]:
        started = time.perf_counter()
        messages: list[dict[str, Any]] = [
            {"role": "system", "content": f"{system_prompt.text}\n\n{context}"}
        ]
        for index, turn in enumerate(turns):
            if turn.role == "assistant":
                messages.append({"role": "assistant", "content": turn.content})
                continue
            content = self._content(turn.content, turn.image)
            if index == 0 and image is not None:
                content.insert(0, self._image_block(image))  # what the student wrote
            messages.append({"role": "user", "content": content})
        request = {**self._request(self.chat_model, messages), "stream": True}

        usage: dict[str, Any] | None = None
        ending = None
        try:
            with self._client.stream(
                "POST", f"{BASE_URL}/chat/completions", json=request, headers=self._headers
            ) as response:
                if response.status_code != 200:
                    response.read()
                    raise ProviderError(_reason(response.status_code, response.json()))
                for line in response.iter_lines():
                    # Lines starting with ":" only keep the connection open.
                    if not line.startswith("data:") or line.endswith("[DONE]"):
                        continue
                    piece = json.loads(line[5:])
                    if piece.get("error"):
                        raise ProviderError(_reason(response.status_code, piece))
                    usage = piece.get("usage") or usage
                    for choice in piece.get("choices") or []:
                        ending = choice.get("finish_reason") or ending
                        if text := (choice.get("delta") or {}).get("content"):
                            yield text
        except httpx.HTTPError as exc:
            raise ProviderError(f"No se pudo conectar con OpenRouter: {exc}") from exc
        except ValueError as exc:
            raise ProviderError("OpenRouter mandó una respuesta que no se entiende.") from exc

        if ending == "length":
            yield "\n\n(La respuesta se cortó por longitud. Pídeme que continúe.)"
        else:
            self._check_ending(ending)
        yield self._usage_of(usage, started, "chat", self.chat_model)

    # --- internals --------------------------------------------------------

    def _request(self, model: str, messages: list[dict[str, Any]]) -> dict[str, Any]:
        return {
            "model": model,
            "messages": messages,
            "max_tokens": MAX_OUTPUT_TOKENS,
            **({"reasoning": {"effort": self._effort}} if self._effort else {}),
        }

    def _content(self, text: str, image: PreparedImage | None) -> list[dict[str, Any]]:
        blocks = [self._image_block(image)] if image is not None else []
        return [*blocks, {"type": "text", "text": text}]

    @staticmethod
    def _image_block(image: PreparedImage) -> dict[str, Any]:
        data = base64.standard_b64encode(image.data).decode()
        return {"type": "image_url", "image_url": {"url": f"data:{image.media_type};base64,{data}"}}

    @staticmethod
    def _check_ending(reason: str | None) -> None:
        if reason == "length":
            raise ProviderError(
                "La respuesta se truncó por max_tokens. Selecciona una región más pequeña."
            )
        if reason == "content_filter":
            raise ProviderError("El modelo declinó procesar esta solicitud.")
        if reason == "error":
            raise ProviderError("El modelo falló a media respuesta. Repite.")

    @staticmethod
    def _usage_of(raw: dict[str, Any] | None, started: float, endpoint: str, model: str) -> Usage:
        # What was really charged, not an estimate. Without it the spending limit
        # would stop counting, so that is an error too (D4).
        if not raw or raw.get("cost") is None:
            raise ProviderError("OpenRouter no dijo cuánto cobró; no se puede llevar la cuenta.")
        return Usage(
            endpoint=endpoint,
            model=model,
            input_tokens=int(raw.get("prompt_tokens") or 0),
            output_tokens=int(raw.get("completion_tokens") or 0),
            cost_usd=float(raw["cost"]),
            latency_ms=int((time.perf_counter() - started) * 1000),
        )
