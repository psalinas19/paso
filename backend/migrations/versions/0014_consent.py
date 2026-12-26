"""who agreed to what, before anything of theirs reaches the model

Revision ID: 0014
Revises: 0013
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user", sa.Column("agreed_to", sa.String(), nullable=False, server_default=""))
    op.add_column("user", sa.Column("agreed_at", sa.DateTime(), nullable=True))


def downgrade() -> None:
    op.drop_column("user", "agreed_at")
    op.drop_column("user", "agreed_to")
