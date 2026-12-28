// @vitest-environment jsdom

import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef, NodeRegistry, CanvasNode } from "@/lib/api";

import { createWorkflowNodeData } from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import { renderHook } from "../../test/renderHook";
import type { WorkbenchToastManager } from "../notices/NoticeHost";
import { TABLE_APPLY_DECISIONS_OPERATOR_ID } from "./stage-sources";
import type { PaneSource } from "./stage-types";
import {
  useStartTableReview,
  type UseStartTableReviewInput,
} from "./useStartTableReview";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({
  getArtifactTableSchema: vi.fn(),
  getArtifactTablePage: vi.fn(),
  getInstanceResult: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  getArtifactTableSchema: api.getArtifactTableSchema,
  getArtifactTablePage: api.getArtifactTablePage,
}));
vi.mock("@/lib/api/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/runs")>()),
  getInstanceResult: api.getInstanceResult,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const ARTIFACT: ArtifactRef = {
  artifact_id: "art-1",
  artifact_type: "table.data",
  schema_version: 1,
  content_hash: null,
};

const OUTPUT_SOURCE: PaneSource = {
  kind: "output",
  nodeId: "table",
  port: "table",
};

const SCHEMA = {
  columns: [
    { id: "seat_id", title: "Seat", value_type: "text" },
    { id: "name", title: "Name", value_type: "text" },
  ],
  total_rows: 2,
};

const PAGE = {
  rows: [
    { seat_id: { display: "a" }, name: { display: "Alpha" } },
    { seat_id: { display: "b" }, name: { display: "Beta" } },
  ],
};

function reviewNode(id: string): CanvasNode {
  return {
    id,
    kind: "builtin",
    operator_id: TABLE_APPLY_DECISIONS_OPERATOR_ID,
    operator_version: 1,
    position: { x: 0, y: 0 },
    artifact_type_bindings: [],
    input_plugs: [],
    config: {},
    refresh_generation: 0,
  };
}

const DECISION_SPEC = nodeSpecFixture({
  operator_id: TABLE_APPLY_DECISIONS_OPERATOR_ID,
});

interface Harness {
  readonly props: (
    overrides?: Partial<UseStartTableReviewInput>,
  ) => UseStartTableReviewInput;
  readonly newStepBeside: ReturnType<typeof vi.fn>;
  readonly applyAuthoringCommands: ReturnType<typeof vi.fn>;
  readonly toastAdd: ReturnType<typeof vi.fn>;
  readonly openStageDecisionQueue: ReturnType<typeof vi.fn>;
  readonly clearEmptyReview: ReturnType<typeof vi.fn>;
}

function makeHarness(): Harness {
  const newStepBeside = vi.fn(() => reviewNode("decide-new"));
  const applyAuthoringCommands = vi.fn();
  const toastAdd = vi.fn();
  const openStageDecisionQueue = vi.fn();
  const clearEmptyReview = vi.fn();
  const props = (
    overrides: Partial<UseStartTableReviewInput> = {},
  ): UseStartTableReviewInput => ({
    workspaceId: "ws",
    projectId: "p1",
    openGraphId: "g1",
    canEditProject: true,
    localAuthoringEnabled: true,
    nodes: [],
    edges: [],
    cardLayer: { nodes: [], edges: [] },
    registry: {
      nodes: [DECISION_SPEC],
      artifact_types: [],
    } as unknown as NodeRegistry,
    openMapPaneInStage: { kind: "card", cardId: "card-map" },
    newStepBeside,
    applyAuthoringCommands,
    toastManager: { add: toastAdd } as unknown as WorkbenchToastManager,
    openStageDecisionQueue,
    clearEmptyReview,
    ...overrides,
  });
  return {
    props,
    newStepBeside,
    applyAuthoringCommands,
    toastAdd,
    openStageDecisionQueue,
    clearEmptyReview,
  };
}

async function flush() {
  await React.act(async () => {
    await Promise.resolve();
  });
}

describe("useStartTableReview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("ignores concurrent starts while one is in flight", async () => {
    const harness = makeHarness();
    const schema = deferred<typeof SCHEMA>();
    const page = deferred<typeof PAGE>();
    api.getArtifactTableSchema.mockReturnValue(schema.promise);
    api.getArtifactTablePage.mockReturnValue(page.promise);

    const rendered = await renderHook(
      (props: UseStartTableReviewInput) => useStartTableReview(props),
      harness.props(),
    );

    await React.act(async () => {
      rendered.result.current.startTableReview(OUTPUT_SOURCE, ARTIFACT);
      rendered.result.current.startTableReview(OUTPUT_SOURCE, ARTIFACT);
    });
    expect(rendered.result.current.starting).toBe(true);
    expect(harness.newStepBeside).not.toHaveBeenCalled();

    await React.act(async () => {
      schema.resolve(SCHEMA);
      page.resolve(PAGE);
    });
    await flush();

    expect(rendered.result.current.starting).toBe(false);
    expect(api.getArtifactTablePage).toHaveBeenCalledWith(
      "ws",
      "art-1",
      0,
      64,
      ["seat_id", "name"],
      255,
    );
    // One start only: the second click was swallowed by the in-flight lock.
    expect(harness.newStepBeside).toHaveBeenCalledTimes(1);
    expect(harness.newStepBeside).toHaveBeenCalledWith(
      DECISION_SPEC,
      "table",
      {},
    );
    expect(harness.applyAuthoringCommands).toHaveBeenCalledTimes(1);
    const commands = harness.applyAuthoringCommands.mock.calls[0]?.[0] as {
      kind: string;
      node?: { id: string; config: Record<string, unknown> };
    }[];
    expect(commands[0]?.kind).toBe("add_node");
    expect(commands[0]?.node?.id).toBe("decide-new");
    // The suggested config from the schema sample made it onto the step.
    expect(commands[0]?.node?.config.key_column).toBe("seat_id");
    expect(harness.toastAdd).toHaveBeenCalledWith({
      title: "Review decisions added",
      description:
        "Edits update downstream steps while the original output stays untouched.",
      type: "info",
    });
    expect(harness.clearEmptyReview).toHaveBeenCalledTimes(1);
    expect(harness.openStageDecisionQueue).toHaveBeenCalledTimes(1);
    expect(harness.openStageDecisionQueue).toHaveBeenCalledWith(
      "decide-new",
      {
        kind: "card",
        cardId: "card-map",
      },
      false,
    );
  });

  it("reads ordinal hints independently on the two paired outputs", async () => {
    const harness = makeHarness();
    const port = (name: string) =>
      artifactPortFixture({
        name,
        direction: "output",
        artifact_type: { id: "table.data", schema_version: 1 },
      });
    const spec = nodeSpecFixture({
      operator_id: "external.producer",
      outputs: [
        {
          ...port("table"),
          review: {
            key_column: "seat_id",
            candidate_port: "proposals",
            ignored_item_columns: [],
            ignored_candidate_columns: [],
          },
        },
        port("proposals"),
      ],
    });
    const ordinal = (id: string) => ({
      id,
      title: id,
      value_type: "integer",
      identity_hint: "ordinal",
    });
    api.getArtifactTableSchema
      .mockResolvedValueOnce({
        ...SCHEMA,
        columns: [...SCHEMA.columns, ordinal("order")],
      })
      .mockResolvedValueOnce({ columns: [ordinal("position")] });
    api.getArtifactTablePage.mockResolvedValue(PAGE);
    api.getInstanceResult.mockResolvedValue({
      outputs: { proposals: { ...ARTIFACT, artifact_id: "candidates" } },
    });
    const rendered = await renderHook(
      (props: UseStartTableReviewInput) => useStartTableReview(props),
      harness.props({
        nodes: [
          {
            id: "table",
            position: { x: 0, y: 0 },
            data: createWorkflowNodeData(spec),
          },
        ],
      }),
    );
    await React.act(async () =>
      rendered.result.current.startTableReview(OUTPUT_SOURCE, ARTIFACT),
    );
    expect(api.getArtifactTableSchema).toHaveBeenLastCalledWith(
      "ws",
      "candidates",
    );
    expect(harness.applyAuthoringCommands).toHaveBeenCalledWith([
      expect.objectContaining({
        node: expect.objectContaining({
          config: expect.objectContaining({
            key_column: "seat_id",
            ignored_item_columns: ["order"],
            ignored_candidate_columns: ["position"],
          }),
        }),
      }),
      expect.objectContaining({ kind: "add_edge" }),
      expect.objectContaining({
        edge: expect.objectContaining({
          from_port: "proposals",
          to_port: "candidates",
        }),
      }),
    ]);
    expect(harness.openStageDecisionQueue).toHaveBeenCalledWith(
      "decide-new",
      { kind: "card", cardId: "card-map" },
      true,
    );
  });

  it("still inserts the step when the schema lookup fails", async () => {
    const harness = makeHarness();
    api.getArtifactTableSchema.mockRejectedValue(new Error("boom"));
    api.getArtifactTablePage.mockReturnValue(deferred<typeof PAGE>().promise);

    const rendered = await renderHook(
      (props: UseStartTableReviewInput) => useStartTableReview(props),
      harness.props({ openMapPaneInStage: null }),
    );

    await React.act(async () => {
      rendered.result.current.startTableReview(OUTPUT_SOURCE, ARTIFACT);
    });
    await flush();

    expect(harness.applyAuthoringCommands).toHaveBeenCalledTimes(1);
    const commands = harness.applyAuthoringCommands.mock.calls[0]?.[0] as {
      kind: string;
      node?: { config: Record<string, unknown> };
    }[];
    expect(commands[0]?.node?.config).toEqual({});
    expect(harness.openStageDecisionQueue).toHaveBeenCalledWith(
      "decide-new",
      null,
      false,
    );
    expect(harness.toastAdd).toHaveBeenCalledTimes(1);
    expect(rendered.result.current.starting).toBe(false);
  });

  it("discards the completion when the graph switched mid-fetch", async () => {
    const harness = makeHarness();
    const schema = deferred<typeof SCHEMA>();
    const page = deferred<typeof PAGE>();
    api.getArtifactTableSchema.mockReturnValue(schema.promise);
    api.getArtifactTablePage.mockReturnValue(page.promise);

    const rendered = await renderHook(
      (props: UseStartTableReviewInput) => useStartTableReview(props),
      harness.props({ openGraphId: "g1" }),
    );

    await React.act(async () => {
      rendered.result.current.startTableReview(OUTPUT_SOURCE, ARTIFACT);
    });
    expect(rendered.result.current.starting).toBe(true);

    // The project switches graph while the schema reads are in flight.
    await rendered.rerender(harness.props({ openGraphId: "g2" }));

    await React.act(async () => {
      schema.resolve(SCHEMA);
      page.resolve(PAGE);
    });
    await flush();

    // The stale completion touches nothing: no step, no commands, no queue.
    expect(harness.newStepBeside).not.toHaveBeenCalled();
    expect(harness.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(harness.openStageDecisionQueue).not.toHaveBeenCalled();
    expect(harness.toastAdd).not.toHaveBeenCalled();
    expect(rendered.result.current.starting).toBe(false);
  });

  it("discards the completion when editability was lost mid-fetch", async () => {
    const harness = makeHarness();
    const schema = deferred<typeof SCHEMA>();
    const page = deferred<typeof PAGE>();
    api.getArtifactTableSchema.mockReturnValue(schema.promise);
    api.getArtifactTablePage.mockReturnValue(page.promise);

    const rendered = await renderHook(
      (props: UseStartTableReviewInput) => useStartTableReview(props),
      harness.props(),
    );
    await React.act(async () => {
      rendered.result.current.startTableReview(OUTPUT_SOURCE, ARTIFACT);
    });
    await rendered.rerender(
      harness.props({ canEditProject: false, localAuthoringEnabled: false }),
    );
    await React.act(async () => {
      schema.resolve(SCHEMA);
      page.resolve(PAGE);
    });
    await flush();

    expect(harness.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(harness.openStageDecisionQueue).not.toHaveBeenCalled();
    expect(rendered.result.current.starting).toBe(false);
  });

  it("does nothing for a source that holds no table output, or when editing is off", async () => {
    const harness = makeHarness();
    api.getArtifactTableSchema.mockReturnValue(
      deferred<typeof SCHEMA>().promise,
    );
    api.getArtifactTablePage.mockReturnValue(deferred<typeof PAGE>().promise);

    const rendered = await renderHook(
      (props: UseStartTableReviewInput) => useStartTableReview(props),
      harness.props({ canEditProject: false }),
    );
    await React.act(async () => {
      rendered.result.current.startTableReview({ kind: "flow" }, ARTIFACT);
      rendered.result.current.startTableReview(OUTPUT_SOURCE, ARTIFACT);
    });
    await flush();

    expect(api.getArtifactTableSchema).not.toHaveBeenCalled();
    expect(harness.newStepBeside).not.toHaveBeenCalled();
    expect(harness.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(rendered.result.current.starting).toBe(false);
  });
});
