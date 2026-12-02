"""Make provider credentials Workspace-owned only."""

import sqlalchemy as sa
from alembic import op
from grafy_persistence.column_types import UTCDateTime

revision = "0005_workspace_only_credentials"
down_revision = "0004_feedback_reports"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_table("node_user_credential_overrides")
    op.execute("DELETE FROM node_shared_credential_bindings WHERE mode = 'personal'")
    with op.batch_alter_table("node_shared_credential_bindings") as batch:
        batch.drop_constraint(
            op.f("ck_node_shared_credential_bindings_mode"), type_="check"
        )
        batch.create_check_constraint(
            op.f("ck_node_shared_credential_bindings_mode"),
            "mode IN ('credential', 'deployment_default')",
        )
    op.execute("DELETE FROM credentials WHERE scope = 'personal'")
    with op.batch_alter_table("credentials") as batch:
        batch.drop_constraint(op.f("ck_credentials_scope_owner"), type_="check")
        batch.drop_index("ix_credentials_owner_provider")
        batch.drop_constraint(
            op.f("fk_credentials_owner_user_id_users"), type_="foreignkey"
        )
        batch.drop_column("scope")
        batch.drop_column("owner_user_id")
        batch.alter_column("workspace_id", existing_type=sa.Uuid(), nullable=False)


def downgrade() -> None:
    with op.batch_alter_table("credentials") as batch:
        batch.alter_column("workspace_id", existing_type=sa.Uuid(), nullable=True)
        batch.add_column(
            sa.Column("scope", sa.String(16), nullable=False, server_default="shared")
        )
        batch.add_column(sa.Column("owner_user_id", sa.Uuid(), nullable=True))
        batch.create_foreign_key(
            op.f("fk_credentials_owner_user_id_users"),
            "users",
            ["owner_user_id"],
            ["id"],
            ondelete="CASCADE",
        )
        batch.create_index(
            "ix_credentials_owner_provider", ["owner_user_id", "provider_kind"]
        )
        batch.create_check_constraint(
            op.f("ck_credentials_scope_owner"),
            "(scope = 'personal' AND owner_user_id IS NOT NULL AND workspace_id IS NULL) OR (scope = 'shared' AND workspace_id IS NOT NULL AND owner_user_id IS NULL)",
        )
    with op.batch_alter_table("node_shared_credential_bindings") as batch:
        batch.drop_constraint(
            op.f("ck_node_shared_credential_bindings_mode"), type_="check"
        )
        batch.create_check_constraint(
            op.f("ck_node_shared_credential_bindings_mode"),
            "mode IN ('credential', 'personal', 'deployment_default')",
        )
    op.create_table(
        "node_user_credential_overrides",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("graph_id", sa.String(length=255), nullable=False),
        sa.Column("node_id", sa.String(length=255), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("mode", sa.String(length=32), nullable=False),
        sa.Column("credential_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", UTCDateTime(), nullable=False),
        sa.Column("updated_at", UTCDateTime(), nullable=False),
        sa.CheckConstraint(
            "(mode = 'credential') = (credential_id IS NOT NULL)",
            name=op.f("ck_node_user_credential_overrides_selection"),
        ),
        sa.CheckConstraint(
            "mode IN ('credential', 'shared', 'deployment_default')",
            name=op.f("ck_node_user_credential_overrides_mode"),
        ),
        sa.ForeignKeyConstraint(
            ["credential_id"],
            ["credentials.id"],
            name=op.f("fk_node_user_credential_overrides_credential_id_credentials"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_node_user_credential_overrides_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "project_id"],
            ["projects.workspace_id", "projects.id"],
            name=op.f("fk_node_user_credential_overrides_workspace_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "workspace_id",
            "project_id",
            "graph_id",
            "node_id",
            "name",
            "user_id",
            name=op.f("pk_node_user_credential_overrides"),
        ),
    )
    op.create_index(
        "ix_node_user_credential_overrides_graph_user",
        "node_user_credential_overrides",
        ["workspace_id", "project_id", "graph_id", "user_id"],
        unique=False,
    )
