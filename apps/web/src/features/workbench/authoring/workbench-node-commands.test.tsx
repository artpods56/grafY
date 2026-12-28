// @vitest-environment jsdom

import { act } from "react";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

import type { WorkflowInputPlug } from "./input-plugs";
import type { GraphCommand } from "./graph-document";
import { useNodeCommands } from "./workbench-node-commands";

type NodeFixture = {
  readonly id: string;
  readonly data: {
    readonly config: Record<string, unknown>;
    readonly inputPlugs: readonly WorkflowInputPlug[];
  };
};

type Harness = {
  api: ReturnType<typeof useNodeCommands>;
  runError: string | null;
};

function node(
  id: string,
  data: Partial<NodeFixture["data"]> = {},
): NodeFixture {
  return {
    id,
    data: {
      config: data.config ?? {},
      inputPlugs: data.inputPlugs ?? [],
    },
  };
}

async function mount(options: {
  nodes?: readonly NodeFixture[];
  edges?: readonly { source: string; target: string }[];
}) {
  const commands: GraphCommand[][] = [];
  const forgotten: string[] = [];
  const clearedRoutes: unknown[] = [];
  let harness: Harness | null = null;

  function HarnessComponent() {
    const [runError, setRunError] = React.useState<string | null>(
      "a stale run error",
    );
    const api = useNodeCommands({
      applyAuthoringCommands: (batch) => {
        commands.push([...batch]);
      },
      edges: options.edges ?? [],
      forgetNodeSecretStatuses: (nodeId) => {
        forgotten.push(nodeId);
      },
      nodes: options.nodes ?? [],
      setPendingConnectionRoute: (value) => {
        clearedRoutes.push(typeof value === "function" ? value(null) : value);
      },
      setRunError: (value) => {
        setRunError(
          typeof value === "function" ? value("a stale run error") : value,
        );
      },
    });
    harness = { api, runError };
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(React.createElement(HarnessComponent));
  });

  const read = (): Harness => {
    if (!harness) {
      throw new Error("harness did not render");
    }
    return harness;
  };

  return {
    clearedRoutes,
    commands,
    forgotten,
    read,
    unmount: () => root.unmount(),
  };
}

function lastCommand(view: Awaited<ReturnType<typeof mount>>): GraphCommand {
  const batch = view.commands.at(-1);
  if (!batch || batch.length !== 1) {
    throw new Error(`expected one command batch, saw ${batch?.length ?? 0}`);
  }
  const command = batch[0];
  if (!command) {
    throw new Error("expected one command, saw none");
  }
  return command;
}

describe("useNodeCommands", () => {
  it("refuses to rebind an artifact type on a node that is already wired", async () => {
    const view = await mount({
      nodes: [node("node-1")],
      edges: [{ source: "node-1", target: "node-2" }],
    });

    await act(async () => {
      view.read().api.bindNodeArtifactTypeBinding("node-1", "input", {
        id: "geo.table",
        schema_version: 1,
      });
    });
    await act(async () => {
      view.read().api.resetNodeArtifactTypeBinding("node-1", "input");
    });

    expect(view.commands).toEqual([]);
    expect(view.read().runError).toBe("a stale run error");
    view.unmount();
  });

  it("binds an artifact type on an unwired node and clears the stale run error", async () => {
    const view = await mount({ nodes: [node("node-1")] });
    expect(view.read().runError).toBe("a stale run error");

    await act(async () => {
      view.read().api.bindNodeArtifactTypeBinding("node-1", "input", {
        id: "geo.table",
        schema_version: 1,
      });
    });

    expect(lastCommand(view)).toEqual({
      kind: "bind_artifact_type",
      node_id: "node-1",
      variable: "input",
      artifact_type: { id: "geo.table", schema_version: 1 },
    });
    expect(view.read().runError).toBeNull();
    expect(view.clearedRoutes).toEqual([null]);
    view.unmount();
  });

  it("deleting a node forgets its secret as well as removing it", async () => {
    const view = await mount({ nodes: [node("node-1")] });

    await act(async () => {
      view.read().api.removeNode("node-1");
    });

    expect(lastCommand(view)).toEqual({
      kind: "remove_nodes",
      node_ids: ["node-1"],
    });
    expect(view.forgotten).toEqual(["node-1"]);
    view.unmount();
  });

  const inputPlugs = [
    { id: "a", portName: "layers" },
    { id: "x", portName: "labels" },
    { id: "b", portName: "layers" },
    { id: "y", portName: "labels" },
  ];

  it("adds a fresh plug even when the last plug belongs to another port", async () => {
    const view = await mount({ nodes: [node("map", { inputPlugs })] });

    view.read().api.addNodeInputPlug("map", "layers");
    const command = lastCommand(view);

    expect(command).toMatchObject({
      kind: "add_input_plug",
      node_id: "map",
      plug: { port: "layers", id: expect.any(String) },
    });
    if (command.kind !== "add_input_plug") throw new Error("Expected an add");
    expect(inputPlugs.map((plug) => plug.id)).not.toContain(command.plug.id);
    act(() => view.unmount());
  });

  it.each([
    ["gone", "a", 1],
    ["map", "gone", 0],
    ["map", "x", 1],
    ["map", "a", -1],
    ["map", "b", 1],
    ["map", "b", 9],
  ] as const)(
    "skips missing or unchanged moves (%s, %s, %i)",
    async (nodeId, id, index) => {
      const view = await mount({ nodes: [node("map", { inputPlugs })] });

      view.read().api.reorderNodeInputPlug(nodeId, "layers", id, index);

      expect(view.commands).toEqual([]);
      act(() => view.unmount());
    },
  );

  it.each([1, 9])(
    "dispatches the final port-local index for a move to %i",
    async (index) => {
      const view = await mount({ nodes: [node("map", { inputPlugs })] });

      view.read().api.reorderNodeInputPlug("map", "layers", "a", index);

      expect(lastCommand(view)).toEqual({
        kind: "reorder_input_plug",
        node_id: "map",
        port: "layers",
        plug_id: "a",
        to_index: 1,
      });
      act(() => view.unmount());
    },
  );

  it("emits nothing when the node a plug belongs to is gone", async () => {
    const view = await mount({ nodes: [] });

    await act(async () => {
      view.read().api.addNodeInputPlug("deleted-node", "input");
    });

    expect(view.commands).toEqual([]);
    view.unmount();
  });
});
