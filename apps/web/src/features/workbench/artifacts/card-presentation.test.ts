import { describe, expect, it } from "vitest";

import {
  ARTIFACT_CARD_EDGE_TYPE,
  CARD_INPUT_HANDLE_ID,
  ARTIFACT_CARD_NODE_TYPE,
  cardLayerFromPresentation,
  presentationFromCardLayer,
  type ArtifactCardEdge,
  type ArtifactCardNode,
} from "./card-presentation";
import type { ArtifactCardBinding } from "./artifact-interactions";
import {
  withoutCard,
  withoutCardEdgesFromNodes,
  withCardMode,
} from "./card-edits";
import { pruneSavedViews, type SavedPresentationView } from "./saved-views";

describe("shared presentation", () => {
  it("keeps a node-less artifact card reference through canvas load and save", () => {
    const reference = {
      artifact_id: "00000000-0000-0000-0000-0000000000bb",
      artifact_type: "table.data",
      schema_version: 1,
      content_hash: "c".repeat(64),
    };
    const loaded = cardLayerFromPresentation({
      views: [],
      cards: [
        {
          id: "artifact-card",
          position: { x: 40, y: 80 },
          artifact_ref: reference,
        },
      ],
      links: [],
      bindings: [],
      annotations: [],
    });
    const saved = presentationFromCardLayer(loaded);

    expect(saved.cards).toHaveLength(1);
    expect(saved.cards?.[0]?.artifact_ref).toEqual(reference);
    expect(saved.links).toEqual([]);
  });

  it("round-trips geometry and semantic source identity without runtime payload", () => {
    const nodes: ArtifactCardNode[] = [
      {
        id: "card-1",
        type: ARTIFACT_CARD_NODE_TYPE,
        position: { x: 412, y: -88 },
        data: {
          layout: {
            width: 560,
            bodyHeight: 240,
            appendixHeight: 420,
          },
          mode: "raw",
          ...({
            run: "do-not-persist-run",
            artifact: "do-not-persist-artifact",
            payload: "do-not-persist-payload",
            content_url: "https://private.example/artifact",
            onRemoveNode: () => undefined,
          } as Record<string, unknown>),
        },
      },
      {
        id: "card-2",
        type: ARTIFACT_CARD_NODE_TYPE,
        position: { x: 940, y: -88 },
        data: { layout: null, mode: "map" },
      },
    ];
    const edges: ArtifactCardEdge[] = [
      {
        id: "card-link-1",
        type: ARTIFACT_CARD_EDGE_TYPE,
        source: "source-node",
        target: "card-1",
        targetHandle: CARD_INPUT_HANDLE_ID,
        data: {
          sourcePortName: "features",
          ...({
            run: "do-not-persist-edge-run",
            artifacts: "do-not-persist-edge-artifacts",
            payload: "do-not-persist-edge-payload",
            content_url: "https://private.example/edge-artifact",
          } as Record<string, unknown>),
        },
      },
    ];
    const bindings: ArtifactCardBinding[] = [
      {
        id: "card-binding-1",
        sourceCardId: "card-1",
        targetCardId: "card-2",
        mappings: [
          { sourceField: "historical_name", targetField: "transliteration" },
          { sourceField: "district", targetField: "district" },
        ],
        effects: ["highlight", "focus"],
        emptySelection: "show_all",
      },
    ];

    const presentation = presentationFromCardLayer({
      views: [],
      nodes,
      edges,
      bindings,
      annotations: [],
    });

    expect(presentation).toEqual({
      views: [],
      cards: [
        {
          id: "card-1",
          position: { x: 412, y: -88 },
          layout: {
            width: 560,
            body_height: 240,
            appendix_height: 420,
          },
          mode: "raw",
        },
        {
          id: "card-2",
          position: { x: 940, y: -88 },
          layout: null,
          mode: "map",
        },
      ],
      links: [
        {
          id: "card-link-1",
          source_node_id: "source-node",
          source_port_name: "features",
          target_card_id: "card-1",
          projection: null,
          route_offset: null,
        },
      ],
      bindings: [
        {
          id: "card-binding-1",
          source_card_id: "card-1",
          target_card_id: "card-2",
          mappings: [
            {
              source_field: "historical_name",
              target_field: "transliteration",
            },
            { source_field: "district", target_field: "district" },
          ],
          effects: ["highlight", "focus"],
          empty_selection: "show_all",
        },
      ],
      annotations: [],
    });
    expect(JSON.stringify(presentation)).not.toContain("do-not-persist");
    expect(JSON.stringify(presentation)).not.toContain("private.example");

    expect(cardLayerFromPresentation(presentation)).toEqual({
      views: [],
      nodes: [
        {
          id: "card-1",
          type: ARTIFACT_CARD_NODE_TYPE,
          position: { x: 412, y: -88 },
          data: {
            layout: {
              width: 560,
              bodyHeight: 240,
              appendixHeight: 420,
            },
            mode: "raw",
            title: null,
          },
        },
        {
          id: "card-2",
          type: ARTIFACT_CARD_NODE_TYPE,
          position: { x: 940, y: -88 },
          data: { layout: null, mode: "map", title: null },
        },
      ],
      edges: [
        {
          id: "card-link-1",
          type: ARTIFACT_CARD_EDGE_TYPE,
          source: "source-node",
          target: "card-1",
          targetHandle: CARD_INPUT_HANDLE_ID,
          data: { sourcePortName: "features" },
        },
      ],
      bindings,
      annotations: [],
    });
  });

  it("round-trips presentation link projection and route offset", () => {
    const edges: ArtifactCardEdge[] = [
      {
        id: "card-link-1",
        type: ARTIFACT_CARD_EDGE_TYPE,
        source: "source-node",
        target: "card-1",
        targetHandle: CARD_INPUT_HANDLE_ID,
        data: {
          sourcePortName: "items",
          projection: { path: ["role"] },
          routeOffset: { x: 12, y: -8 },
        },
      },
    ];
    const presentation = presentationFromCardLayer({
      views: [],
      nodes: [
        {
          id: "card-1",
          type: ARTIFACT_CARD_NODE_TYPE,
          position: { x: 0, y: 0 },
          data: { layout: null, mode: null },
        },
      ],
      edges,
      bindings: [],
      annotations: [],
    });

    expect(presentation.links?.[0]).toEqual({
      id: "card-link-1",
      source_node_id: "source-node",
      source_port_name: "items",
      target_card_id: "card-1",
      projection: { path: ["role"] },
      route_offset: { x: 12, y: -8 },
    });

    expect(cardLayerFromPresentation(presentation).edges[0]?.data).toEqual({
      sourcePortName: "items",
      projection: { path: ["role"] },
      routeOffset: { x: 12, y: -8 },
    });
  });

  it("omits incomplete draft mappings and trims complete mappings", () => {
    const presentation = presentationFromCardLayer({
      views: [],
      nodes: [],
      edges: [],
      bindings: [
        {
          id: "card-binding-empty",
          sourceCardId: "card-source",
          targetCardId: "card-target",
          mappings: [
            { sourceField: "", targetField: "" },
            { sourceField: "source_only", targetField: "" },
            { sourceField: "   ", targetField: "target_only" },
          ],
          effects: ["highlight"],
          emptySelection: "show_all",
        },
        {
          id: "card-binding-complete",
          sourceCardId: "card-source",
          targetCardId: "card-target",
          mappings: [
            {
              sourceField: "  historical_name  ",
              targetField: "  transliteration  ",
            },
            { sourceField: "district", targetField: "district" },
          ],
          effects: ["focus"],
          emptySelection: "show_all",
        },
      ],
      annotations: [],
    });

    expect(presentation.bindings?.map((binding) => binding.mappings)).toEqual([
      [],
      [
        {
          source_field: "historical_name",
          target_field: "transliteration",
        },
        { source_field: "district", target_field: "district" },
      ],
    ]);
  });

  it("serializes card layout with API snake_case fields", () => {
    const presentation = presentationFromCardLayer({
      views: [],
      nodes: [
        {
          id: "card-1",
          type: ARTIFACT_CARD_NODE_TYPE,
          position: { x: 10, y: 20 },
          data: {
            layout: { width: 520, appendixHeight: 300 },
            mode: "map",
          },
        },
      ],
      edges: [],
      bindings: [],
      annotations: [],
    });

    expect(presentation.cards?.[0]?.layout).toEqual({
      width: 520,
      body_height: null,
      appendix_height: 300,
    });
  });

  it("preserves compact 150×75 artifact card layouts and caps oversized layouts at 1200×1200", () => {
    const compact = presentationFromCardLayer({
      views: [],
      nodes: [
        {
          id: "card-small",
          type: ARTIFACT_CARD_NODE_TYPE,
          position: { x: 0, y: 0 },
          data: {
            layout: { width: 150, bodyHeight: 75 },
            mode: "artifact",
          },
        },
        {
          id: "card-huge",
          type: ARTIFACT_CARD_NODE_TYPE,
          position: { x: 0, y: 0 },
          data: {
            layout: { width: 3000, bodyHeight: 3000 },
            mode: "artifact",
          },
        },
      ],
      edges: [],
      bindings: [],
      annotations: [],
    });

    expect(compact.cards?.[0]?.layout).toEqual({
      width: 150,
      body_height: 75,
      appendix_height: null,
    });
    expect(compact.cards?.[1]?.layout).toEqual({
      width: 1200,
      body_height: 1200,
      appendix_height: null,
    });

    const hydrated = cardLayerFromPresentation(compact);
    expect(hydrated.nodes[0]?.data.layout).toEqual({
      width: 150,
      bodyHeight: 75,
    });
    expect(hydrated.nodes[1]?.data.layout).toEqual({
      width: 1200,
      bodyHeight: 1200,
    });
  });

  it("hydrates API snake_case layout and drops invalid links", () => {
    const state = cardLayerFromPresentation({
      views: [],
      cards: [
        {
          id: "card-1",
          position: { x: 10, y: 20 },
          layout: {
            width: 520,
            body_height: null,
            appendix_height: 300,
          },
          mode: "map",
        },
        {
          id: "card-2",
          position: { x: -30, y: 44 },
          layout: null,
          mode: null,
        },
      ],
      links: [
        {
          id: "card-link-1",
          source_node_id: "source-a",
          source_port_name: "image",
          target_card_id: "card-1",
        },
        {
          id: "card-link-replacement",
          source_node_id: "source-b",
          source_port_name: "features",
          target_card_id: "card-1",
        },
        {
          id: "card-link-2",
          source_node_id: "source-d",
          source_port_name: "document",
          target_card_id: "card-2",
        },
        {
          id: "card-link-empty-port",
          source_node_id: "source-f",
          source_port_name: "",
          target_card_id: "card-2",
        },
        {
          id: "card-link-unknown-target",
          source_node_id: "source-e",
          source_port_name: "table",
          target_card_id: "card-missing",
        },
      ],
      bindings: [],
      annotations: [],
    });

    expect(state.nodes[0]?.data.layout).toEqual({
      width: 520,
      appendixHeight: 300,
    });
    expect(state.edges).toEqual([
      {
        id: "card-link-1",
        type: ARTIFACT_CARD_EDGE_TYPE,
        source: "source-a",
        target: "card-1",
        targetHandle: CARD_INPUT_HANDLE_ID,
        data: { sourcePortName: "image" },
      },
      {
        id: "card-link-2",
        type: ARTIFACT_CARD_EDGE_TYPE,
        source: "source-d",
        target: "card-2",
        targetHandle: CARD_INPUT_HANDLE_ID,
        data: { sourcePortName: "document" },
      },
    ]);
  });
});

describe("saved views in the presentation", () => {
  const VIEW: SavedPresentationView = {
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
  const CARD = {
    id: "card-1",
    position: { x: 0, y: 0 },
    artifact_ref: {
      artifact_id: "a",
      artifact_type: "table.data",
      schema_version: 1,
    },
  };

  function loaded() {
    return cardLayerFromPresentation({
      cards: [CARD],
      links: [],
      bindings: [],
      annotations: [],
      views: [VIEW],
    });
  }

  it("carries views through load, card edits and save", () => {
    const state = withCardMode(loaded(), "card-1", "table");
    expect(state.views).toEqual([VIEW]);
    expect(presentationFromCardLayer(state).views).toEqual([VIEW]);
  });

  it("keeps a sibling tool with a same-named local node and prunes its last explicit map", () => {
    const source = {
      kind: "live-tool",
      graph_id: "atlas",
      node_id: "step",
      target_map_pane_ids: ["pa"],
    } as const;
    const views = pruneSavedViews(
      [{ ...VIEW, panes: [VIEW.panes[0]!, { id: "pb", source }] }],
      { node: (id) => id === "step", card: (id) => id === "card-1" },
    );
    expect(views[0]?.panes).toEqual([
      { id: "pb", source: { ...source, target_map_pane_ids: [] } },
    ]);
  });

  it("drops a removed card's pane and collapses its split", () => {
    const state = withoutCard(loaded(), "card-1");
    expect(state.views).toEqual([
      {
        ...VIEW,
        root: { kind: "leaf", pane_id: "pb" },
        panes: [VIEW.panes[1]],
      },
    ]);
  });

  it("drops a removed step's pane, and a view with nothing left", () => {
    const state = withoutCardEdgesFromNodes(loaded(), ["step"]);
    expect(state.views[0]?.panes.map((pane) => pane.id)).toEqual(["pa"]);
    expect(
      pruneSavedViews(state.views, { card: (id) => id === "card-1" }),
    ).toEqual([]);
  });

  it("keeps independent panes when their coordinator goes, without changing untouched arrays", () => {
    const queue: SavedPresentationView = {
      ...VIEW,
      coordinator_kind: "decision-queue",
      coordinator_node_id: "apply",
    };
    const views = [queue];
    expect(pruneSavedViews(views, { node: (id) => id === "other" })).toBe(
      views,
    );
    expect(pruneSavedViews(views, { node: (id) => id === "apply" })).toEqual([
      VIEW,
    ]);
    const review: SavedPresentationView = {
      ...queue,
      coordinator_kind: "sequence-review",
      coordinator_port: "items",
      panes: [
        VIEW.panes[0]!,
        { id: "pb", source: { kind: "review-slot", role: "output" } },
      ],
    };
    expect(pruneSavedViews([review], { node: (id) => id === "apply" })).toEqual(
      [
        {
          ...VIEW,
          panes: [VIEW.panes[0]],
          root: { kind: "leaf", pane_id: "pa" },
        },
      ],
    );
  });

  it("loads an old output view through its named card and preserves it when rewired", () => {
    const target = {
      id: "card-2",
      title: "Verified places",
      position: { x: 10, y: 20 },
    };
    const link = {
      id: "feed",
      source_node_id: "step",
      source_port_name: "out",
      target_card_id: target.id,
    };
    const input = {
      cards: [CARD, target],
      links: [link],
      annotations: [],
      bindings: [],
      views: [VIEW],
    };
    const state = cardLayerFromPresentation(input);
    const expected = [
      {
        ...VIEW,
        panes: [
          VIEW.panes[0],
          { id: "pb", source: { kind: "card", card_id: target.id } },
        ],
      },
    ];
    expect(input.views[0]?.panes[1]?.source.kind).toBe("output");
    expect(state.views).toEqual(expected);
    const detached = withoutCardEdgesFromNodes({ ...state, views: [VIEW] }, [
      "step",
    ]);
    expect(detached.edges).toEqual([]);
    expect(detached.views).toEqual(expected);
    const reconnected = cardLayerFromPresentation({
      ...presentationFromCardLayer(detached),
      links: [{ ...link, source_node_id: "new-step" }],
    });
    expect(reconnected.views).toEqual(expected);
    expect(reconnected.edges[0]?.source).toBe("new-step");
    expect(withoutCard(reconnected, target.id).views[0]?.panes).toEqual([
      VIEW.panes[0],
    ]);
  });

  it("never guesses a card from an ambiguous, projected, unnamed or unrelated link", () => {
    const target = {
      id: "card-2",
      title: "Places",
      position: { x: 10, y: 20 },
    };
    const other = { ...target, id: "card-3", title: "Other result" };
    const link = {
      id: "feed",
      source_node_id: "step",
      source_port_name: "out",
      target_card_id: target.id,
    };
    for (const candidate of [
      {
        cards: [target, other],
        links: [link, { ...link, id: "also", target_card_id: other.id }],
      },
      {
        cards: [target],
        links: [{ ...link, projection: { path: ["name"] } }],
      },
      { cards: [{ ...target, title: "  " }], links: [link] },
      { cards: [target], links: [{ ...link, source_port_name: "other" }] },
    ]) {
      const state = cardLayerFromPresentation({
        ...candidate,
        cards: [CARD, ...candidate.cards],
        annotations: [],
        bindings: [],
        views: [VIEW],
      });
      expect(state.views).toEqual([VIEW]);
      expect(
        withoutCardEdgesFromNodes(state, ["step"]).views[0]?.panes,
      ).toEqual([VIEW.panes[0]]);
    }
  });

  it("never saves a view pane for a card the presentation no longer has", () => {
    const state = { ...loaded(), nodes: [] };
    expect(presentationFromCardLayer(state).views[0]?.panes).toEqual([
      VIEW.panes[1],
    ]);
  });
});
