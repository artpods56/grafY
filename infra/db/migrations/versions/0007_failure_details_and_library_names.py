"""Failure codes on instance pointers and Runs, and renamed Library items.

A failure keeps its message and gains a code a client can phrase plus a JSON
detail. Runs recorded as interrupted before codes existed are given the
``interrupted`` code, which is the only one a Run can be known to have without
its computations. ``artifact_objects.library_name`` holds a Library item's name
after a rename, because its provenance is frozen.

A downgrade drops all of it: failures keep their messages and Library items show
the name their provenance gives again.
"""

import sqlalchemy as sa
from alembic import op

revision = "0007_failure_details_lib_names"
down_revision = "0006_drop_inline_node_secrets"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("instance_pointers") as batch:
        batch.add_column(sa.Column("failure_code", sa.String(length=64), nullable=True))
        batch.add_column(
            sa.Column("failure_detail", sa.JSON(none_as_null=True), nullable=True)
        )
    with op.batch_alter_table("project_runs") as batch:
        batch.add_column(sa.Column("error_code", sa.String(length=64), nullable=True))
        batch.add_column(
            sa.Column("error_detail", sa.JSON(none_as_null=True), nullable=True)
        )
    op.execute(
        sa.text(
            "UPDATE project_runs SET error_code = 'interrupted' "
            "WHERE status = 'interrupted'"
        )
    )
    with op.batch_alter_table("artifact_objects") as batch:
        batch.add_column(
            sa.Column("library_name", sa.String(length=160), nullable=True)
        )


def downgrade() -> None:
    with op.batch_alter_table("artifact_objects") as batch:
        batch.drop_column("library_name")
    with op.batch_alter_table("project_runs") as batch:
        batch.drop_column("error_detail")
        batch.drop_column("error_code")
    with op.batch_alter_table("instance_pointers") as batch:
        batch.drop_column("failure_detail")
        batch.drop_column("failure_code")
