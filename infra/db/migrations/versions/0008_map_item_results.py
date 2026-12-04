"""Remembered items of mapped steps (ADR 0027).

``map_item_results`` holds what each finished item of a mapped step produced,
keyed by Workspace and item key, so a step that stopped or failed part way reads
only the items it has not finished when it runs again. Rows are appended once and
never updated; they go with their Workspace.

A downgrade drops the table: mapped steps then read every item again, which is
what they did before.
"""

import sqlalchemy as sa
from alembic import op

from grafy_persistence.column_types import ArtifactOutputsType, UTCDateTime

revision = "0008_map_item_results"
down_revision = "0007_failure_details_lib_names"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "map_item_results",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("item_fingerprint", sa.String(length=64), nullable=False),
        sa.Column("outputs", ArtifactOutputsType(), nullable=False),
        sa.Column(
            "output_metadata",
            sa.JSON(),
            nullable=False,
            server_default="{}",
        ),
        sa.Column("created_at", UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
            name=op.f("fk_map_item_results_workspace_id_workspaces"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "workspace_id", "item_fingerprint", name=op.f("pk_map_item_results")
        ),
    )


def downgrade() -> None:
    op.drop_table("map_item_results")
