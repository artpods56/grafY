// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";

import { createWorkflowNodeData } from "../authoring/types";
import { nodeSpecFixture } from "../test-fixtures";
import { useTiffWindowActions } from "./use-tiff-window-actions";

const scan = {
  artifact_id: "scan",
  artifact_type: "file.tiff",
  schema_version: 1,
};
const raster = {
  artifact_id: "processed",
  artifact_type: "image.virtual_raster",
  schema_version: 1,
};
const rect = { page: 2, col: 3, row: 4, width: 900, height: 800 };
const spec = nodeSpecFixture({ operator_id: "image.select_tiff_window" });
const selector = createWorkflowNodeData(spec);
selector.config = { scope: "Selected area", ...rect };
const leave = vi.fn();
const place = vi.fn();
type Props = Parameters<typeof useTiffWindowActions>[0];
const props: Props = {
  enabled: true,
  graph: "graph",
  registry: { nodes: [spec] },
  nodes: [{ id: "area", position: { x: 0, y: 0 }, data: selector }],
  document: {
    name: "graph",
    nodes: [],
    edges: [],
    agents: [],
    origins: [
      {
        id: "origin",
        to_node: "area",
        to_port: "tiff",
        collection_mode: "direct",
        conversion_path: [],
        value: scan,
      },
    ],
  },
  viewers: {
    nodes: [],
    edges: [
      {
        id: "link",
        source: "area",
        target: "area-card",
        data: { sourcePortName: "window" },
      },
      {
        id: "live",
        source: "preprocess",
        target: "raster-card",
        data: { sourcePortName: "raster" },
      },
    ],
    views: [],
    bindings: [],
    annotations: [],
  },
  leave,
  place,
  open: true,
};
let actions: ReturnType<typeof useTiffWindowActions>;
function Host(props: Props) {
  const result = useTiffWindowActions(props);
  useLayoutEffect(() => {
    actions = result;
  });
  return null;
}
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Host {...props} />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it("opens a Library TIFF in Stage and drops the draft on cancel", () => {
  act(() => actions?.select?.(scan, "library"));
  expect(leave).toHaveBeenCalledWith({
    kind: "openSources",
    sources: [{ kind: "card", cardId: "library" }],
  });
  expect(actions?.editor?.source).toEqual({
    kind: "artifact",
    ref: scan,
    cardId: "library",
  });
  act(() => actions?.editor?.cancel());
  expect(actions?.editor).toBeNull();
  expect(place).not.toHaveBeenCalled();
});
it("uses the materialized producer port on Apply even when the card shows a raster UUID", () => {
  act(() => actions?.select?.(raster, "raster-card"));
  expect(place).not.toHaveBeenCalled();

  act(() => actions?.editor?.apply(rect, false));

  expect(place).toHaveBeenCalledExactlyOnceWith(
    spec,
    { kind: "output", nodeId: "preprocess", port: "raster" },
    rect,
    false,
    undefined,
  );
  expect(leave).toHaveBeenLastCalledWith({ kind: "closeStage" });
});
it.each(["area", "area-card"])(
  "edits only the designated step via %s and follows its current input",
  (id) => {
    act(() => actions?.edit.get(id)?.());
    expect(actions?.editor?.seed).toEqual(rect);
    expect(actions?.editor?.input).toEqual(scan);

    const origins = props.document.origins.map((origin) => ({
      ...origin,
      value: raster,
    }));
    act(() =>
      root.render(
        <Host {...props} document={{ ...props.document, origins }} />,
      ),
    );
    expect(actions?.editor?.input).toEqual(raster);
    expect(place).not.toHaveBeenCalled();

    const next = { ...rect, col: 41 };
    act(() => actions?.editor?.apply(next, false));
    expect(place).toHaveBeenCalledExactlyOnceWith(
      spec,
      expect.anything(),
      next,
      false,
      "area",
    );
  },
);
it("withdraws actions and discards a pending edit when authoring is revoked", () => {
  act(() => actions?.edit.get("area")?.());
  act(() => root.render(<Host {...props} enabled={false} />));
  expect(actions).toBeNull();
  act(() => root.render(<Host {...props} />));
  expect(actions?.editor).toBeNull();
  expect(place).not.toHaveBeenCalled();
});
