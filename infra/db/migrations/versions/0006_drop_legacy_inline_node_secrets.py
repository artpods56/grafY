"""Drop legacy inline node secrets."""

import sqlalchemy as sa
from alembic import op
from grafy_persistence.column_types import UTCDateTime

revision = "0006_drop_inline_node_secrets"
down_revision = "0005_workspace_only_credentials"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_table("node_secrets")


def downgrade() -> None:
    op.create_table(
        "node_secrets",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("graph_id", sa.String(length=255), nullable=False),
        sa.Column("node_id", sa.String(length=255), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("operator_id", sa.String(length=255), nullable=False),
        sa.Column("operator_version", sa.Integer(), nullable=False),
        sa.Column("key_id", sa.String(length=64), nullable=False),
        sa.Column("aad_version", sa.Integer(), nullable=False),
        sa.Column("dependency_sha256", sa.String(length=64), nullable=False),
        sa.Column("nonce", sa.LargeBinary(length=12), nullable=False),
        sa.Column("ciphertext", sa.LargeBinary(), nullable=False),
        sa.Column("created_at", UTCDateTime(), nullable=False),
        sa.Column("updated_at", UTCDateTime(), nullable=False),
        sa.CheckConstraint(
            "aad_version = 3", name=op.f("ck_node_secrets_ck_node_secrets_aad_version")
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "project_id"],
            ["projects.workspace_id", "projects.id"],
            name=op.f("fk_node_secrets_workspace_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "workspace_id",
            "project_id",
            "graph_id",
            "node_id",
            "name",
            name=op.f("pk_node_secrets"),
        ),
    )
    op.create_index(
        "ix_node_secrets_workspace_project_graph",
        "node_secrets",
        ["workspace_id", "project_id", "graph_id"],
        unique=False,
    )
