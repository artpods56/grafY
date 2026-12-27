"""Reading names for a Run must not fetch inline artifacts or cross Workspaces."""

from unittest.mock import Mock
from uuid import uuid4

from grafy_core.artifacts import ArtifactObject
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_testkit.persistence.database import WORKSPACE_ONE, WORKSPACE_TWO
from grafy_testkit.persistence.database import database as _database_fixture
from sqlalchemy import event

database = _database_fixture


async def test_batch_reads_only_names_in_the_requested_workspace(
    database: Database,
) -> None:
    gazetteer = ArtifactObject(
        workspace_id=WORKSPACE_ONE,
        artifact_type="scalar.text",
        schema_version=1,
        content_type="application/json",
        inline_payload={"value": "Kraków"},
        metadata={"title": "Spis z 1900 roku"},
    )
    sheet = ArtifactObject(
        workspace_id=WORKSPACE_ONE,
        artifact_type="file.tiff",
        schema_version=1,
        content_type="image/tiff",
        metadata={"original_filename": r"C:\archive\WIG 1934.tif"},
    )
    private = ArtifactObject(
        workspace_id=WORKSPACE_TWO,
        artifact_type="scalar.text",
        schema_version=1,
        content_type="application/json",
        library_name="Private",
    )
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        for item in (gazetteer, sheet, private):
            await uow.artifacts.add(item)
        await uow.commit()
    executed = Mock()
    event.listen(database.engine.sync_engine, "before_cursor_execute", executed)

    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        names = await uow.artifacts.get_source_names(
            WORKSPACE_ONE, [gazetteer.id, sheet.id, private.id, uuid4()]
        )

    assert names == {gazetteer.id: "Spis z 1900 roku", sheet.id: "WIG 1934.tif"}
    executed.assert_called_once()
    assert "inline_payload" not in executed.call_args.args[2]
