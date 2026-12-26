"""Anthropic adapter (ADR 0005).

Everything provider-specific is confined here: vision input, structured
outputs, prompt caching, token accounting. `recognition/` and `verification/`
never import anthropic.
"""

from __future__ import annotations

import base64
import time
from collections.abc import Iterator
from typing import Any

import anthropic
from pydantic import BaseModel

from app.llm.base import (
    ChatTurn,
    ExerciseDraft,
    ExplanationDraft,
    HintDraft,
    LLMProvider,
    PracticeDraft,
    PreparedImage,
    PromptSpec,
    ProviderError,
    ProviderResult,
    SolutionDraft,
)
from app.llm.schema import (
    ExplanationPayload,
    HintPayload,
    PositionedPayload,
    PracticePayload,
    RecognitionPayload,
    RecognizedStep,
    SolutionPayload,
)
from app.llm.usage import estimate_cost
from app.schemas import Step, StepRelation, Usage

#: Generous enough for a full page of steps; the output is JSON, not prose. The
#: model's own thinking counts against it too, so the short calls keep the same cap.
MAX_OUTPUT_TOKENS = 8000


def _reason(exc: anthropic.APIStatusError) -> str:
    """Why Anthropic refused, for the student. What they can fix is said as the
    thing to do; anything else keeps Anthropic's own words, to be reported."""
    body = exc.body if isinstance(exc.body, dict) else {}
    error = body.get("error")
    said = str(error.get("message") or "") if isinstance(error, dict) else ""
    said = said or exc.message
    if exc.status_code == 401:
        return (
            "Anthropic rechazó la clave. Revisa ANTHROPIC_API_KEY en el .env del "
            "servidor y vuelve a arrancarlo."
        )
    if "credit balance" in said.lower():
        return (
            "Tu cuenta de Anthropic no tiene saldo. Agrégalo en "
            "console.anthropic.com, sección Billing, y vuelve a intentarlo."
        )
    if exc.status_code == 429:
        return "Anthropic pide esperar: demasiadas peticiones seguidas. Intenta en un minuto."
    if exc.status_code == 529:
        return "Anthropic está saturado en este momento. Intenta en unos minutos."
    return f"Anthropic respondió {exc.status_code}: {said}"


class AnthropicProvider(LLMProvider):
    name = "anthropic"

    def __init__(
        self,
        model: str,
        api_key: str | None = None,
        client: anthropic.Anthropic | None = None,
        # The SDK sends a timed-out request again, and the first one is paid for
        # all the same: better to wait. The notebook waits a little longer still.
        timeout: float = 600.0,
        effort: str | None = None,
        chat_model: str | None = None,
    ) -> None:
        self.model = model
        #: A cheaper model for conversation, when configured (SPEC 4).
        self.chat_model = chat_model or model
        #: None leaves the request as it always was, so the API default applies.
        self._effort = effort
        # A bare Anthropic() also resolves an `ant auth login` profile, so an
        # unset ANTHROPIC_API_KEY does not necessarily mean no credentials.
        self._client = client or anthropic.Anthropic(
            **({"api_key": api_key} if api_key else {}),
            timeout=timeout,
        )

    def extract_steps(
        self,
        image: PreparedImage,
        system_prompt: PromptSpec,
        instruction: str,
    ) -> ProviderResult:
        payload, usage = self._parse(
            system_prompt,
            [self._image_block(image), {"type": "text", "text": instruction}],
            PositionedPayload if system_prompt.positions else RecognitionPayload,
            endpoint="recognize",
        )
        return ProviderResult(steps=[step.to_step() for step in payload.steps], usage=usage)

    def restructure_step(self, system_prompt: PromptSpec, instruction: str) -> ProviderResult:
        payload, usage = self._parse(
            system_prompt,
            [{"type": "text", "text": instruction}],
            RecognizedStep,
            endpoint="correct",
        )
        return ProviderResult(steps=[payload.to_step()], usage=usage)

    def write_hint(
        self,
        system_prompt: PromptSpec,
        instruction: str,
        image: PreparedImage | None,
    ) -> HintDraft:
        payload, usage = self._parse(
            system_prompt, self._content(instruction, image), HintPayload, endpoint="hint"
        )
        return HintDraft(
            step_id=payload.step_id,
            error_type=payload.error_type,
            hint=payload.hint,
            usage=usage,
            topic=payload.topic,
        )

    def explain(
        self,
        system_prompt: PromptSpec,
        instruction: str,
        image: PreparedImage | None,
    ) -> ExplanationDraft:
        payload, usage = self._parse(
            system_prompt, self._content(instruction, image), ExplanationPayload, "explain"
        )
        return ExplanationDraft(
            overview=payload.overview,
            notes=[(n.step_id, n.note) for n in payload.notes],
            suspect_step_id=payload.suspect_step_id,
            corrected_latex=payload.corrected_latex,
            corrected_sympy=payload.corrected_sympy,
            next_step=payload.next_step,
            takeaway=payload.takeaway,
            usage=usage,
        )

    def solve(
        self,
        system_prompt: PromptSpec,
        instruction: str,
        image: PreparedImage | None,
    ) -> SolutionDraft:
        payload, usage = self._parse(
            system_prompt, self._content(instruction, image), SolutionPayload, "solve"
        )
        return SolutionDraft(
            goal=payload.goal,
            method=payload.method,
            steps=[
                Step(
                    id=s.id,
                    latex=s.latex,
                    sympy=s.sympy,
                    kind=s.kind,
                    relation=s.relation,
                    derives_from=s.derives_from,
                    confidence=1.0,
                )
                for s in payload.steps
            ],
            whys={s.id: s.why for s in payload.steps},
            answer=payload.answer,
            check=payload.check,
            usage=usage,
        )

    def write_exercises(self, system_prompt: PromptSpec, instruction: str) -> PracticeDraft:
        payload, usage = self._parse(
            system_prompt, self._content(instruction, None), PracticePayload, "practice"
        )
        exercises = []
        for item in payload.exercises:
            data = [
                Step(
                    id=f"g{number}",
                    latex=datum.latex,
                    sympy=datum.sympy,
                    kind=datum.kind,
                    relation=StepRelation.GIVEN,
                    confidence=1.0,
                )
                for number, datum in enumerate(item.data, start=1)
            ]
            answer = Step(
                id="r1",
                latex=item.answer_latex,
                sympy=item.answer_sympy,
                kind=item.answer_kind,
                relation=StepRelation.RESULT,
                derives_from=[d.id for d in data],
                confidence=1.0,
            )
            exercises.append(
                ExerciseDraft(slot=item.slot, statement=item.statement, data=data, answer=answer)
            )
        return PracticeDraft(exercises=exercises, usage=usage)

    def chat(
        self,
        system_prompt: PromptSpec,
        context: str,
        turns: list[ChatTurn],
        image: PreparedImage | None,
    ) -> Iterator[str | Usage]:
        started = time.perf_counter()
        messages: list[dict[str, Any]] = []
        for index, turn in enumerate(turns):
            content: list[dict[str, Any]] = [{"type": "text", "text": turn.content}]
            if turn.image is not None:
                content.insert(0, self._image_block(turn.image))
            if index == 0 and image is not None:
                content.insert(0, self._image_block(image))  # what the student wrote
            messages.append({"role": turn.role, "content": content})

        try:
            with self._client.messages.stream(
                model=self.chat_model,
                max_tokens=MAX_OUTPUT_TOKENS,
                system=[
                    # The rules do not change between questions and are cached;
                    # the state of the exercise does, and comes after.
                    {
                        "type": "text",
                        "text": system_prompt.text,
                        "cache_control": {"type": "ephemeral"},
                    },
                    {"type": "text", "text": context},
                ],
                messages=messages,
                **({"output_config": {"effort": self._effort}} if self._effort else {}),
            ) as stream:
                yield from stream.text_stream
                final = stream.get_final_message()
        except anthropic.APIStatusError as exc:
            raise ProviderError(_reason(exc)) from exc
        except anthropic.APIConnectionError as exc:
            raise ProviderError(f"No se pudo conectar con el API: {exc}") from exc

        if final.stop_reason == "refusal":
            raise ProviderError("El modelo declinó responder a esta pregunta.")
        if final.stop_reason == "max_tokens":
            yield "\n\n(La respuesta se cortó por longitud. Pídeme que continúe.)"
        latency_ms = int((time.perf_counter() - started) * 1000)
        yield self._usage_of(final, latency_ms, "chat", self.chat_model)

    # --- internals --------------------------------------------------------

    def _content(self, instruction: str, image: PreparedImage | None) -> list[dict[str, Any]]:
        content: list[dict[str, Any]] = [{"type": "text", "text": instruction}]
        if image is not None:
            content.insert(0, self._image_block(image))
        return content

    @staticmethod
    def _image_block(image: PreparedImage) -> dict[str, Any]:
        return {
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": image.media_type,
                "data": base64.standard_b64encode(image.data).decode(),
            },
        }

    def _parse[T: BaseModel](
        self,
        system_prompt: PromptSpec,
        content: list[dict[str, Any]],
        output_format: type[T],
        endpoint: str,
    ) -> tuple[T, Usage]:
        """One structured-output call (ADR 0005), shared by every method."""
        started = time.perf_counter()

        try:
            response = self._client.messages.parse(
                model=self.model,
                max_tokens=MAX_OUTPUT_TOKENS,
                system=[
                    {
                        "type": "text",
                        "text": system_prompt.text,
                        # The system prompt and the subject's notes are identical
                        # across every call of the same kind for a subject, so
                        # caching them takes a real bite out of the per-call cost
                        # and latency (D4, D5).
                        "cache_control": {"type": "ephemeral"},
                    }
                ],
                messages=[{"role": "user", "content": content}],
                output_format=output_format,
                # parse() merges the output format into this, so both travel together.
                **({"output_config": {"effort": self._effort}} if self._effort else {}),
            )
        except anthropic.APIStatusError as exc:
            raise ProviderError(_reason(exc)) from exc
        except anthropic.APIConnectionError as exc:
            raise ProviderError(f"No se pudo conectar con el API: {exc}") from exc
        except ValueError as exc:  # pydantic's and json's: the output did not fit the schema
            raise ProviderError("El modelo devolvió una respuesta mal formada. Repite.") from exc

        latency_ms = int((time.perf_counter() - started) * 1000)

        # Check why generation stopped before trusting the content.
        if response.stop_reason == "max_tokens":
            raise ProviderError(
                "La respuesta se truncó por max_tokens. Selecciona una región más "
                "pequeña o sube MAX_OUTPUT_TOKENS."
            )
        if response.stop_reason == "refusal":
            raise ProviderError("El modelo declinó procesar esta solicitud.")

        payload = response.parsed_output
        if payload is None:
            raise ProviderError("El modelo no devolvió una respuesta utilizable.")

        return payload, self._usage_of(response, latency_ms, endpoint)

    def _usage_of(
        self, response: object, latency_ms: int, endpoint: str, model: str | None = None
    ) -> Usage:
        model = model or self.model
        raw = getattr(response, "usage", None)
        input_tokens = int(getattr(raw, "input_tokens", 0) or 0)
        output_tokens = int(getattr(raw, "output_tokens", 0) or 0)
        cache_write = int(getattr(raw, "cache_creation_input_tokens", 0) or 0)
        cache_read = int(getattr(raw, "cache_read_input_tokens", 0) or 0)

        return Usage(
            endpoint=endpoint,
            model=model,
            # Cached tokens are still input tokens; keeping them in the total
            # makes the usage log comparable across cache hits and misses.
            input_tokens=input_tokens + cache_write + cache_read,
            output_tokens=output_tokens,
            cost_usd=estimate_cost(
                model,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                cache_write_tokens=cache_write,
                cache_read_tokens=cache_read,
            ),
            latency_ms=latency_ms,
        )
