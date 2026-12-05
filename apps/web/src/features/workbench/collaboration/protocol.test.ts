import { describe, expect, it } from "vitest";

import { parseServerRoomMessage } from "./protocol";

function roomReady(overrides: Record<string, unknown> = {}) {
  return {
    protocol_version: 1,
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
      document: {
        graphs: [
          {
            id: "graph",
            name: "Main",
            document: { nodes: [], edges: [], origins: [] },
          },
        ],
      },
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
    protocol_version: 1,
    type: "node.progress",
    instance: {
      project_id: "project",
      graph_id: "graph",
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
});

describe("parseServerRoomMessage failure codes and progress units", () => {
  const failedInstance = {
    project_id: "project",
    graph_id: "graph",
    call_path: [],
    node_id: "ocr",
    map_index: null,
    state: "failed",
    fingerprint: "fp",
    last_result_fingerprint: null,
    error: "The OCR engine could not read the file.",
  };

  it("reads the code and detail a failed instance carries", () => {
    const parsed = parseServerRoomMessage(
      roomReady({
        instances: [
          {
            ...failedInstance,
            error_code: "missing_key",
            error_detail: { secret_name: "api_key" },
          },
        ],
      }),
    );
    expect(parsed).toMatchObject({
      type: "room.ready",
      instances: [
        {
          error_code: "missing_key",
          error_detail: { secret_name: "api_key" },
        },
      ],
    });
  });

  it("reads an instance without codes as none, not as a bad frame", () => {
    const parsed = parseServerRoomMessage(
      roomReady({ instances: [failedInstance] }),
    );
    expect(parsed).toMatchObject({
      type: "room.ready",
      instances: [{ error_code: null, error_detail: null }],
    });
  });

  it("reads a code the client does not know as none", () => {
    const parsed = parseServerRoomMessage(
      roomReady({
        instances: [{ ...failedInstance, error_code: "gone_wrong" }],
      }),
    );
    expect(parsed).toMatchObject({
      type: "room.ready",
      instances: [{ error_code: null, error_detail: null }],
    });
  });

  it("reads the code a finished Run failed with", () => {
    const parsed = parseServerRoomMessage({
      protocol_version: 1,
      type: "run.finished",
      run_id: "run-1",
      status: "failed",
      error: "The steps said this.",
      error_code: "key_rejected",
      error_detail: { provider: "Mistral", status: 401 },
    });
    expect(parsed).toMatchObject({
      type: "run.finished",
      error_code: "key_rejected",
      error_detail: { provider: "Mistral" },
    });
  });

  it("reads a finished Run without codes as none", () => {
    const parsed = parseServerRoomMessage({
      protocol_version: 1,
      type: "run.finished",
      run_id: "run-1",
      status: "failed",
      error: "The steps said this.",
    });
    expect(parsed).toMatchObject({
      type: "run.finished",
      error_code: null,
      error_detail: null,
    });
  });

  it("keeps what a progress frame counts", () => {
    const parsed = parseServerRoomMessage(
      progressFrame(3, { message: "items", unit: "items" }),
    );
    expect(parsed).toMatchObject({ type: "node.progress", unit: "items" });
  });

  it("reads a progress frame without a unit as none", () => {
    const parsed = parseServerRoomMessage(progressFrame(3));
    expect(parsed).toMatchObject({ type: "node.progress", unit: null });
  });

  it("rejects a progress frame whose unit is not a word", () => {
    expect(parseServerRoomMessage(progressFrame(3, { unit: 3 }))).toBeNull();
  });
});
