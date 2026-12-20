"""The instance-state tracker: what moved since the last thing was published.

State itself is derived, so the only memory here is the snapshot that was last
sent out. These tests move one thing at a time — a state, a fingerprint, a key
that vanishes — and demand that exactly that thing, and nothing else, comes back
from the next diff. No clocks, no sleeps, no I/O: the tracker is a dictionary and
the tests hold it to being a correct one.
"""

from collections.abc import Sequence
from dataclasses import replace

from grafy_api.features.runs._engine.state import InstanceStateTracker
from grafy_api.features.runs.contracts import InstanceStateSnapshot
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.state import InstanceState
from grafy_testkit.kernel.builders import DEFAULT_GRAPH_ID, DEFAULT_PROJECT_ID

FRESH_A = InstanceStateSnapshot(
    key=InstanceKey(
        project_id=DEFAULT_PROJECT_ID,
        graph_id=DEFAULT_GRAPH_ID,
        call_path=(),
        node_id="a",
    ),
    state=InstanceState.FRESH,
    fingerprint="fp-1",
    last_result_fingerprint="fp-1",
)
FRESH_B = InstanceStateSnapshot(
    key=InstanceKey(
        project_id=DEFAULT_PROJECT_ID,
        graph_id=DEFAULT_GRAPH_ID,
        call_path=(),
        node_id="b",
    ),
    state=InstanceState.FRESH,
    fingerprint="fp-1",
    last_result_fingerprint="fp-1",
)


def nodes(snapshots: Sequence[InstanceStateSnapshot]) -> list[str]:
    return [snapshot.key.node_id for snapshot in snapshots]


def keys(removed: Sequence[InstanceKey]) -> list[str]:
    return [key.node_id for key in removed]


def test_the_first_diff_reports_everything_as_changed() -> None:
    tracker = InstanceStateTracker()
    snapshots = [FRESH_A, FRESH_B]

    changed, removed = tracker.diff(snapshots)

    assert changed == snapshots
    assert removed == []


def test_republishing_the_same_state_changes_nothing() -> None:
    tracker = InstanceStateTracker()
    snapshots = [FRESH_A, FRESH_B]
    tracker.diff(snapshots)

    changed, removed = tracker.diff(snapshots)

    assert changed == []
    assert removed == []


def test_only_the_instance_that_moved_comes_back() -> None:
    tracker = InstanceStateTracker()
    tracker.diff([FRESH_A, FRESH_B])

    changed, removed = tracker.diff(
        [
            FRESH_A,
            replace(FRESH_B, state=InstanceState.STALE, last_result_fingerprint="fp-0"),
        ]
    )

    assert nodes(changed) == ["b"]
    assert removed == []


def test_a_moved_fingerprint_alone_is_a_change_even_at_the_same_state() -> None:
    tracker = InstanceStateTracker()
    tracker.diff([FRESH_A])

    changed, removed = tracker.diff([replace(FRESH_A, fingerprint="fp-2")])

    assert nodes(changed) == ["a"]
    assert changed[0].fingerprint == "fp-2"
    assert removed == []


def test_changes_come_back_in_the_order_they_were_given() -> None:
    tracker = InstanceStateTracker()
    tracker.diff(
        [
            InstanceStateSnapshot(
                key=InstanceKey(
                    project_id=DEFAULT_PROJECT_ID,
                    graph_id=DEFAULT_GRAPH_ID,
                    call_path=(),
                    node_id="first",
                ),
                state=InstanceState.FRESH,
                fingerprint="fp-1",
                last_result_fingerprint="fp-1",
            ),
            InstanceStateSnapshot(
                key=InstanceKey(
                    project_id=DEFAULT_PROJECT_ID,
                    graph_id=DEFAULT_GRAPH_ID,
                    call_path=(),
                    node_id="second",
                ),
                state=InstanceState.FRESH,
                fingerprint="fp-1",
                last_result_fingerprint="fp-1",
            ),
        ]
    )

    changed, _ = tracker.diff(
        [
            InstanceStateSnapshot(
                key=InstanceKey(
                    project_id=DEFAULT_PROJECT_ID,
                    graph_id=DEFAULT_GRAPH_ID,
                    call_path=(),
                    node_id="second",
                ),
                state=InstanceState.QUEUED,
                fingerprint="fp-1",
                last_result_fingerprint="fp-1",
            ),
            InstanceStateSnapshot(
                key=InstanceKey(
                    project_id=DEFAULT_PROJECT_ID,
                    graph_id=DEFAULT_GRAPH_ID,
                    call_path=(),
                    node_id="first",
                ),
                state=InstanceState.RUNNING,
                fingerprint="fp-1",
                last_result_fingerprint="fp-1",
            ),
        ]
    )

    assert nodes(changed) == ["second", "first"]


def test_an_instance_the_document_dropped_is_removed_once() -> None:
    tracker = InstanceStateTracker()
    tracker.diff([FRESH_A, FRESH_B])

    changed, removed = tracker.diff([FRESH_A])
    again_changed, again_removed = tracker.diff([FRESH_A])

    assert nodes(changed) == []
    assert keys(removed) == ["b"]
    assert again_changed == []
    assert again_removed == []


def test_an_instance_the_document_added_is_changed_not_removed() -> None:
    tracker = InstanceStateTracker()
    tracker.diff([FRESH_A])

    changed, removed = tracker.diff(
        [
            FRESH_A,
            InstanceStateSnapshot(
                key=InstanceKey(
                    project_id=DEFAULT_PROJECT_ID,
                    graph_id=DEFAULT_GRAPH_ID,
                    call_path=(),
                    node_id="new",
                ),
                state=InstanceState.FRESH,
                fingerprint="fp-1",
                last_result_fingerprint="fp-1",
            ),
        ]
    )

    assert nodes(changed) == ["new"]
    assert removed == []


def test_a_key_reappearing_after_removal_is_changed_again() -> None:
    tracker = InstanceStateTracker()
    tracker.diff([FRESH_A, FRESH_B])
    tracker.diff([FRESH_A])

    changed, removed = tracker.diff([FRESH_A, FRESH_B])

    assert nodes(changed) == ["b"]
    assert removed == []
