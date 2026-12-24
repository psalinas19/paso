"""The provider boundary (SPEC 12.3, D8).

The interface is "give me the steps in this image, conforming to this schema",
not "call the API". Anything provider-specific -- structured outputs, tool use,
whatever a future SDK calls it -- lives inside the adapter, so swapping models
or vendors does not touch recognition, verification or the CLIs.
"""

from __future__ import annotations

import hashlib
from collections.abc import Iterator
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Protocol, runtime_checkable

from app.schemas import ImageMeta, Step, Usage


@dataclass(frozen=True)
class PreparedImage:
    """An image already resized and encoded, ready to send."""

    data: bytes
    media_type: str
    width: int
    height: int
    source_path: str | None = None

    @property
    def sha256(self) -> str:
        return hashlib.sha256(self.data).hexdigest()

    def to_meta(self) -> ImageMeta:
        return ImageMeta(
            sha256=self.sha256,
            media_type=self.media_type,
            width=self.width,
            height=self.height,
            bytes_sent=len(self.data),
            source_path=self.source_path,
        )


@dataclass(frozen=True)
class PromptSpec:
    """A prompt plus its identity.

    `version` is the hash of the file, not a hand-maintained string, so a prompt
    edit can never go untracked in the eval history (SPEC 12.3).
    """

    text: str
    version: str
    path: str | None = None
    #: Recognition only: the prompt also asks where each step is.
    positions: bool = False

    def extended(self, path: Path) -> PromptSpec:
        """This prompt with another file after it. A version of its own, so a
        run with the extension is never confused with one without it."""
        extra = path.read_text(encoding="utf-8")
        raw = f"{self.version}|{extra}".encode()
        return replace(self, text=self.text + extra, version=hashlib.sha256(raw).hexdigest()[:12])

    @classmethod
    def from_file(cls, path: Path, **substitutions: str) -> PromptSpec:
        """Load a prompt and fill in its {placeholders}.

        Plain replacement rather than str.format, because a prompt is prose that
        may well end up containing a literal brace -- a LaTeX snippet, a code
        example -- and format() would raise on it.

        The version hashes the file *before* substitution, so it identifies the
        prompt itself; the subject is recorded separately.
        """
        raw = path.read_text(encoding="utf-8")
        version = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]
        text = raw
        for key, value in substitutions.items():
            text = text.replace("{" + key + "}", value)
        return cls(text=text, version=version, path=str(path))


@dataclass
class ProviderResult:
    steps: list[Step]
    usage: Usage
    warnings: list[str] = field(default_factory=list)


@dataclass
class HintDraft:
    """The model's side of a hint, before our code decides what it may claim."""

    step_id: str | None
    error_type: str | None
    hint: str
    usage: Usage
    #: Which of the subject's topics the mistake belongs to, for the error bank.
    topic: str | None = None


@dataclass(frozen=True)
class ChatTurn:
    """One message of the conversation about a review."""

    role: str  # "user" or "assistant"
    content: str
    #: A new selection of the page, attached to this question (SPEC 6.5).
    image: PreparedImage | None = None


@dataclass
class ExplanationDraft:
    """The model's side of a level-2 explanation."""

    overview: str
    notes: list[tuple[str, str]]  # (step id, comment)
    suspect_step_id: str | None
    corrected_latex: str | None
    corrected_sympy: str | None
    next_step: str
    takeaway: str
    usage: Usage


@dataclass
class SolutionDraft:
    """The model's worked solution, before our verifier has looked at it."""

    goal: str
    method: str
    steps: list[Step]
    whys: dict[str, str]  # step id -> why this step
    answer: str
    check: str
    usage: Usage


@dataclass
class ExerciseDraft:
    """One practice exercise as the model wrote it, before the verifier saw its answer."""

    slot: int
    statement: str
    #: The statement's data and the model's final result, as steps the verifier can run.
    data: list[Step]
    answer: Step


@dataclass
class PracticeDraft:
    exercises: list[ExerciseDraft]
    usage: Usage


class ProviderError(RuntimeError):
    """The provider could not produce a usable result."""


@runtime_checkable
class LLMProvider(Protocol):
    name: str
    model: str

    def extract_steps(
        self,
        image: PreparedImage,
        system_prompt: PromptSpec,
        instruction: str,
    ) -> ProviderResult:
        """Read the image and return the steps written in it."""
        ...

    def restructure_step(self, system_prompt: PromptSpec, instruction: str) -> ProviderResult:
        """Put one step the student retyped into the structured form. Text only.

        Returns exactly one step.
        """
        ...

    def write_hint(
        self,
        system_prompt: PromptSpec,
        instruction: str,
        image: PreparedImage | None,
    ) -> HintDraft:
        """Write a level-1 hint for an already transcribed and verified development."""
        ...

    def explain(
        self,
        system_prompt: PromptSpec,
        instruction: str,
        image: PreparedImage | None,
    ) -> ExplanationDraft:
        """Explain an already transcribed and verified development, step by step."""
        ...

    def solve(
        self,
        system_prompt: PromptSpec,
        instruction: str,
        image: PreparedImage | None,
    ) -> SolutionDraft:
        """Solve the problem on the page as structured steps our verifier can check."""
        ...

    def write_exercises(self, system_prompt: PromptSpec, instruction: str) -> PracticeDraft:
        """Write practice exercises aimed at the mistakes listed in the instruction."""
        ...

    def chat(
        self,
        system_prompt: PromptSpec,
        context: str,
        turns: list[ChatTurn],
        image: PreparedImage | None,
    ) -> Iterator[str | Usage]:
        """Answer the last turn, as it is written: pieces of text as they are
        produced, and after the last piece one `Usage` with what the call cost.

        `context` is the state of the exercise; it changes between questions, so
        it travels apart from the prompt, which does not.
        """
        ...
