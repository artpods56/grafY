// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { InstanceResult, InstanceStateList } from "@/lib/api";

const api = vi.hoisted(() => ({
  getInstanceResult: vi.fn(),
}));
vi.mock("@/lib/api/runs", () => api);

import {
  instancesByNode,
  storedOutputs,
  useInstanceOutputs,
} from "./use-graph-outputs";

const ref = (id: string) => ({
  artifact_id: id,
  artifact_type: "scalar.text",
  schema_version: 1,
  content_hash: null,
});

const result = (ids: string[]): InstanceResult =>
  ({
    instance: {},
    result_fingerprint: "f".repeat(64),
    created_at: "2026-12-01T10:00:00Z",
    outputs: {
      text: {
        artifact_type: "scalar.text",
        schema_version: 1,
        item_refs: ids.map(ref),
        ordered: true,
        index_key: "order_index",
        sequence_id: "s",
      },
      summary: ref("one"),
    },
  }) as unknown as InstanceResult;

describe("storedOutputs", () => {
  it("lists each output port with its size", () => {
    const outputs = storedOutputs(result(["a", "b", "c"]));
    expect(outputs.map((o) => [o.port, o.count, o.isList])).toEqual([
      ["text", 3, true],
      ["summary", 1, false],
    ]);
    expect(outputs[1]?.single?.artifact_id).toBe("one");
  });
});

describe("instancesByNode", () => {
  const list = {
    instances: [
      { key: { node_id: "a", call_path: [], map_index: null } },
      { key: { node_id: "b", call_path: ["call"], map_index: null } },
      { key: { node_id: "c", call_path: [], map_index: 2 } },
    ],
  } as unknown as InstanceStateList;

  it.each([
    ["the canvas", undefined, ["a"]],
    ["one call", ["call"], ["b"]],
    ["another call", ["other"], []],
  ])("keeps each step's own instance in %s", (_, callPath, expected) => {
    const byNode = instancesByNode(list, callPath);

    expect([...byNode.keys()]).toEqual(expected);
  });
});

describe("useInstanceOutputs", () => {
  let container: HTMLDivElement | null = null;
  afterEach(() => {
    container?.remove();
    container = null;
    vi.clearAllMocks();
  });

  it("reads the stored output again when the room says one landed", async () => {
    api.getInstanceResult
      .mockResolvedValueOnce(result(["a"]))
      .mockResolvedValueOnce(result(["a", "b"]));
    const seen: number[] = [];
    function Probe({ token }: { token: number }) {
      const { outputs } = useInstanceOutputs({
        workspaceId: "w",
        projectId: "p",
        nodeId: "read",
        resultFingerprint: "f",
        refreshToken: token,
      });
      if (outputs[0]) seen.push(outputs[0].count);
      return null;
    }
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const render = (token: number) =>
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <Probe token={token} />
        </SWRConfig>,
      );
    await act(async () => render(0));
    await act(async () => render(1));
    await act(async () => Promise.resolve());
    expect(api.getInstanceResult).toHaveBeenCalledTimes(2);
    expect(seen.at(-1)).toBe(2);
    await act(async () => root.unmount());
  });

  it("reads nothing for a step that stored nothing", async () => {
    function Probe() {
      useInstanceOutputs({
        workspaceId: "w",
        projectId: "p",
        nodeId: "read",
        resultFingerprint: null,
        refreshToken: 0,
      });
      return null;
    }
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(React.createElement(Probe)));
    expect(api.getInstanceResult).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });
});
