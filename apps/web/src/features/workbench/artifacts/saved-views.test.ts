import { describe, expect, it } from "vitest";

import type { CanvasCard, ProjectView } from "@/lib/api";

import { bindViewResults, namedResultCards, pruneViews } from "./saved-views";

const VIEW: ProjectView = {
  id: "view-a",
  title: "Places",
  root: {
    kind: "split",
    id: "s0",
    axis: "row",
    ratio: 0.4,
    first: { kind: "leaf", pane_id: "pa" },
    second: { kind: "leaf", pane_id: "pb" },
  },
  panes: [
    { id: "pa", source: { kind: "card", card_id: "card-1" } },
    { id: "pb", source: { kind: "output", node_id: "step", port: "out" } },
  ],
  coordinator_kind: "none",
  coordinator_node_id: null,
  coordinator_port: null,
};

/** A named card that shows the output `pb` is saved on. */
const RESULT: CanvasCard = {
  id: "card-2",
  graph_id: null,
  title: "Verified places",
  position: { x: 10, y: 20 },
  source: { kind: "output", node_id: "step", port: "out" },
};

describe("namedResultCards", () => {
  it("moves an output pane to the named card that shows it", () => {
    const view = bindViewResults(VIEW, namedResultCards([RESULT]));

    expect(view.panes.map((pane) => pane.source)).toEqual([
      { kind: "card", card_id: "card-1" },
      { kind: "card", card_id: "card-2" },
    ]);
  });

  it.each<[string, CanvasCard[]]>([
    ["two named cards", [RESULT, { ...RESULT, id: "card-3" }]],
    [
      "a card with a projection",
      [
        {
          ...RESULT,
          source: {
            kind: "output",
            node_id: "step",
            port: "out",
            projection: { path: ["name"] },
          },
        },
      ],
    ],
    ["an unnamed card", [{ ...RESULT, title: "  " }]],
    [
      "a card on another port",
      [
        {
          ...RESULT,
          source: { kind: "output", node_id: "step", port: "other" },
        },
      ],
    ],
  ])("never guesses from %s", (_, cards) => {
    const view = bindViewResults(VIEW, namedResultCards(cards));

    expect(view).toBe(VIEW);
  });
});

describe("pruneViews", () => {
  it("returns the same Views when nothing they show was removed", () => {
    const views = [VIEW];

    const pruned = pruneViews(views, [], { nodeIds: new Set(["other"]) });

    expect(pruned).toBe(views);
  });

  it("drops a removed card's pane and collapses its split", () => {
    const pruned = pruneViews([VIEW], [], { cardIds: new Set(["card-1"]) });

    expect(pruned).toEqual([
      {
        ...VIEW,
        root: { kind: "leaf", pane_id: "pb" },
        panes: [VIEW.panes[1]],
      },
    ]);
  });

  it("moves a removed step's pane to the card that keeps its result", () => {
    const pruned = pruneViews([VIEW], [RESULT], { nodeIds: new Set(["step"]) });

    expect(pruned[0]?.panes[1]).toEqual({
      id: "pb",
      source: { kind: "card", card_id: "card-2" },
    });
  });

  it("drops a View with nothing left to show", () => {
    const pruned = pruneViews([VIEW], [], {
      nodeIds: new Set(["step"]),
      cardIds: new Set(["card-1"]),
    });

    expect(pruned).toEqual([]);
  });

  it("drops a live tool with its Graph, and a map the tool drew on", () => {
    const tool = {
      kind: "live-tool",
      graph_id: "atlas",
      target_map_pane_ids: ["pa"],
    } as const;
    const view = {
      ...VIEW,
      panes: [VIEW.panes[0]!, { id: "pb", source: tool }],
    };

    const withoutMap = pruneViews([view], [], { cardIds: new Set(["card-1"]) });
    const withoutGraph = pruneViews([view], [], {
      graphIds: new Set(["atlas"]),
    });

    expect(withoutMap[0]?.panes).toEqual([
      { id: "pb", source: { ...tool, target_map_pane_ids: [] } },
    ]);
    expect(withoutGraph[0]?.panes).toEqual([VIEW.panes[0]]);
  });

  it("keeps the other panes when the coordinator goes", () => {
    const review: ProjectView = {
      ...VIEW,
      coordinator_kind: "sequence-review",
      coordinator_node_id: "apply",
      coordinator_port: "items",
      panes: [
        VIEW.panes[0]!,
        { id: "pb", source: { kind: "review-slot", role: "output" } },
      ],
    };

    const pruned = pruneViews([review], [], { nodeIds: new Set(["apply"]) });

    expect(pruned).toEqual([
      {
        ...VIEW,
        panes: [VIEW.panes[0]],
        root: { kind: "leaf", pane_id: "pa" },
      },
    ]);
  });
});
