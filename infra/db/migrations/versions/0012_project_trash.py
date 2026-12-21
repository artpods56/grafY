"""Retain deleted Projects and all dependent records."""

import sqlalchemy as sa
from alembic import op

revision = "0012_project_trash"
down_revision = "0011_review_grant"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("projects", sa.Column("trashed_at", sa.DateTime(), nullable=True))


def downgrade() -> None:
    op.drop_column("projects", "trashed_at")
