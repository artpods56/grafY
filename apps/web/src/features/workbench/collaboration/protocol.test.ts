import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

import { emptyCanvasDocument } from "../authoring/graph-document";
import { instanceKeyText, parseServerRoomMessage } from "./protocol";

function roomReady(overrides: Record<string, unknown> = {}) {
  return {
    protocol_version: 3,
    type: "room.ready",
    workspace_id: "workspace",
    project_id: "project",
    project_room_session_id: "session",
    actor: { actor_id: "actor", display_name: "Ada", color: "teal" },
    capabilities: {
      capabilities: ["view_project"],
      authorization_version: 1,
    },
    head: {
      project_id: "project",
      room_epoch: "epoch",
      collaboration_sequence: 0,
      checkpoint_sequence: 0,
      checkpoint_revision: 1,
      name: "Project",
      updated_at: "2026-08-07T10:00:00Z",
      document: emptyCanvasDocument(),
    },
    participants: [],
    active_runs: [],
    instances: [],
    registry_marker: "builtin",
    ...overrides,
  };
}

function progressFrame(
  sequence: number,
  overrides: Record<string, unknown> = {},
) {
  return {
    protocol_version: 3,
    type: "node.progress",
    instance: {
      project_id: "project",
      call_path: [],
      node_id: "ocr",
      map_index: null,
    },
    fingerprint: "fp",
    computation_id: "computation",
    sequence,
    message: `step ${sequence}`,
    current: sequence,
    total: 4,
    invocation_path: [],
    ...overrides,
  };
}

/** What the server's own contract test writes. */
const SERVER_READY = readFileSync(
  path.resolve(
    __dirname,
    "../../../../../api/tests/features/collaboration/fixtures/project_room_ready.v3.json",
  ),
  "utf8",
);

describe("parseServerRoomMessage room.ready", () => {
  it("reads the frame the server's contract fixture holds", () => {
    const frame = JSON.parse(SERVER_READY);

    const parsed = parseServerRoomMessage(frame);

    if (parsed?.type !== "room.ready") throw new Error("not ready");
    expect(parsed.head).toEqual(frame.head);
    expect(parsed.participants).toHaveLength(2);
    expect(parsed.participants[1]).not.toHaveProperty("graph_id");
    expect(parsed.active_runs.map((run) => run.scope_graph_id)).toEqual([
      "flow",
    ]);
    expect(parsed.instances).toHaveLength(2);
    for (const instance of parsed.instances)
      expect(instance).not.toHaveProperty("graph_id");
    expect(new Set(parsed.instances.map(instanceKeyText)).size).toBe(2);
  });

  it("refuses the frame of a server that still speaks protocol 2", () => {
    const parsed = parseServerRoomMessage(roomReady({ protocol_version: 2 }));

    expect(parsed).toBeNull();
  });

  it("refuses a head that is not one canvas", () => {
    const { document, ...head } = roomReady().head;
    const { notes: _notes, ...withoutNotes } = document;

    const parsed = [{ graphs: [] }, withoutNotes].map((canvas) =>
      parseServerRoomMessage(
        roomReady({ head: { ...head, document: canvas } }),
      ),
    );

    expect(parsed).toEqual([null, null]);
  });

  it("reads a Run of picked steps as a Run without a Graph", () => {
    const run = {
      run_id: "run",
      scope_graph_id: null,
      targets: [{ node_id: "ocr", call_path: [] }],
      starter: null,
      started_at: "2026-08-07T10:00:00Z",
      cancellable: true,
    };

    const parsed = parseServerRoomMessage({
      protocol_version: 3,
      type: "run.started",
      run,
    });

    expect(parsed).toEqual({ protocol_version: 3, type: "run.started", run });
  });
});

describe("parseServerRoomMessage room.ready node_progress", () => {
  it("reads a missing or null list as no frames", () => {
    const omitted = parseServerRoomMessage(roomReady());
    const explicitNull = parseServerRoomMessage(
      roomReady({ node_progress: null }),
    );
    expect(omitted?.type).toBe("room.ready");
    expect(explicitNull?.type).toBe("room.ready");
    if (omitted?.type !== "room.ready" || explicitNull?.type !== "room.ready") {
      return;
    }
    expect(omitted.node_progress).toEqual([]);
    expect(explicitNull.node_progress).toEqual([]);
  });

  it("keeps replay frames in the order the server sent them", () => {
    const parsed = parseServerRoomMessage(
      roomReady({
        node_progress: [progressFrame(1), progressFrame(2, { current: 2 })],
      }),
    );
    expect(parsed?.type).toBe("room.ready");
    if (parsed?.type !== "room.ready") return;
    expect(parsed.node_progress?.map((frame) => frame.sequence)).toEqual([
      1, 2,
    ]);
    expect(parsed.node_progress?.[1]?.message).toBe("step 2");
  });

  it("rejects the ready frame when one progress frame is not a progress message", () => {
    expect(
      parseServerRoomMessage(
        roomReady({ node_progress: [progressFrame(1), { type: "nope" }] }),
      ),
    ).toBeNull();
    expect(
      parseServerRoomMessage(roomReady({ node_progress: "later" })),
    ).toBeNull();
  });

  it("still parses a live node.progress frame on its own", () => {
    const parsed = parseServerRoomMessage(progressFrame(3));
    expect(parsed).toMatchObject({
      type: "node.progress",
      sequence: 3,
      message: "step 3",
    });
  });

  it("reads what a frame counts, and an older frame as counting nothing", () => {
    expect(
      parseServerRoomMessage(
        progressFrame(4, { unit: "items", message: "items", total: 200 }),
      ),
    ).toMatchObject({ unit: "items", invocation_path: [] });
    expect(parseServerRoomMessage(progressFrame(3))).toMatchObject({
      unit: null,
    });
    expect(parseServerRoomMessage(progressFrame(3, { unit: "" }))).toBeNull();
    expect(
      parseServerRoomMessage(progressFrame(3, { unit: "x".repeat(33) })),
    ).toBeNull();
  });
});

describe("parseServerRoomMessage failure codes", () => {
  const failed = {
    project_id: "project",
    call_path: [],
    node_id: "ocr",
    map_index: null,
    state: "failed",
    fingerprint: "fp",
    last_result_fingerprint: null,
    error: "Node 'ocr' could not build the service (NodeSecretUnavailable)",
  };

  it("reads an instance's error_code and error_detail", () => {
    const parsed = parseServerRoomMessage(
      roomReady({
        instances: [
          {
            ...failed,
            error_code: "missing_key",
            error_detail: { secret_name: "api_key", node_id: "mistral" },
          },
        ],
      }),
    );
    if (parsed?.type !== "room.ready") throw new Error("not ready");
    expect(parsed.instances[0]).toMatchObject({
      error_code: "missing_key",
      error_detail: { secret_name: "api_key", node_id: "mistral" },
    });
  });

  it("reads a pre-0007 failure, or a malformed detail, as null without refusing the frame", () => {
    const parsed = parseServerRoomMessage(
      roomReady({
        instances: [failed, { ...failed, node_id: "b", error_detail: [1] }],
      }),
    );
    if (parsed?.type !== "room.ready") throw new Error("not ready");
    expect(parsed.instances.map((item) => item.error_code)).toEqual([
      null,
      null,
    ]);
    expect(parsed.instances[1]?.error_detail).toBeNull();
  });

  it("keeps an unknown code as written so the reader can call it internal", () => {
    const parsed = parseServerRoomMessage({
      protocol_version: 3,
      type: "run.finished",
      run_id: "run",
      status: "failed",
      error: "boom",
      error_code: "something_new",
      error_detail: { failed_steps: 2 },
    });
    expect(parsed).toMatchObject({
      type: "run.finished",
      error_code: "something_new",
      error_detail: { failed_steps: 2 },
    });
  });
});
