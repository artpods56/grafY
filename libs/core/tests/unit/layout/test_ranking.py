from grafy_core.layout.ranking import (
    connected_components,
    rank_flow,
    strongly_connected_components,
)


def test_tarjan_groups_the_boxes_that_reach_each_other() -> None:
    ids = ["in", "a", "b", "c", "out"]
    arcs = [("in", "a"), ("a", "b"), ("b", "c"), ("c", "a"), ("c", "out")]

    components = strongly_connected_components(ids, arcs)

    assert components == [["in"], ["a", "b", "c"], ["out"]]


def test_tarjan_keeps_two_circles_apart() -> None:
    ids = ["a", "b", "c", "d"]
    arcs = [("a", "b"), ("b", "a"), ("b", "c"), ("c", "d"), ("d", "c")]

    components = strongly_connected_components(ids, arcs)

    assert components == [["a", "b"], ["c", "d"]]


def test_tarjan_survives_a_chain_longer_than_the_call_stack() -> None:
    ids = [str(n) for n in range(5_000)]
    arcs = list(zip(ids, ids[1:], strict=False))

    components = strongly_connected_components(ids, [*arcs, (ids[-1], ids[0])])

    assert components == [ids]


def test_short_side_chain_moves_to_its_reader() -> None:
    ids = ["load", "clean", "join", "lookup"]
    arcs = [("load", "clean"), ("clean", "join"), ("lookup", "join")]

    ranks, _ = rank_flow(ids, arcs)

    assert ranks == {"load": 0, "clean": 1, "join": 2, "lookup": 1}


def test_arc_that_closes_a_cycle_does_not_count() -> None:
    ranks, forward = rank_flow(["a", "b"], [("a", "b"), ("b", "a")])

    assert ranks == {"a": 0, "b": 1}
    assert forward == [0]


def test_components_follow_the_given_order() -> None:
    components = connected_components(["d", "c", "b", "a"], [("a", "d"), ("b", "c")])

    assert components == [["d", "a"], ["c", "b"]]
