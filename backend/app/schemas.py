"""Core contracts shared by recognition, verification and the eval harness.

These models are the stable boundary of the project. Everything else -- the CLIs
today, the FastAPI endpoints from phase 2 on -- is a thin wrapper over functions
that take and return these types. See docs/decisions/0001-fase0-scope.md.
"""

from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# Bumped whenever a stored shape changes incompatibly (SPEC 12.2).
SCHEMA_VERSION = 1

# Below this, the UI highlights the step and asks for confirmation (SPEC 6.2).
LOW_CONFIDENCE_THRESHOLD = 0.7


class StepKind(StrEnum):
    """Structural form of what is written, nothing else.

    Deliberately excludes "derivative"/"integral": those are operations inside a
    step, detected from the expression tree. See ADR 0003.
    """

    EXPRESSION = "expression"
    EQUATION = "equation"
    SYSTEM = "system"
    ODE = "ode"
    NUMERIC_ITERATION = "numeric_iteration"
    TEXT = "text"
    DIAGRAM = "diagram"


class StepRelation(StrEnum):
    """How a step relates to the ones it comes from -- picks the check to run.

    Declared by recognition rather than assumed, because "compare with the
    previous step" is wrong for givens, initial conditions, sibling KCL
    equations and numeric iterations. See ADR 0003.
    """

    GIVEN = "given"
    EQUIVALENT = "equivalent"
    SUBSTITUTION = "substitution"
    SPECIALIZATION = "specialization"
    ASSERTION = "assertion"
    RESULT = "result"


#: Relations that legitimately stand on their own, with no parent step.
ROOTLESS_RELATIONS = frozenset({StepRelation.GIVEN, StepRelation.ASSERTION})


class VerificationStatus(StrEnum):
    """The three states of SPEC 2.4. `depends_on_error` is a separate field,
    not a fourth state."""

    CORRECT = "correct"
    ERROR = "error"
    UNVERIFIABLE = "unverifiable"


class StepBox(BaseModel):
    """Where a step is in the image, in proportions of it (0 to 1). Roughly: the
    notebook snaps it to the strokes that fall inside."""

    model_config = ConfigDict(extra="forbid")

    x0: float
    y0: float
    x1: float
    y1: float

    @property
    def is_sound(self) -> bool:
        return 0 <= self.x0 < self.x1 <= 1 and 0 <= self.y0 < self.y1 <= 1


class Step(BaseModel):
    """One transcribed step of a handwritten development."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(description="Stable within one recognition, e.g. 's1'.")
    latex: str = Field(description="KaTeX-compatible, as written on paper.")
    sympy: str | None = Field(
        default=None,
        description="Parseable in the dialect of ADR 0002, or null when the step "
        "has no symbolic content (text, diagram, illegible).",
    )
    kind: StepKind
    relation: StepRelation
    derives_from: list[str] = Field(default_factory=list)
    confidence: float = Field(ge=0.0, le=1.0)
    legible: bool = Field(
        default=True,
        description="False when the handwriting could not be read. The model marks "
        "it illegible instead of inventing content (SPEC 6.2).",
    )
    notes: str | None = None
    #: Only when positions were asked for (RECOGNITION_POSITIONS) and the model gave one.
    box: StepBox | None = None

    @field_validator("derives_from")
    @classmethod
    def _dedupe(cls, v: list[str]) -> list[str]:
        return list(dict.fromkeys(v))

    @property
    def is_low_confidence(self) -> bool:
        return self.confidence < LOW_CONFIDENCE_THRESHOLD

    @property
    def is_symbolic(self) -> bool:
        """Whether this step can even be checked symbolically."""
        return bool(self.sympy) and self.legible


class ImageMeta(BaseModel):
    """What was actually sent to the model -- feeds the latency/cost budget (D5)."""

    model_config = ConfigDict(extra="forbid")

    sha256: str
    media_type: str
    width: int
    height: int
    bytes_sent: int
    source_path: str | None = None


class Usage(BaseModel):
    """One paid call. Persisted as JSONL in phase 0, as UsageLog from phase 2."""

    model_config = ConfigDict(extra="forbid")

    endpoint: str
    model: str
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd: float = 0.0
    latency_ms: int = 0
    cache_hit: bool = False


class RecognitionResult(BaseModel):
    """Output of /recognize (SPEC 6.2), plus provenance for SPEC 12.3."""

    model_config = ConfigDict(extra="forbid")

    schema_version: int = SCHEMA_VERSION
    subject: str
    steps: list[Step] = Field(default_factory=list)
    image: ImageMeta | None = None
    model: str = ""
    prompt_version: str = Field(
        default="",
        description="Hash of the prompt file, so a prompt edit is never silently "
        "untracked (SPEC 12.3, D8).",
    )
    warnings: list[str] = Field(
        default_factory=list,
        description="Repairs applied to the model's output, e.g. a dangling "
        "derives_from reference. Surfaced in the eval report.",
    )
    usage: Usage | None = None

    @model_validator(mode="after")
    def _check_step_ids_unique(self) -> RecognitionResult:
        seen = [s.id for s in self.steps]
        if len(seen) != len(set(seen)):
            raise ValueError("step ids must be unique within a recognition")
        return self

    def by_id(self) -> dict[str, Step]:
        return {s.id: s for s in self.steps}

    @property
    def has_low_confidence(self) -> bool:
        return any(s.is_low_confidence for s in self.steps)


class StepVerification(BaseModel):
    """Result of checking one step (SPEC 6.3)."""

    model_config = ConfigDict(extra="forbid")

    step_id: str
    status: VerificationStatus
    detail: str = Field(description="Shown to the user, in Spanish.")
    method_used: str = Field(description="Which strategy ran, for debugging and eval.")
    depends_on_error: str | None = Field(
        default=None,
        description="Id of an upstream erroneous step this one is consistent with. "
        "Keeps a single error from painting the rest of the page red (ADR 0003).",
    )
    duration_ms: int = 0


class VerificationResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: int = SCHEMA_VERSION
    subject: str
    steps: list[StepVerification] = Field(default_factory=list)

    def by_id(self) -> dict[str, StepVerification]:
        return {s.step_id: s for s in self.steps}

    @property
    def first_error(self) -> StepVerification | None:
        return next((s for s in self.steps if s.status is VerificationStatus.ERROR), None)

    def count(self, status: VerificationStatus) -> int:
        return sum(1 for s in self.steps if s.status is status)


class HintBasis(StrEnum):
    """What stands behind the step a hint points at (SPEC 9.4)."""

    #: The symbolic verifier proved the step does not follow.
    VERIFIED = "verified"
    #: Only the model thinks so, about a step the verifier could not check.
    MODEL_OPINION = "model_opinion"
    #: Nothing to point at.
    NONE = "none"


class Hint(BaseModel):
    """Level-1 help (SPEC 2.5): which step fails and a nudge, never the answer.

    The two sources are kept in separate fields so the UI can never blur them:
    `verified` is written by our code from the verifier's result; `hint` and
    the error classification are the model's words.
    """

    model_config = ConfigDict(extra="forbid")

    schema_version: int = SCHEMA_VERSION
    step_id: str | None = None
    basis: HintBasis
    verified: str = Field(description="What was established symbolically. Spanish, ours.")
    hint: str = Field(default="", description="The model's nudge. Empty when there is none.")
    error_type: str | None = Field(
        default=None, description="Id from the subject's taxonomy, proposed by the model."
    )
    error_label: str | None = None
    topic: str | None = Field(
        default=None, description="Tag from the subject's topics, proposed by the model."
    )
    model: str = ""
    prompt_version: str = ""


class StepNote(BaseModel):
    """The model's comment on one step: why it holds, or what went wrong in it."""

    model_config = ConfigDict(extra="forbid")

    step_id: str
    note: str


class CorrectedStep(BaseModel):
    """How the failing step should have read, according to the model.

    Only ever shown after our verifier has looked at it: `verified` says
    whether it proved the correction follows from the steps before.
    """

    model_config = ConfigDict(extra="forbid")

    step_id: str
    latex: str
    sympy: str | None = None
    verified: bool
    detail: str = ""


class Explanation(BaseModel):
    """Level-2 help (SPEC 2.5, 6.4): why each step holds, where it went wrong
    and how that step should read. Everything here is the model's words except
    `failing_step_id`/`basis` and `corrected.verified`, which are ours."""

    model_config = ConfigDict(extra="forbid")

    schema_version: int = SCHEMA_VERSION
    overview: str = Field(description="What kind of problem this is and which method applies.")
    notes: list[StepNote] = Field(default_factory=list)
    failing_step_id: str | None = None
    basis: HintBasis = HintBasis.NONE
    corrected: CorrectedStep | None = None
    #: The model proposed a correction and the verifier proved it wrong, so it is not shown.
    correction_rejected: bool = False
    next_step: str = ""
    takeaway: str = ""
    model: str = ""
    prompt_version: str = ""


class PracticeExercise(BaseModel):
    """One practice exercise (SPEC 6.6), aimed at a mistake from the error bank."""

    model_config = ConfigDict(extra="forbid")

    statement: str
    #: The mistake it goes after: an id from the subject's taxonomy, or null
    #: when the entries it was built from were never classified.
    error_type: str | None = None
    error_label: str | None = None
    topic: str | None = None
    #: The model's final result. Only ever shown when `answer_checked` is true.
    answer_latex: str = ""
    #: Our verifier proved the result from the statement's data.
    answer_checked: bool = False


class SolutionStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    step: Step
    why: str = ""
    #: What our verifier said about this step of the model's solution.
    status: VerificationStatus
    detail: str = ""
    #: True for the problem data taken from the student's page.
    given: bool = False


class Solution(BaseModel):
    """Level-3 help (SPEC 6.4): the worked solution, always run through the verifier."""

    model_config = ConfigDict(extra="forbid")

    schema_version: int = SCHEMA_VERSION
    goal: str
    method: str
    steps: list[SolutionStep] = Field(default_factory=list)
    answer: str = ""
    check: str = ""
    #: Every symbolic step of the model was proved and none is wrong.
    verified: bool
    checked_steps: int = 0
    unchecked_steps: int = 0
    wrong_steps: int = 0
    #: 2 when the first attempt failed verification and the model was asked to fix it.
    attempts: int = 1
    model: str = ""
    prompt_version: str = ""
