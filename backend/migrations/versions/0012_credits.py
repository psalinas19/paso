"""credits: a ledger per person, and what each one gets every month

Revision ID: 0012
Revises: 0011
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user", sa.Column("monthly_credits", sa.Integer(), nullable=True))
    op.create_table(
        "creditentry",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("owner_id", sa.String(), nullable=False, server_default="owner"),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("bucket", sa.String(), nullable=False),
        sa.Column("amount", sa.Integer(), nullable=False),
        sa.Column("action", sa.String(), nullable=False),
        sa.Column("ref", sa.String(), nullable=False),
        sa.Column("note", sa.String(), nullable=False),
        sa.Column("key", sa.String(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("owner_id", "key", "bucket", name="uq_creditentry_key"),
    )
    op.create_index("ix_creditentry_owner_id", "creditentry", ["owner_id"])
    op.create_index("ix_creditentry_created_at", "creditentry", ["created_at"])


def downgrade() -> None:
    op.drop_table("creditentry")
    op.drop_column("user", "monthly_credits")
