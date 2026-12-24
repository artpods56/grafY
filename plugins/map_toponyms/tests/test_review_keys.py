from uuid import uuid4

import pytest
from grafy_api.features.catalog.port_schemas import PortResponse
from grafy_core.contracts.table import Table, TableColumn, TableValue
from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_plugin_map_toponyms.places.match_places import (
    MatchPlacesConfig,
    MatchPlacesInput,
    MatchPlacesNode,
)


def _places(*keys: TableValue) -> Table:
    return Table(
        columns=[
            TableColumn(id="key", title="Code"),
            TableColumn(id="name", title="Label"),
        ],
        rows=[{"key": key, "name": "Корма"} for key in keys],
    )


def test_review_defaults_travel_with_the_matched_port() -> None:
    ports = MatchPlacesNode.output_contract.ports
    matched = PortResponse.from_output_port(ports["matched"])
    assert matched.review is not None
    assert matched.review.key_column == "reference_id"
    assert matched.review.candidate_port == "alternatives"
    assert matched.review.candidate_key_column == "reference_id"
    assert matched.review.candidate_id_column == "candidate_id"
    assert matched.review.ignored_item_columns == ("match_id", "shared_match_count")
    assert (
        matched.review.ignored_candidate_columns == matched.review.ignored_item_columns
    )
    assert PortResponse.from_output_port(ports["alternatives"]).review is None


@pytest.mark.parametrize("explicit", [True, False])
async def test_key_hints_follow_the_selected_id_source_on_both_outputs(
    explicit: bool,
) -> None:
    outputs = await MatchPlacesNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        MatchPlacesConfig(
            reference_column="name",
            reference_key_column="Code" if explicit else None,
            candidate_key_column="key" if explicit else None,
        ),
        MatchPlacesInput(reference=_places(42), candidates=_places("related:α")),
    )
    for table in (outputs.matched, outputs.alternatives):
        hints = {col.id: col.identity_hint for col in table.columns}
        assert hints["match_id"] == "ordinal"
        assert hints["shared_match_count"] == "run_metadata"
        expected = "natural_key" if explicit else "content_hash"
        assert hints["reference_id"] == hints["candidate_id"] == expected
        if explicit:
            assert table.rows[0]["reference_id"] == "42"
            assert table.rows[0]["candidate_id"] == "related:α"


@pytest.mark.parametrize("side", ["reference", "candidate"])
@pytest.mark.parametrize("bad_key", [None, " ", "1", 1.0])
async def test_source_keys_must_be_nonempty_and_unique_even_before_matching(
    side: str,
    bad_key: TableValue,
) -> None:
    invalid = _places(1, bad_key)
    with pytest.raises(UserFacingNodeError, match=f"{side.title()} key"):
        await MatchPlacesNode().run(
            NodeExecutionContext(workspace_id=uuid4()),
            MatchPlacesConfig(
                reference_column="name",
                reference_key_column="key",
                candidate_key_column="key",
            ),
            MatchPlacesInput(
                reference=invalid if side == "reference" else _places("ref"),
                candidates=invalid if side == "candidate" else _places("cand"),
            ),
        )
