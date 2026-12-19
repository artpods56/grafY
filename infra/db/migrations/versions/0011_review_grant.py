"""Allow a Workspace viewer to submit human review decisions."""

import sqlalchemy as sa
from alembic import op

revision = "0011_review_grant"
down_revision = "0010_credential_preferences"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "workspace_memberships",
        sa.Column(
            "can_submit_decisions",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )


def downgrade() -> None:
    op.drop_column("workspace_memberships", "can_submit_decisions")
