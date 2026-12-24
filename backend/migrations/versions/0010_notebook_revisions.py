"""a revision number per notebook, so two devices cannot overwrite each other

Revision ID: 0010
Revises: 0009
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "notebookbackup", sa.Column("rev", sa.Integer(), nullable=False, server_default="0")
    )


def downgrade() -> None:
    op.drop_column("notebookbackup", "rev")
