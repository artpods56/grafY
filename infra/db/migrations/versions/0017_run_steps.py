"""Keep planned instances and their actual execution intervals per Run."""

import sqlalchemy as sa
from alembic import op

revision = "0017_run_steps"
down_revision = "0016_single_project_canvas"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "project_run_steps",
        sa.Column(
            "run_id",
            sa.Uuid(as_uuid=True),
            sa.ForeignKey("project_runs.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("ordinal", sa.Integer, primary_key=True),
        sa.Column("node_id", sa.Text, nullable=False),
        sa.Column("call_path", sa.JSON, nullable=False),
        sa.Column("operator_id", sa.Text, nullable=False),
        sa.Column("needs", sa.JSON, nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("started_at", sa.DateTime(), nullable=True),
        sa.Column("finished_at", sa.DateTime(), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("project_run_steps")
