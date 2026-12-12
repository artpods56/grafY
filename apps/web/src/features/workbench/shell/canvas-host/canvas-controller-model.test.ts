import { describe, expect, it } from "vitest";

import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import { ARTIFACT_CARD_OUTPUT_HANDLE } from "../../artifacts/artifact-connections";
import type { ContextualDiscoverySession } from "../../cell-canvas/ContextualNodeDiscovery";
import {
  portAnchorCenter,
  type CellCardModel,
  type CellPort,
} from "../../cell-canvas/cell-model";
import {
  artifactViewerLayerChanged,
  cleanupLead,
  cleanupUndoLead,
  discoveryAnchor,
  plugIdOnPort,
} from "./canvas-controller-model";

function port(
  id: string,
  direction: CellPort["direction"],
  rowOffset: number,
): CellPort {
  return {
    id,
    name: id,
    direction,
    rowOffset,
    artifactTypeId: "scalar.text",
    shape: "one",
  };
}

const card: CellCardModel = {
  id: "card-1",
  title: "Read a spreadsheet",
  subtitle: "",
  col: 4,
  row: 2,
  widthCells: 8,
  heightCells: 6,
  ports: [
    port("table", "output", 1),
    port("items", "input", 1),
    port("items::plug-2", "input", 2),
    port(ARTIFACT_CARD_OUTPUT_HANDLE, "output", 3),
  ],
};

function session(
  sourceEndpoint: ContextualDiscoverySession["sourceEndpoint"],
): ContextualDiscoverySession {
  return {
    graphId: "graph-1",
    sourceNodeId: "card-1",
    sourceEndpoint,
    sourcePortTitle: "",
    direction: "downstream",
    slot: { col: 0, row: 0, widthCells: 1, heightCells: 1 },
    candidates: [],
  };
}

function portEndpoint(
  portName: string,
  direction: CellPort["direction"],
  plugId?: string,
): ContextualDiscoverySession["sourceEndpoint"] {
  return {
    kind: "port",
    portName,
    plugId,
    direction,
    meta: {},
  } as unknown as ContextualDiscoverySession["sourceEndpoint"];
}

describe("discoveryAnchor", () => {
  it("hangs a wire's list from the port it left, on the side it left", () => {
    const anchor = discoveryAnchor(
      [card],
      session(portEndpoint("table", "output")),
      false,
    );
    const table = card.ports[0]!;

    expect(anchor).toEqual({
      port: table,
      point: portAnchorCenter(card, table, false),
    });
    expect(
      discoveryAnchor([card], session(portEndpoint("table", "input")), false),
    ).toBeNull();
  });

  it("names a plug the way the canvas does, port then plug", () => {
    const anchor = discoveryAnchor(
      [card],
      session(portEndpoint("items", "input", "plug-2")),
      true,
    );

    expect(anchor?.port.id).toBe("items::plug-2");
    expect(anchor?.point).toEqual(portAnchorCenter(card, card.ports[2]!, true));
  });

  it("hangs an artifact card's list from its output, and a swap from nothing", () => {
    expect(
      discoveryAnchor([card], session({ kind: "artifact-card" }), false)?.port
        .id,
    ).toBe(ARTIFACT_CARD_OUTPUT_HANDLE);
    expect(
      discoveryAnchor([card], session({ kind: "node" }), false),
    ).toBeNull();
    expect(
      discoveryAnchor([], session(portEndpoint("table", "output")), false),
    ).toBeNull();
  });
});

describe("plugIdOnPort", () => {
  it("drops the port name the canvas puts before a plug", () => {
    expect(plugIdOnPort("items", "items::plug-2")).toBe("plug-2");
    expect(plugIdOnPort("items", "plug-2")).toBe("plug-2");
    expect(plugIdOnPort("items", "other::plug-2")).toBe("other::plug-2");
  });
});

describe("artifactViewerLayerChanged", () => {
  const node = { id: "card" } as ArtifactViewerCanvasState["nodes"][number];
  const edge = { id: "feed" } as ArtifactViewerCanvasState["edges"][number];
  const note = {
    id: "note",
  } as ArtifactViewerCanvasState["annotations"][number];
  const current: ArtifactViewerCanvasState = {
    views: [],
    nodes: [node],
    edges: [edge],
    bindings: [],
    annotations: [note],
  };

  it("sees a replaced card, feed or note, and nothing else", () => {
    expect(artifactViewerLayerChanged(current, { ...current })).toBe(false);
    expect(
      artifactViewerLayerChanged(current, { ...current, nodes: [{ ...node }] }),
    ).toBe(true);
    expect(
      artifactViewerLayerChanged(current, { ...current, edges: [{ ...edge }] }),
    ).toBe(true);
    expect(
      artifactViewerLayerChanged(current, {
        ...current,
        annotations: [{ ...note }],
      }),
    ).toBe(true);
  });
});

describe("clean-up toasts", () => {
  it("say what a clean-up moved", () => {
    expect(
      cleanupLead("selected", { affectedCardCount: 3, experimentCount: 2 }),
    ).toBe("Tidied 3 selected cards");
    expect(
      cleanupLead("all", { affectedCardCount: 1, experimentCount: 0 }),
    ).toBe("Cleaned up 1 card");
    expect(
      cleanupLead("all", { affectedCardCount: 5, experimentCount: 0 }),
    ).toBe("Cleaned up 5 cards");
    expect(
      cleanupLead("all", { affectedCardCount: 5, experimentCount: 1 }),
    ).toBe("Cleaned up 5 cards across 1 experiment");
    expect(
      cleanupLead("all", { affectedCardCount: 5, experimentCount: 3 }),
    ).toBe("Cleaned up 5 cards across 3 experiments");
  });

  it("count the steps left to the first layout", () => {
    expect(cleanupUndoLead(1)).toBe(
      "Undid last cleanup · 1 step to initial layout",
    );
    expect(cleanupUndoLead(4)).toBe(
      "Undid last cleanup · 4 steps to initial layout",
    );
  });
});
