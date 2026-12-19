// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  SWRConfig,
  unstable_serialize,
  type SWRConfiguration,
  type State,
} from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef, ArtifactRefSequence, TableSchema } from "@/lib/api";
import type {
  InstanceOutputs,
  StoredOutput,
} from "../artifacts/use-graph-outputs";

import type {
  PortTableColumnState,
  PortTableSource,
  TableColumnFetchScope,
} from "./table-columns";
import { usePortTableColumns } from "./usePortTableColumns";

const api = vi.hoisted(() => ({ getArtifactTableSchema: vi.fn() }));
const graphOutputs = vi.hoisted(() => ({ useInstanceOutputs: vi.fn() }));

vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  ...api,
}));

vi.mock("../artifacts/use-graph-outputs", () => graphOutputs);

const scope: TableColumnFetchScope = {
  workspaceId: "ws-1",
  projectId: "project-1",
  graphId: "graph-1",
  refreshToken: 0,
};

function tableRef(artifactId: string): ArtifactRef {
  return {
    artifact_id: artifactId,
    artifact_type: "table.data",
    schema_version: 1,
  };
}

const schema: TableSchema = {
  columns: [
    { id: "seat_id", title: "Seat", value_type: "text" },
    { id: "seat_name", title: "Seat name", value_type: "text" },
  ],
  total_rows: 12,
};

function storedOutput(overrides: Partial<StoredOutput> = {}): StoredOutput {
  const ref = tableRef("table-7");
  return {
    port: "rows",
    value: ref,
    artifactType: "table.data",
    schemaVersion: 1,
    count: 1,
    isList: false,
    single: ref,
    ...overrides,
  };
}

function instanceOutputs(overrides: Partial<InstanceOutputs> = {}): void {
  graphOutputs.useInstanceOutputs.mockReturnValue({
    outputs: [],
    createdAt: null,
    loading: false,
    error: null,
    ...overrides,
  });
}

const edgeSource: PortTableSource = {
  kind: "edge",
  producerNodeId: "producer",
  producerPort: "rows",
  producerResultFingerprint: "fp-1",
  sourceLabel: "Normalize seats",
};

const originSource: PortTableSource = {
  kind: "origin",
  artifactId: "table-1",
  sourceLabel: "Council seats",
};

describe("usePortTableColumns", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.resetAllMocks();
    api.getArtifactTableSchema.mockResolvedValue(schema);
    instanceOutputs();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await React.act(async () => root.unmount());
    host.remove();
  });

  function Probe({
    source,
    scope: probeScope,
  }: {
    readonly source: PortTableSource | undefined;
    readonly scope: TableColumnFetchScope | null;
  }) {
    return (
      <span>{JSON.stringify(usePortTableColumns(source, probeScope))}</span>
    );
  }

  /** Mounts with a cache of its own, so no test reads another's columns. */
  async function mount(
    source: PortTableSource | undefined,
    probeScope: TableColumnFetchScope | null = scope,
    extra: SWRConfiguration = {},
  ): Promise<Map<string, State<unknown>>> {
    const cache = new Map<string, State<unknown>>();
    const value: SWRConfiguration = { ...extra, provider: () => cache };
    await React.act(async () => {
      root.render(
        <SWRConfig value={value}>
          <Probe source={source} scope={probeScope} />
        </SWRConfig>,
      );
    });
    return cache;
  }

  async function settle(): Promise<void> {
    await React.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  function state(): PortTableColumnState {
    return JSON.parse(host.textContent ?? "") as PortTableColumnState;
  }

  function instanceCall(): Record<string, unknown> {
    const call = graphOutputs.useInstanceOutputs.mock.calls.at(-1)?.[0];
    if (!call) throw new Error("Expected the step outputs to be asked for");
    return call as Record<string, unknown>;
  }

  it("says an unconnected port has nothing to list", async () => {
    await mount(undefined);
    expect(state()).toEqual({ status: "unconnected", portLabel: "table" });
    await mount({ kind: "unconnected", portLabel: "Table" });
    expect(state()).toEqual({ status: "unconnected", portLabel: "Table" });
    expect(api.getArtifactTableSchema).not.toHaveBeenCalled();
  });

  it("asks for no stored output until a port is wired", async () => {
    await mount({ kind: "unconnected", portLabel: "Table" });
    expect(instanceCall()).toMatchObject({
      projectId: null,
      graphId: null,
      nodeId: "",
      resultFingerprint: null,
    });
    await mount({ ...edgeSource, producerResultFingerprint: null });
    expect(instanceCall()).toMatchObject({ resultFingerprint: null });
    await mount(originSource);
    expect(instanceCall()).toMatchObject({ projectId: null });
    expect(api.getArtifactTableSchema).toHaveBeenCalledTimes(1);
  });

  it("says a wired step that never ran has no columns yet", async () => {
    await mount({ ...edgeSource, producerResultFingerprint: null });
    expect(state()).toEqual({
      status: "not_run",
      sourceLabel: "Normalize seats",
    });
    expect(api.getArtifactTableSchema).not.toHaveBeenCalled();
  });

  it("reads a table dropped on the port from the Library", async () => {
    await mount(originSource);
    await settle();
    expect(api.getArtifactTableSchema).toHaveBeenCalledWith("ws-1", "table-1");
    expect(state()).toEqual({
      status: "ready",
      columns: schema.columns,
      sourceLabel: "Council seats",
    });
  });

  it("reads the table a wired step stored on its output port", async () => {
    instanceOutputs({ outputs: [storedOutput()] });
    await mount(edgeSource);
    await settle();
    expect(instanceCall()).toMatchObject({
      workspaceId: "ws-1",
      projectId: "project-1",
      graphId: "graph-1",
      nodeId: "producer",
      resultFingerprint: "fp-1",
    });
    expect(api.getArtifactTableSchema).toHaveBeenCalledWith("ws-1", "table-7");
    expect(state()).toMatchObject({
      status: "ready",
      sourceLabel: "Normalize seats",
    });
  });

  it("takes the first item of a list output", async () => {
    const sequence: ArtifactRefSequence = {
      artifact_type: "table.data",
      index_key: "order_index",
      item_refs: [tableRef("table-a"), tableRef("table-b")],
      ordered: true,
      schema_version: 1,
    };
    instanceOutputs({
      outputs: [
        storedOutput({ value: sequence, single: null, isList: true, count: 2 }),
      ],
    });
    await mount(edgeSource);
    await settle();
    expect(api.getArtifactTableSchema).toHaveBeenCalledWith("ws-1", "table-a");
  });

  it("ignores a stored output left on another port", async () => {
    instanceOutputs({ outputs: [storedOutput({ port: "other" })] });
    await mount(edgeSource);
    await settle();
    expect(state()).toEqual({
      status: "not_run",
      sourceLabel: "Normalize seats",
    });
    expect(api.getArtifactTableSchema).not.toHaveBeenCalled();
  });

  it("says it is loading while the step's output is being read", async () => {
    instanceOutputs({ loading: true });
    await mount(edgeSource);
    expect(state()).toEqual({
      status: "loading",
      sourceLabel: "Normalize seats",
    });
    expect(api.getArtifactTableSchema).not.toHaveBeenCalled();
  });

  it("says it is loading while the columns are being read", async () => {
    api.getArtifactTableSchema.mockReturnValue(new Promise(() => {}));
    await mount(originSource);
    expect(state()).toEqual({
      status: "loading",
      sourceLabel: "Council seats",
    });
  });

  it("reports the table schema endpoint's own words", async () => {
    api.getArtifactTableSchema.mockRejectedValue(
      new Error("Table 1 no longer exists"),
    );
    await mount(originSource);
    await settle();
    expect(state()).toEqual({
      status: "error",
      message: "Table 1 no longer exists",
      sourceLabel: "Council seats",
    });
  });

  it("names the failure when the read threw something else", async () => {
    api.getArtifactTableSchema.mockRejectedValue("HTTP 500");
    await mount(originSource);
    await settle();
    expect(state()).toEqual({
      status: "error",
      message: "Could not load columns.",
      sourceLabel: "Council seats",
    });
  });

  it("reports a stored output that could not be read", async () => {
    instanceOutputs({ error: new Error("Instance result unavailable") });
    await mount(edgeSource);
    await settle();
    expect(state()).toEqual({
      status: "error",
      message: "Instance result unavailable",
      sourceLabel: "Normalize seats",
    });
  });

  it("reads nothing for a Graph that is not saved yet", async () => {
    await mount(edgeSource, { ...scope, graphId: null });
    expect(state()).toEqual({
      status: "not_run",
      sourceLabel: "Normalize seats",
    });
    expect(instanceCall()).toMatchObject({ projectId: null, graphId: null });
    await mount(originSource, null);
    expect(state()).toEqual({
      status: "not_run",
      sourceLabel: "Council seats",
    });
    expect(api.getArtifactTableSchema).not.toHaveBeenCalled();
  });

  it("uses the columns the table card already read", async () => {
    const cardKey = ["table-artifact-schema", "ws-1", "table-1"] as const;
    await mount(originSource, scope, {
      fallback: { [unstable_serialize(cardKey)]: schema },
    });
    expect(state()).toEqual({
      status: "ready",
      columns: schema.columns,
      sourceLabel: "Council seats",
    });
    expect(api.getArtifactTableSchema).not.toHaveBeenCalled();
  });

  it("caches the listing under the table card's key", async () => {
    const cardKey = ["table-artifact-schema", "ws-1", "table-1"] as const;
    const cache = await mount(originSource);
    await settle();
    expect([...cache.keys()]).toContain(unstable_serialize(cardKey));
  });
});
