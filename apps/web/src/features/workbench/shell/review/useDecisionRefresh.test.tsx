// @vitest-environment jsdom

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import type { CollaborativeHead } from "@/lib/api";

import { renderHook } from "../../test/renderHook";
import { DECISION_DECISIONS_PORT } from "../stage/stage-sources";
import {
  confirmedDecisionsArtifactId,
  useDecisionRefresh,
  type UseDecisionRefreshInput,
} from "./useDecisionRefresh";
import {
  useSavedFreshness,
  type UseSavedFreshnessInput,
} from "../run/useSavedFreshness";

function makeHead(args: {
  readonly roomEpoch?: string;
  readonly sequence?: number;
  readonly graphId?: string;
  readonly nodeId?: string;
  readonly decisionsArtifactId?: string | null;
}): CollaborativeHead {
  const graphId = args.graphId ?? "g1";
  const nodeId = args.nodeId ?? "n1";
  const origins =
    args.decisionsArtifactId != null
      ? [
          {
            id: "origin-1",
            to_node: nodeId,
            to_port: DECISION_DECISIONS_PORT,
            collection_mode: "direct" as const,
            conversion_path: [],
            value: {
              artifact_id: args.decisionsArtifactId,
              artifact_type: "table.data",
              schema_version: 1,
            },
          },
        ]
      : [];
  return {
    project_id: "p1",
    room_epoch: args.roomEpoch ?? "epoch-1",
    collaboration_sequence: args.sequence ?? 4,
    checkpoint_sequence: 1,
    checkpoint_revision: 1,
    name: "Project",
    updated_at: "2026-08-07T10:00:00Z",
    document: {
      graphs: [
        {
          id: graphId,
          name: "Main",
          document: {
            schema_version: 7,
            nodes: [],
            edges: [],
            origins,
            agents: [],
            presentation: {
              views: [],
              viewers: [],
              links: [],
              bindings: [],
              annotations: [],
            },
          },
        },
      ],
    },
  };
}

describe("confirmedDecisionsArtifactId", () => {
  it("reads the confirmed room head for saved projects rather than optimistic local state", () => {
    const head = makeHead({ decisionsArtifactId: "art-server" });
    expect(
      confirmedDecisionsArtifactId({
        projectId: "p1",
        graphId: "g1",
        nodeId: "n1",
        head,
        localDecisionsArtifactId: "art-optimistic",
      }),
    ).toBe("art-server");
  });

  it("reads the local decisions origin for unsaved drafts", () => {
    expect(
      confirmedDecisionsArtifactId({
        projectId: null,
        graphId: null,
        nodeId: "n1",
        head: null,
        localDecisionsArtifactId: "art-draft",
      }),
    ).toBe("art-draft");
  });
});

describe("useDecisionRefresh", () => {
  function baseInput(
    overrides: Partial<UseDecisionRefreshInput> = {},
  ): UseDecisionRefreshInput {
    return {
      projectId: "p1",
      graphId: "g1",
      activeQueueNodeId: "n1",
      head: makeHead({ sequence: 4, decisionsArtifactId: "art-old" }),
      localDecisionsArtifactId: "art-new",
      hasPendingCommands: false,
      canRunSavedGraph: true,
      ownRunsOnOpenGraph: [],
      downstreamAllCheap: true,
      downstreamTargets: ["leaf-1"],
      runSelected: vi.fn(),
      ...overrides,
    };
  }

  it("waits until confirmed head covers epoch, sequence, and artifact id, then fires once", async () => {
    const runSelected = vi.fn();
    const initial = baseInput({ runSelected });
    const hook = await renderHook(useDecisionRefresh, initial);

    act(() => {
      hook.result.current.onCommitConfirmed({
        projectId: "p1",
        nodeId: "n1",
        graphId: "g1",
        targets: ["leaf-1"],
        receipt: {
          decisions_artifact_id: "art-new",
          room_epoch: "epoch-1",
          collaboration_sequence: 5,
        },
      });
    });

    // Head is still at seq 4 with art-old, so refresh stays armed and does not fire yet.
    expect(runSelected).not.toHaveBeenCalled();

    // Confirmed head catches up to epoch-1 / seq 5 with art-new.
    await hook.rerender({
      ...initial,
      head: makeHead({
        roomEpoch: "epoch-1",
        sequence: 5,
        decisionsArtifactId: "art-new",
      }),
    });
    expect(runSelected).toHaveBeenCalledTimes(1);
    expect(runSelected).toHaveBeenCalledWith(["leaf-1"]);

    // Subsequent unrelated renders never fire a second time.
    await hook.rerender({
      ...initial,
      head: makeHead({
        roomEpoch: "epoch-1",
        sequence: 6,
        decisionsArtifactId: "art-new",
      }),
    });
    expect(runSelected).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it("waits for its own target but ignores unrelated Runs", async () => {
    const runSelected = vi.fn();
    const initial = baseInput({
      runSelected,
      head: makeHead({
        roomEpoch: "epoch-1",
        sequence: 5,
        decisionsArtifactId: "art-new",
      }),
      ownRunsOnOpenGraph: [{ targets: [], progressSnapshot: ["leaf-1"] }],
    });
    const hook = await renderHook(useDecisionRefresh, initial);

    act(() =>
      hook.result.current.onCommitConfirmed({
        projectId: "p1",
        graphId: "g1",
        nodeId: "n1",
        targets: ["leaf-1"],
        receipt: {
          decisions_artifact_id: "art-new",
          room_epoch: "epoch-1",
          collaboration_sequence: 5,
        },
      }),
    );

    expect(runSelected).not.toHaveBeenCalled();

    await hook.rerender({
      ...initial,
      ownRunsOnOpenGraph: [
        {
          targets: [{ node_id: "other", call_path: [] }],
          progressSnapshot: ["other"],
        },
      ],
    });

    expect(runSelected).toHaveBeenCalledExactlyOnceWith(["leaf-1"]);
    await hook.unmount();
  });

  it("cancels an armed refresh when the room epoch resets before firing", async () => {
    const runSelected = vi.fn();
    const initial = baseInput({
      runSelected,
      ownRunsOnOpenGraph: [
        {
          targets: [{ node_id: "leaf-1", call_path: [] }],
          progressSnapshot: [],
        },
      ],
    });
    const hook = await renderHook(useDecisionRefresh, initial);

    act(() => {
      hook.result.current.onCommitConfirmed({
        projectId: "p1",
        nodeId: "n1",
        graphId: "g1",
        targets: ["leaf-1"],
        receipt: {
          decisions_artifact_id: "art-new",
          room_epoch: "epoch-1",
          collaboration_sequence: 5,
        },
      });
    });

    await hook.rerender({
      ...initial,
      ownRunsOnOpenGraph: [],
      head: makeHead({
        roomEpoch: "epoch-2",
        sequence: 5,
        decisionsArtifactId: "art-new",
      }),
    });
    expect(runSelected).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it("drops a queued refresh when the active graph changes before effect flush", async () => {
    const runSelected = vi.fn();
    const initial = baseInput({
      runSelected,
      head: makeHead({
        roomEpoch: "epoch-1",
        sequence: 5,
        decisionsArtifactId: "art-new",
      }),
    });
    const hook = await renderHook(useDecisionRefresh, initial);

    // Queue a ready commit in graph g1 and switch to graph g2 in the same act
    // before effects flush: runSelected must not fire against g2.
    await act(async () => {
      hook.result.current.onCommitConfirmed({
        projectId: "p1",
        nodeId: "n1",
        graphId: "g1",
        targets: ["leaf-1"],
        receipt: {
          decisions_artifact_id: "art-new",
          room_epoch: "epoch-1",
          collaboration_sequence: 5,
        },
      });
      await hook.rerender({
        ...initial,
        graphId: "g2",
        head: makeHead({
          graphId: "g2",
          roomEpoch: "epoch-1",
          sequence: 5,
          decisionsArtifactId: "art-new",
        }),
        downstreamTargets: ["leaf-g2"],
      });
    });

    expect(runSelected).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it("serializes rapid back-to-back saves while a Run launch is still in flight", async () => {
    let resolveFirstLaunch!: () => void;
    const firstLaunch = new Promise<void>((resolve) => {
      resolveFirstLaunch = resolve;
    });
    const runSelected = vi
      .fn<(nodeIds: readonly string[]) => Promise<void>>()
      .mockImplementationOnce(() => firstLaunch)
      .mockResolvedValue(undefined);

    const initial = baseInput({
      runSelected,
      head: makeHead({
        roomEpoch: "epoch-1",
        sequence: 5,
        decisionsArtifactId: "art-1",
      }),
    });
    const hook = await renderHook(useDecisionRefresh, initial);

    act(() => {
      hook.result.current.onCommitConfirmed({
        projectId: "p1",
        nodeId: "n1",
        graphId: "g1",
        targets: ["leaf-1"],
        receipt: {
          decisions_artifact_id: "art-1",
          room_epoch: "epoch-1",
          collaboration_sequence: 5,
        },
      });
    });
    expect(runSelected).toHaveBeenCalledTimes(1);

    // A second save lands while startRun() for the first is still pending.
    await hook.rerender({
      ...initial,
      head: makeHead({
        roomEpoch: "epoch-1",
        sequence: 6,
        decisionsArtifactId: "art-2",
      }),
    });
    act(() => {
      hook.result.current.onCommitConfirmed({
        projectId: "p1",
        nodeId: "n1",
        graphId: "g1",
        targets: ["leaf-1"],
        receipt: {
          decisions_artifact_id: "art-2",
          room_epoch: "epoch-1",
          collaboration_sequence: 6,
        },
      });
    });
    // Must not start an overlapping Run while the first launch is still pending.
    expect(runSelected).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirstLaunch();
      await Promise.resolve();
    });
    expect(runSelected).toHaveBeenCalledTimes(2);
    await hook.unmount();
  });
});

describe("useSavedFreshness", () => {
  it("clears staleness on graph switch and drops late saves for departed graphs", async () => {
    const initial: UseSavedFreshnessInput = {
      graphId: "g1",
      states: {},
    };
    const hook = await renderHook(useSavedFreshness, initial);

    act(() => {
      hook.result.current.recordSaved("g1", "decisions", ["n1", "n2"]);
    });
    expect(hook.result.current.saved.get("n1")).toBe("decisions");
    expect(hook.result.current.saved.get("n2")).toBe("decisions");

    await hook.rerender({ graphId: "g2", states: {} });
    expect(hook.result.current.saved.size).toBe(0);

    // Late save for departed graph g1 is ignored.
    act(() => {
      hook.result.current.recordSaved("g1", "decisions", ["n1"]);
    });
    expect(hook.result.current.saved.size).toBe(0);
    await hook.unmount();
  });
});
