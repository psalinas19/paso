"""Comparing models on saved reviews: what counts as worse, and what it may cost."""

from __future__ import annotations

import pytest
from PIL import Image
from sqlmodel import Session

from app import case as case_cli
from app import compare
from app.config import Settings
from app.db import Check, dump_steps, make_engine, migrate
from app.llm.base import ProviderError, ProviderResult
from app.schemas import RecognitionResult, Usage
from app.schemas import StepKind as K
from app.schemas import StepRelation as R
from app.subjects.loader import load_subject
from tests.conftest import mkstep, run


def page(last: str):
    return [
        mkstep("s1", "Eq(2*x + 4, 10)", K.EQUATION, R.GIVEN),
        mkstep("s2", "Eq(2*x, 6)", K.EQUATION, R.EQUIVALENT, ("s1",)),
        mkstep("s3", last, K.EQUATION, R.EQUIVALENT, ("s2",)),
    ]


class Reader:
    """A model that reads every page the same way, or cannot."""

    name = "fake"

    def __init__(self, model: str, last: str | None) -> None:
        self.model, self.last, self.calls = model, last, 0

    def extract_steps(self, image, system_prompt, instruction):
        self.calls += 1
        if self.last is None:
            raise ProviderError("saturado")
        usage = Usage(
            endpoint="recognize",
            model=self.model,
            input_tokens=1,
            output_tokens=1,
            cost_usd=0.002,
            latency_ms=3000,
        )
        return ProviderResult(steps=page(self.last), usage=usage)


@pytest.fixture
def server(tmp_path, monkeypatch):
    """Two saved reviews, a right one and one with a mistake, and three models."""
    settings = Settings(
        anthropic_api_key="x",
        app_token="t",
        data_dir=tmp_path / "data",
        anthropic_model="claude-sonnet-5-5",
    )
    images = settings.data_dir / "images"
    images.mkdir(parents=True)
    migrate(settings.resolved_database_url)
    subject = load_subject("general")
    with Session(make_engine(settings.resolved_database_url)) as db:
        for name, last in (("a" * 32, "Eq(x, 3)"), ("b" * 32, "Eq(x, 4)")):
            Image.new("RGB", (60, 30), "white").save(images / f"{name}.png")
            read = RecognitionResult(
                subject="general",
                steps=page(last),
                model="m",
                prompt_version="p",
            )
            db.add(
                Check(
                    id=name,
                    subject="general",
                    # As a Windows server stores it.
                    image_path=f"C:\\write\\images\\{name}.png",
                    steps_json=read.model_dump_json(),
                    corrected_steps_json=dump_steps(page(last)),
                    verification_json=run(subject, page(last)).model_dump_json(),
                    model="m",
                    prompt_version="p",
                )
            )
        db.commit()
    readers = {
        "claude-sonnet-5-5": Reader("claude-sonnet-5-5", "Eq(x, 3)"),
        "claude-haiku-5-5": Reader("claude-haiku-5-5", "Eq(x, 4)"),
        "claude-opus-5-5": Reader("claude-opus-5-5", None),
    }
    monkeypatch.setattr(case_cli, "get_settings", lambda: settings)
    monkeypatch.setattr(compare, "get_settings", lambda: settings)
    monkeypatch.setattr(compare, "build_provider", lambda s, effort: readers[s.anthropic_model])
    return readers


def test_it_tells_a_false_error_from_a_missed_one(server, monkeypatch):
    seen = {}
    monkeypatch.setattr(compare, "render", lambda console, tallies: seen.update(tallies))

    assert compare.main(["--yes", "--models", *server]) == 0

    good, cheap, down = (seen[model] for model in server)
    assert (good.accused, good.missed) == ([], ["b" * 8])
    assert (cheap.accused, cheap.missed) == (["a" * 8], [])
    assert (good.same, good.steps) == (cheap.same, cheap.steps) == (5, 6)
    assert good.cost_usd == pytest.approx(0.004)
    assert down.reviews == 0 and len(down.failed) == 2


def test_nothing_is_spent_without_a_yes(server, monkeypatch, capsys):
    monkeypatch.setattr("builtins.input", lambda _: "n")

    assert compare.main([]) == 0

    assert "No se gastó nada" in capsys.readouterr().out
    assert all(reader.calls == 0 for reader in server.values())


def test_a_model_without_a_price_is_refused_before_asking(server, capsys):
    assert compare.main(["--models", "some-model"]) == 2
    assert "some-model" in capsys.readouterr().out
    assert compare.most_it_can_cost(["claude-haiku-5-5"], 15) < 0.1
