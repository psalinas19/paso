"""reviews their student says are wrong

Revision ID: 0013
Revises: 0012
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "report",
        sa.Column("check_id", sa.String(), primary_key=True),
        sa.Column("owner_id", sa.String(), nullable=False, server_default="owner"),
        sa.Column("note", sa.String(), nullable=False),
        sa.Column("share", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_report_owner_id", "report", ["owner_id"])


def downgrade() -> None:
    op.drop_table("report")
