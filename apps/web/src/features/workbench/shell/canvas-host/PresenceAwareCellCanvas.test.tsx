// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PresenceParticipant } from "../../collaboration/protocol";
import { ProjectRoomPresenceStore } from "../../collaboration/presence-store";
import type { CellCanvasProps } from "../../cell-canvas/CellCanvas";

const canvasProps = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../cell-canvas/CellCanvas", () => ({
  CellCanvas: (props: Record<string, unknown>) => {
    canvasProps.calls.push(props);
    return <div data-testid="canvas" />;
  },
}));

import {
  PresenceAwareCellCanvas,
  isInlineEditableTiffRegions,
} from "./PresenceAwareCellCanvas";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  canvasProps.calls.length = 0;
  document.body.replaceChildren();
});

function participant(sessionId: string, graphId: string): PresenceParticipant {
  return {
    project_room_session_id: sessionId,
    actor: {
      actor_id: `actor-${sessionId}`,
      display_name: "Ada",
      color: "teal",
    },
    graph_id: graphId,
    presence_sequence: 1,
    cursor: { x: 20, y: 40 },
    selected_node_ids: [],
    selected_edge_ids: [],
    activity: null,
    activity_target_ids: [],
    transient_node_positions: [],
  };
}

async function render(store: ProjectRoomPresenceStore, graphId: string | null) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(
      <PresenceAwareCellCanvas
        {...({} as Omit<CellCanvasProps, "remotePeers">)}
        presenceStore={store}
        localSessionId="local"
        graphId={graphId}
      />,
    );
  });
}

function lastCanvasProps() {
  return canvasProps.calls.at(-1)!;
}

describe("PresenceAwareCellCanvas", () => {
  it("hands the canvas the remote peers on the open graph", async () => {
    const store = new ProjectRoomPresenceStore();
    store.replaceParticipants(
      [
        participant("local", "graph"),
        participant("remote", "graph"),
        participant("elsewhere", "other"),
      ],
      "local",
    );
    await render(store, "graph");
    const props = lastCanvasProps();
    expect(props.remoteDragScope).toBe("graph");
    expect(
      (props.remotePeers as Array<{ sessionId: string }>).map(
        (peer) => peer.sessionId,
      ),
    ).toEqual(["remote"]);
    expect(props).not.toHaveProperty("presenceStore");
  });

  it("re-renders the canvas when presence changes", async () => {
    const store = new ProjectRoomPresenceStore();
    await render(store, "graph");
    expect(lastCanvasProps().remotePeers).toEqual([]);
    await act(async () => {
      store.replaceParticipants([participant("remote", "graph")], "local");
    });
    expect((lastCanvasProps().remotePeers as unknown[]).length).toBe(1);
  });

  it("shows no peers without an open graph", async () => {
    const store = new ProjectRoomPresenceStore();
    store.replaceParticipants([participant("remote", "graph")], "local");
    await render(store, null);
    expect(lastCanvasProps().remotePeers).toEqual([]);
  });
});

describe("isInlineEditableTiffRegions", () => {
  const ref = (artifact_type: string, schema_version = 1) => ({
    artifact_id: "a",
    artifact_type,
    schema_version,
  });

  it("accepts the two TIFF region types at version 1", () => {
    expect(isInlineEditableTiffRegions(ref("ocr.tiff_text_regions"))).toBe(
      true,
    );
    expect(isInlineEditableTiffRegions(ref("ocr.tiff_recognized_text"))).toBe(
      true,
    );
  });

  it("rejects other types and other versions", () => {
    expect(isInlineEditableTiffRegions(ref("scalar.text"))).toBe(false);
    expect(isInlineEditableTiffRegions(ref("ocr.tiff_text_regions", 2))).toBe(
      false,
    );
  });
});
