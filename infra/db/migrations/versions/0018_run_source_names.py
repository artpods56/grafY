"""Keep source names as they were when each Run started."""

import sqlalchemy as sa
from alembic import op

revision = "0018_run_source_names"
down_revision = "0017_run_steps"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Existing Runs cannot be reconstructed from today's Library or canvas.
    op.add_column(
        "project_runs",
        sa.Column("source_names", sa.JSON(none_as_null=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("project_runs", "source_names")
