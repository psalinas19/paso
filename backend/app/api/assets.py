"""Pictures that pages of a notebook are written on: the pages of an imported PDF.

Kept apart from the notebook's own file because they are large and never
change: each is uploaded once, while the notebook goes up every few seconds.
"""

# No "from __future__ import annotations": FastAPI resolves the endpoint
# annotations at runtime.

import io
from collections.abc import Callable
from pathlib import Path

from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, UnidentifiedImageError

from app.api.notebooks import NOTEBOOK_ID
from app.ownership import folder_for

MAX_ASSET_BYTES = 12 * 1024 * 1024
TYPES = {"JPEG": ("jpg", "image/jpeg"), "PNG": ("png", "image/png")}


def add_asset_routes(app: FastAPI, Me, base: Path, make_room: Callable[[str, int], None]) -> None:
    """`Me` is create_app()'s dependency: the id of whoever asks."""
    base.mkdir(parents=True, exist_ok=True)

    def stored(folder: Path, asset_id: str) -> Path | None:
        if not NOTEBOOK_ID.fullmatch(asset_id):
            raise HTTPException(404, "Esa imagen no existe en el servidor.")
        files = (folder / f"{asset_id}.{suffix}" for suffix, _ in TYPES.values())
        return next((path for path in files if path.is_file()), None)

    @app.post("/api/assets/{asset_id}")
    def put_asset(me: Me, asset_id: str, image: UploadFile) -> dict[str, bool]:
        """Keep a picture. Its id is minted by the app and its content never
        changes, so sending it again does nothing."""
        folder = folder_for(base, me)
        if stored(folder, asset_id):
            return {"ok": True}
        data = image.file.read(MAX_ASSET_BYTES + 1)
        if len(data) > MAX_ASSET_BYTES:
            raise HTTPException(413, "La imagen de esa página es demasiado grande.")
        try:
            kind = Image.open(io.BytesIO(data)).format
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
            raise HTTPException(422, "Eso no es una imagen.") from exc
        if kind not in TYPES:
            raise HTTPException(422, "Solo se guardan imágenes JPEG o PNG.")
        make_room(me, len(data))
        path = folder / f"{asset_id}.{TYPES[kind][0]}"
        fresh = path.with_suffix(".tmp")
        fresh.write_bytes(data)
        fresh.replace(path)
        return {"ok": True}

    @app.get("/api/assets/{asset_id}")
    def get_asset(me: Me, asset_id: str) -> FileResponse:
        path = stored(folder_for(base, me), asset_id)
        if path is None:
            raise HTTPException(404, "Esa imagen no existe en el servidor.")
        return FileResponse(path, media_type=dict(TYPES.values())[path.suffix[1:]])
