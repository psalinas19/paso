"""The server's copy of the notebooks (SPEC 5, 7: `/api/backup`).

The iPad writes; the server keeps. Each notebook is stored as the same
`.paso.json` the app exports, so a copy can be opened by hand, imported into
another install, or read by a future app.

Several devices may write the same notebook (ADR 0016). The server never merges:
each upload says which revision it was made from, and one made from an old
revision is refused with 409. The device then fetches, merges and tries again.

Two safeguards against a bad upload replacing a good copy: the previous
version is kept beside the new one, and the daily backup of the whole data
directory (app/backup.py) keeps older ones.
"""

# No "from __future__ import annotations": FastAPI resolves the endpoint
# annotations at runtime, and `Db` below is local to create_app().

import json
import os
import re
import threading
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any

from fastapi import Body, FastAPI, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlmodel import select

from app.db import NotebookBackup
from app.ownership import folder_for, owner_of, taken

#: A whole semester of dense notes is a few MB; this is room to spare.
MAX_NOTEBOOK_BYTES = 64 * 1024 * 1024
MAX_NAME_CHARS = 120
#: Ids are minted by the app with crypto.randomUUID(). Anything else never
#: reaches a file name.
NOTEBOOK_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


class BackupOut(BaseModel):
    id: str
    title: str
    subject_name: str
    semester_name: str
    pages: int
    strokes: int
    size_bytes: int
    rev: int
    updated_at: datetime


class BackupList(BaseModel):
    notebooks: list[BackupOut]


def describe(row: NotebookBackup) -> BackupOut:
    updated = row.updated_at
    return BackupOut(
        id=row.id,
        title=row.title,
        subject_name=row.subject_name,
        semester_name=row.semester_name,
        pages=row.pages,
        strokes=row.strokes,
        size_bytes=row.size_bytes,
        rev=row.rev,
        updated_at=updated if updated.tzinfo else updated.replace(tzinfo=UTC),
    )


def _name(value: Any) -> str:
    return str(value).strip()[:MAX_NAME_CHARS] if isinstance(value, str) else ""


def pages_of_copy(folder: Path, notebook_id: str) -> set[str]:
    """Ids of the pages in the server's copy of a notebook; 404 if there is none."""
    path = folder / f"{notebook_id}.paso.json"
    if not NOTEBOOK_ID.fullmatch(notebook_id) or not path.is_file():
        raise HTTPException(404, "Ese cuaderno no existe en el servidor.")
    pages = json.loads(path.read_text(encoding="utf-8"))["pages"]
    ids = (page.get("page", {}).get("id") for page in pages)
    return {page_id for page_id in ids if isinstance(page_id, str)}


def assets_of_copy(path: Path, folder: Path) -> list[Path]:
    """The pictures (imported pages, photos) of one notebook: no other one uses them."""
    try:
        pages = json.loads(path.read_text(encoding="utf-8"))["pages"]
        ids = {str(p["page"].get("asset_id") or "") for p in pages}
        for page in pages:
            for cell in page.get("cells") or []:
                ids.add(str((cell.get("picture") or {}).get("asset_id") or ""))
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return []
    return [f for i in ids if NOTEBOOK_ID.fullmatch(i) for f in folder.glob(f"{i}.*")]


def add_notebook_routes(
    app: FastAPI,
    Db,
    auth: list,
    base: Path,
    make_room: Callable[[str, int], None],
    erased: Callable[[str, list[str]], None],
) -> None:
    """Register the notebook backups. They live as files under `base`.

    `make_room` refuses what does not fit; `erased` hears which pictures were
    deleted, so the backups let go of them too when their time comes."""
    base.mkdir(parents=True, exist_ok=True)
    # One upload at a time: checking the revision and writing the file are one step.
    writing = threading.Lock()

    def path_of(db, notebook_id: str) -> Path:
        if not NOTEBOOK_ID.fullmatch(notebook_id):
            raise HTTPException(404, "Ese cuaderno no existe en el servidor.")
        return folder_for(base, owner_of(db)) / f"{notebook_id}.paso.json"

    @app.get("/api/notebooks", dependencies=auth)
    def list_notebooks(db: Db) -> BackupList:
        rows = db.exec(select(NotebookBackup).order_by(NotebookBackup.updated_at.desc())).all()
        return BackupList(notebooks=[describe(row) for row in rows])

    @app.put("/api/notebooks/{notebook_id}", dependencies=auth)
    def put_notebook(
        db: Db,
        notebook_id: str,
        export: Annotated[dict[str, Any], Body()],
        semester: str = "",
        base: int | None = None,
    ) -> BackupOut:
        """Keep this version of a notebook. `export` is the app's `.paso.json`;
        `base` is the revision it was made from, 0 for a notebook new to the server."""
        path = path_of(db, notebook_id)
        pages = export.get("pages")
        notebook = export.get("notebook")
        if export.get("format") != "paso-notebook" or not isinstance(pages, list):
            raise HTTPException(422, "Eso no es un respaldo de cuaderno de Write.")
        if not isinstance(notebook, dict) or notebook.get("id") != notebook_id:
            raise HTTPException(422, "El respaldo es de otro cuaderno.")
        if not all(isinstance(p, dict) and isinstance(p.get("strokes"), list) for p in pages):
            raise HTTPException(422, "El respaldo trae una página que no se puede leer.")
        with writing:
            return keep(db, notebook_id, path, export, notebook, pages, semester, base)

    def keep(db, notebook_id, path, export, notebook, pages, semester, base) -> BackupOut:
        row = db.get(NotebookBackup, notebook_id)
        if row is None and taken(db, NotebookBackup, notebook_id):
            raise HTTPException(404, "Ese cuaderno no existe en el servidor.")
        current = row.rev if row else 0
        if row and base is not None and base != current:
            raise HTTPException(409, "Otro dispositivo cambió este cuaderno. Hay que mezclar.")
        # Written inside the file too: whoever reads it knows which revision it is.
        export["rev"] = current + 1
        data = json.dumps(export, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(data) > MAX_NOTEBOOK_BYTES:
            raise HTTPException(413, "El cuaderno es demasiado grande para respaldarlo de una vez.")

        # The previous version is replaced by the current one, and that by this.
        previous = path.with_suffix(".prev")
        make_room(owner_of(db), len(data) - (previous.stat().st_size if previous.exists() else 0))

        # Written beside the old copy and swapped in, so a cut connection or a
        # full disk can never leave half a notebook where a whole one was.
        fresh = path.with_suffix(".tmp")
        fresh.write_bytes(data)
        if path.exists():
            os.replace(path, previous)
        os.replace(fresh, path)

        subject = export.get("subject")
        row = row or NotebookBackup(id=notebook_id, title="")
        row.rev = current + 1
        row.title = _name(notebook.get("title")) or "Cuaderno"
        row.subject_name = _name(subject.get("name")) if isinstance(subject, dict) else ""
        row.semester_name = _name(semester)
        row.pages = len(pages)
        row.strokes = sum(len(p["strokes"]) for p in pages)
        row.size_bytes = len(data)
        row.updated_at = datetime.now(UTC)
        db.add(row)
        db.commit()
        db.refresh(row)
        return describe(row)

    @app.get("/api/notebooks/{notebook_id}", dependencies=auth)
    def get_notebook(db: Db, notebook_id: str) -> FileResponse:
        path = path_of(db, notebook_id)
        if db.get(NotebookBackup, notebook_id) is None or not path.is_file():
            raise HTTPException(404, "Ese cuaderno no existe en el servidor.")
        return FileResponse(path, media_type="application/json")

    @app.delete("/api/notebooks/{notebook_id}", dependencies=auth)
    def delete_notebook(db: Db, notebook_id: str) -> dict[str, bool]:
        """Drop the server's copy. Never called on its own: deleting a notebook
        on the iPad leaves this one alone."""
        path = path_of(db, notebook_id)
        row = db.get(NotebookBackup, notebook_id)
        if row is None:
            raise HTTPException(404, "Ese cuaderno no existe en el servidor.")
        pictures = assets_of_copy(path, folder_for(base.parent / "assets", owner_of(db)))
        db.delete(row)
        db.commit()
        for stale in (path, path.with_suffix(".prev"), *pictures):
            stale.unlink(missing_ok=True)
        if pictures:
            erased(owner_of(db), [p.name for p in pictures])
        return {"ok": True}
