"""Checked marks and output history (spec B6, B7).

``output_checks`` holds the items of a step's output a person marked as checked
in Review, one row per marked item, with the reading that was checked and who
checked it. ``instance_result_history`` holds the last results an instance was
pointed at, newest first, with the Run, the person and the public settings that
produced each; a row keeps its result stored (``RESTRICT``), like a pointer does.
Both go with their Project; a mark or an entry outlives the person who made it.

A downgrade drops both tables: Review then shows no marks and Compare finds no
earlier output, which is what it did before.
"""

import sqlalchemy as sa
from alembic import op

from grafy_persistence.column_types import UTCDateTime

revision = "0009_output_checks_and_history"
down_revision = "0008_map_item_results"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "output_checks",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("graph_id", sa.String(length=255), nullable=False),
        sa.Column("node_id", sa.String(length=255), nullable=False),
        sa.Column("port", sa.String(length=255), nullable=False),
        sa.Column("item_key", sa.String(length=80), nullable=False),
        sa.Column("source_sequence_id", sa.String(length=64), nullable=True),
        sa.Column("seen_artifact_id", sa.Uuid(), nullable=False),
        sa.Column("checked_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("checked_at", UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["checked_by_user_id"],
            ["users.id"],
            name=op.f("fk_output_checks_checked_by_user_id_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "project_id"],
            ["projects.workspace_id", "projects.id"],
            name=op.f("fk_output_checks_workspace_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "workspace_id",
            "project_id",
            "graph_id",
            "node_id",
            "port",
            "item_key",
            name=op.f("pk_output_checks"),
        ),
    )
    op.create_table(
        "instance_result_history",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("instance_digest", sa.String(length=64), nullable=False),
        sa.Column("fingerprint", sa.String(length=64), nullable=False),
        sa.Column("run_id", sa.Uuid(), nullable=True),
        sa.Column("started_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("settings", sa.JSON(none_as_null=True), nullable=True),
        sa.Column("recorded_at", UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["started_by_user_id"],
            ["users.id"],
            name=op.f("fk_instance_result_history_started_by_user_id_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "fingerprint"],
            ["node_results.workspace_id", "node_results.fingerprint"],
            name=op.f("fk_instance_result_history_workspace_id_node_results"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "project_id"],
            ["projects.workspace_id", "projects.id"],
            name=op.f("fk_instance_result_history_workspace_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
            name=op.f("fk_instance_result_history_workspace_id_workspaces"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_instance_result_history")),
    )
    op.create_index(
        "ix_instance_result_history_instance_recorded",
        "instance_result_history",
        ["workspace_id", "instance_digest", "recorded_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_instance_result_history_instance_recorded",
        table_name="instance_result_history",
    )
    op.drop_table("instance_result_history")
    op.drop_table("output_checks")
