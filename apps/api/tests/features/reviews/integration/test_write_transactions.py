from dataclasses import replace
from typing import Any
from uuid import UUID, uuid4

import pytest
from grafy_api.bootstrap.resources import get_resources
from grafy_client import wire
from grafy_core.artifacts import ArtifactObject, ArtifactRef
from grafy_core.contracts.table import TABLE_DATA
from grafy_core.domain.collaboration import (
    InGraphCommand,
    UpdateNodeConfigurationCommand,
    UpdateOriginCommand,
)
from grafy_core.domain.errors import (
    CollaborationCommandRejectedError,
    CollaborationHeadConflictError,
)
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID, browser_actor_override

from apps.api.tests.features.reviews.integration.review_support import (
    ITEM_HASHES,
    ITEMS_COLUMNS,
    ITEMS_ROWS,
    OTHER_WORKSPACE,
    REVIEW_NODE,
    ReviewTarget,
    app,
    graph,
    portal,
    project_with_review_node,
)


def test_submit_decisions_rechecks_head_and_target_under_lock(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
    accepted = builtin_sdk.reviews.submit_review_decisions(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=None,
            changes=[
                wire.ReviewDecisionChange(
                    record_key="a",
                    decision_status="approved",
                    based_on_hash=ITEM_HASHES["a"],
                )
            ],
            reset_keys=[],
        ),
    )
    assert accepted.status_code == 200, accepted.text
    artifact_id = accepted.data.decisions_artifact_id
    head_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    resources = get_resources(app(builtin_sdk))

    async def verify() -> None:
        previous = await resources.workbench.artifact_tables.get(
            WORKSPACE_ID, artifact_id
        )
        assert previous is not None
        derived = replace(
            previous,
            id=uuid4(),
            metadata={
                **previous.metadata,
                "derived_from_artifact_id": str(artifact_id),
            },
        )

        async def unexpected_registration(uow: UnitOfWorkPort) -> ArtifactObject:
            raise AssertionError("A rejected batch must not stage the table")

        async def submit(
            table: ArtifactObject = derived,
            *,
            epoch: UUID = head.room_epoch,
            sequence: int = head.collaboration_sequence,
            node: str = REVIEW_NODE,
        ) -> None:
            await resources.collaboration.submit_review_decisions(
                actor=browser_actor_override(),
                workspace_id=WORKSPACE_ID,
                project_id=project_id,
                graph_id="main",
                node_id=node,
                observed_room_epoch=epoch,
                observed_sequence=sequence,
                artifact=table,
                register_artifact=unexpected_registration,
            )

        with pytest.raises(CollaborationHeadConflictError):
            await submit(epoch=uuid4())
        with pytest.raises(CollaborationHeadConflictError):
            await submit(sequence=head.collaboration_sequence - 1)
        with pytest.raises(CollaborationCommandRejectedError):
            await submit(node="other")
        for table in (
            previous,  # no parent
            replace(derived, workspace_id=OTHER_WORKSPACE),
            replace(derived, artifact_type="other.type"),
            replace(derived, schema_version=2),
            replace(derived, sha256=None),
            replace(
                derived,
                metadata={**derived.metadata, "authored_by_user_id": str(uuid4())},
            ),
            replace(derived, metadata={**derived.metadata, "authored_by": "agent"}),
        ):
            with pytest.raises(CollaborationCommandRejectedError):
                await submit(table)

    portal(builtin_sdk).call(verify)

    after_rejection_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert after_rejection_response.status_code == 200, after_rejection_response.text
    after_rejection = after_rejection_response.data

    assert after_rejection.collaboration_sequence == head.collaboration_sequence


async def _table_ids(client: TestSDK) -> set[UUID]:
    database = get_resources(app(client)).database
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        tables = await uow.artifacts.list_by_type(WORKSPACE_ID, TABLE_DATA.key)
        return {table.id for table in tables}


def test_receipt_failure_rolls_back_table_and_head_before_publication(
    builtin_sdk: TestSDK, monkeypatch: pytest.MonkeyPatch
) -> None:
    from grafy_api.features.reviews import router
    from grafy_client.errors import ServerError
    from grafy_persistence.adapters.repositories.collaboration import (
        SqlCollaborationRepository,
    )

    project_id, _ = project_with_review_node(builtin_sdk)
    head_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    before = portal(builtin_sdk).call(_table_ids, builtin_sdk)
    published = False

    async def fail_receipt(self: SqlCollaborationRepository, receipt: object) -> None:
        raise RuntimeError("receipt failure")

    async def record_publication(*args: object, **kwargs: object) -> None:
        nonlocal published
        published = True

    monkeypatch.setattr(SqlCollaborationRepository, "add_receipt", fail_receipt)
    monkeypatch.setattr(router, "_publish_write", record_publication)
    with pytest.raises(ServerError, match="Internal server error"):
        _ = builtin_sdk.reviews.propose_review_decisions(
            workspace_id=WORKSPACE_ID,
            project_id=project_id,
            graph_id="main",
            node_id=REVIEW_NODE,
            body=wire.ProposeReviewDecisionsRequest.model_validate(
                {"proposals": [{"record_key": "a"}]}
            ),
        )

    assert not published

    remaining_tables = portal(builtin_sdk).call(_table_ids, builtin_sdk)
    unchanged_head_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert unchanged_head_response.status_code == 200, unchanged_head_response.text
    unchanged_head = unchanged_head_response.data

    assert remaining_tables == before
    assert unchanged_head == head


def test_proposal_retries_against_the_new_items_and_policy(
    builtin_sdk: TestSDK, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    initial = (
        builtin_sdk.reviews.list_review_decisions(**target)
        .data.evidence_hashes["a"]
        .item
    )
    replacement_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {
                    "columns": ITEMS_COLUMNS,
                    "rows": [dict(ITEMS_ROWS[0], longitude=9.0)],
                },
                "title": "A table",
            }
        ),
    )
    assert replacement_response.status_code == 201, replacement_response.text
    replacement = replacement_response.data.artifact_id
    head_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    origin = graph(head).origins[0]
    collaboration = get_resources(app(builtin_sdk)).collaboration
    submit = collaboration.submit_commands
    attempts = 0

    async def move_inputs_on_first_attempt(**kwargs: Any):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            await submit(
                actor=browser_actor_override(),
                workspace_id=WORKSPACE_ID,
                project_id=project_id,
                command_id=uuid4(),
                observed_sequence=head.collaboration_sequence,
                observed_room_epoch=head.room_epoch,
                commands=[
                    InGraphCommand(
                        graph_id="main",
                        command=UpdateOriginCommand(
                            expected_origin=origin,
                            origin=origin.model_copy(
                                update={
                                    "value": ArtifactRef.from_key(
                                        artifact_id=replacement, key=TABLE_DATA.key
                                    )
                                }
                            ),
                        ),
                    ),
                    InGraphCommand(
                        graph_id="main",
                        command=UpdateNodeConfigurationCommand(
                            node_id=REVIEW_NODE,
                            field="ignored_item_columns",
                            value=["name"],
                        ),
                    ),
                ],
            )
        return await submit(**kwargs)

    before = portal(builtin_sdk).call(_table_ids, builtin_sdk)
    monkeypatch.setattr(collaboration, "submit_commands", move_inputs_on_first_attempt)
    proposal = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {"proposals": [{"record_key": "a"}]}
        ),
    )
    assert proposal.status_code == 200, proposal.text
    assert attempts == 2

    stored_tables = portal(builtin_sdk).call(_table_ids, builtin_sdk)

    assert stored_tables - before == {proposal.data.decisions_artifact_id}
    current = builtin_sdk.reviews.list_review_decisions(**target).data
    assert current.items_artifact_id == replacement
    expected = current.evidence_hashes["a"].item
    assert expected != initial
    assert current.decisions[0].based_on_hash == expected
