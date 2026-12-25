import { expect, it } from "vitest";
import { nodeSpecFixture } from "../test-fixtures";
import { createWorkflowNodeData } from "./types";
import { tiffWindowCommands } from "./tiff-window-commands";
const data = createWorkflowNodeData(
  nodeSpecFixture({ operator_id: "image.select_tiff_window" }),
);
const window = { page: 1, col: 3, row: 4, width: 600, height: 800 };
const ref = {
  artifact_id: "scan",
  artifact_type: "file.tiff",
  schema_version: 1,
};
const create = {
  kind: "create" as const,
  canEdit: true,
  window,
  whole: false,
  data,
  position: { x: 12, y: 14 },
  graphId: "flow",
  linkId: "link",
  nodeId: "step",
};
it.each(["preprocess", "mask"])(
  "wires a live %s output without pinning its latest result",
  (nodeId) => {
    const commands = tiffWindowCommands({
      ...create,
      source: { kind: "output", nodeId, port: "raster" },
    });
    expect(commands).toMatchObject([
      {
        kind: "add_node",
        node: {
          id: "step",
          graph_id: "flow",
          operator_id: "image.select_tiff_window",
          config: { ...window, scope: "Selected area" },
        },
      },
      {
        kind: "add_edge",
        edge: {
          from_node: nodeId,
          from_port: "raster",
          to_node: "step",
          to_port: "tiff",
          enabled: true,
        },
      },
    ]);
  },
);
it.each([
  ["library", ref],
  [undefined, ref],
  ["area-card", { ...ref, artifact_type: "image.virtual_raster" }],
] as const)("preserves the source of a stored scan %s", (cardId, ref) => {
  const commands = tiffWindowCommands({
    ...create,
    source: { kind: "artifact", ref, cardId },
  });
  expect(commands).toMatchObject([
    { kind: "add_node" },
    { kind: "add_origin", origin: { value: ref, to_port: "tiff" } },
  ]);
  const binding = commands[1];
  expect(
    binding?.kind === "add_origin" && binding.origin.source_card_ids,
  ).toEqual(cardId ? [cardId] : undefined);
});
it("only patches changed fields on the designated step", () => {
  const current = {
    ...data,
    config: { ...window, scope: "Selected area", page: 0 },
  };
  const commands = tiffWindowCommands({
    ...create,
    kind: "edit",
    data: current,
  });
  expect(commands).toEqual([
    {
      kind: "update_node_configuration",
      node_id: "step",
      field: "page",
      value: 1,
    },
  ]);
});
it("never writes through a read-only session", () => {
  const commands = tiffWindowCommands({
    ...create,
    canEdit: false,
    source: { kind: "artifact", ref },
  });
  expect(commands).toEqual([]);
});
