"""Checked marks on step outputs (Review, spec B6).

One row per item a person marked as checked on one output port. A mark is replaced
when the item is checked again and deleted when it is unchecked: marks are not
history, and they never enter a fingerprint. The table joins the Project through
``(workspace_id, project_id)``, so a mark of another Workspace's Project is a
foreign key miss, and deleting the Project drops its marks.
"""

from sqlalchemy import Column, ForeignKey, ForeignKeyConstraint, String, Table
from sqlalchemy import Uuid as SaUuid

from grafy_persistence.column_types import UTCDateTime

from grafy_persistence.schema.base import metadata

output_checks = Table(
    "output_checks",
    metadata,
    Column("workspace_id", SaUuid(as_uuid=True), primary_key=True),
    Column("project_id", SaUuid(as_uuid=True), primary_key=True),
    Column("graph_id", String(255), primary_key=True),
    Column("node_id", String(255), primary_key=True),
    Column("port", String(255), primary_key=True),
    # The source item id, ``index:{n}``, or ``whole`` for a single output.
    Column("item_key", String(80), primary_key=True),
    # The list an ``index:`` mark was made on; it shows only while that list does.
    Column("source_sequence_id", String(64), nullable=True),
    # The reading that was checked. A later reading of the item is a new reading.
    Column("seen_artifact_id", SaUuid(as_uuid=True), nullable=False),
    Column(
        "checked_by_user_id",
        SaUuid(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    ),
    Column("checked_at", UTCDateTime(), nullable=False),
    ForeignKeyConstraint(
        ("workspace_id", "project_id"),
        ("projects.workspace_id", "projects.id"),
        ondelete="CASCADE",
    ),
)
