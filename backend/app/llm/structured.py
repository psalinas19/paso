"""What every provider does with an answer once it fits its schema (ADR 0005).

A vendor's adapter only has to know how to ask: `ask` for one structured answer
and `chat` for a streamed one. Turning those answers into the drafts the rest
of the app understands is the same for all of them, and lives here.
"""

from __future__ import annotations

from abc import abstractmethod

from pydantic import BaseModel

from app.llm.base import (
    ExerciseDraft,
    ExplanationDraft,
    HintDraft,
    LLMProvider,
    PracticeDraft,
    PreparedImage,
    PromptSpec,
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
from app.schemas import Step, StepRelation, Usage

#: Generous enough for a full page of steps; the output is JSON, not prose. The
#: model's own thinking counts against it too, so the short calls keep the same cap.
MAX_OUTPUT_TOKENS = 8000


class StructuredProvider(LLMProvider):
    @abstractmethod
    def ask[T: BaseModel](
        self,
        system_prompt: PromptSpec,
        instruction: str,
        image: PreparedImage | None,
        output_format: type[T],
        endpoint: str,
    ) -> tuple[T, Usage]:
        """One call whose answer fits `output_format`, or ProviderError."""

    def extract_steps(
        self,
        image: PreparedImage,
        system_prompt: PromptSpec,
        instruction: str,
    ) -> ProviderResult:
        shape = PositionedPayload if system_prompt.positions else RecognitionPayload
        payload, usage = self.ask(system_prompt, instruction, image, shape, "recognize")
        return ProviderResult(steps=[step.to_step() for step in payload.steps], usage=usage)

    def restructure_step(self, system_prompt: PromptSpec, instruction: str) -> ProviderResult:
        payload, usage = self.ask(system_prompt, instruction, None, RecognizedStep, "correct")
        return ProviderResult(steps=[payload.to_step()], usage=usage)

    def write_hint(
        self,
        system_prompt: PromptSpec,
        instruction: str,
        image: PreparedImage | None,
    ) -> HintDraft:
        payload, usage = self.ask(system_prompt, instruction, image, HintPayload, "hint")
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
        payload, usage = self.ask(system_prompt, instruction, image, ExplanationPayload, "explain")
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
        payload, usage = self.ask(system_prompt, instruction, image, SolutionPayload, "solve")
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
        payload, usage = self.ask(system_prompt, instruction, None, PracticePayload, "practice")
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
