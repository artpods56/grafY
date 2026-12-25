// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";

import { createWorkflowNodeData } from "../authoring/types";
import { deferred } from "../test/deferred";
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
const track = vi.fn();
const placed = {
  nodeId: "area",
  config: rect,
  commit: Promise.resolve({ kind: "noop" as const }),
};
const place = vi.fn<NonNullable<Props["place"]>>(() => placed);
type Props = Parameters<typeof useTiffWindowActions>[0];
const producer = createWorkflowNodeData(
  nodeSpecFixture({ operator_id: "image.preprocess" }),
);
producer.execution = { status: "succeeded" };
producer.run = {
  node_id: "preprocess",
  status: "succeeded",
  error: null,
  created_at: null,
  result_fingerprint: "fp",
  outputs: [{ port: "raster", kind: "single", value: raster, artifacts: [] }],
};
const upstream = { id: "preprocess", position: { x: 0, y: 0 }, data: producer };
const edge = {
  id: "edge",
  from_node: "preprocess",
  from_port: "raster",
  to_node: "area",
  to_port: "tiff",
  enabled: true,
  collection_mode: "direct" as const,
  conversion_path: [],
};
const area = { id: "area", position: { x: 0, y: 0 }, data: selector };
const fresh = { state: "fresh", last_result_fingerprint: "fp" } as const;
const props: Props = {
  nodeInstanceStates: { preprocess: fresh },
  enabled: true,
  graph: "graph",
  registry: { nodes: [spec] },
  nodes: [upstream, area],
  document: {
    name: "graph",
    graphs: [],
    nodes: [],
    edges: [],
    cards: [],
    bindings: [],
    notes: [],
    views: [],
    origins: [
      {
        role: "constant",
        id: "origin",
        to_node: "area",
        to_port: "tiff",
        collection_mode: "direct",
        conversion_path: [],
        value: scan,
      },
    ],
  },
  cards: {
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
    notes: [],
  },
  leave,
  place,
  track,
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
it("keeps the active editor while applying through the latest placement callback", () => {
  act(() => actions?.select?.(scan, "library"));
  const before = actions;
  const nextPlace = vi.fn(() => placed);

  act(() => root.render(<Host {...props} place={nextPlace} />));

  expect(actions).toBe(before);

  act(() => before?.editor?.apply(rect, false));

  expect(nextPlace).toHaveBeenCalledTimes(1);
  expect(place).not.toHaveBeenCalled();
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
  expect(leave).toHaveBeenLastCalledWith({ kind: "showStep", nodeId: "area" });
});
it.each(["area", "area-card"])(
  "edits only the designated step via %s and follows its current input",
  (id) => {
    act(() => actions?.edit.get(id)?.open());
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
  act(() => actions?.edit.get("area")?.open());
  act(() => root.render(<Host {...props} enabled={false} />));
  expect(actions).toBeNull();
  act(() => root.render(<Host {...props} />));
  expect(actions?.editor).toBeNull();
  expect(place).not.toHaveBeenCalled();
});

it.each(["idle", "running"] as const)(
  "drops the draft while the raster producer is %s even with retained output",
  (status) => {
    const graph = { ...props.document, origins: [], edges: [edge] };
    const stale = { ...upstream, data: { ...producer, execution: { status } } };
    act(() => root.render(<Host {...props} document={graph} />));
    act(() => actions?.edit.get("area")?.open());
    const draft = actions?.editor;
    expect(draft?.input).toEqual(raster);

    act(() =>
      root.render(<Host {...props} document={graph} nodes={[stale, area]} />),
    );
    act(() => draft?.apply(rect, false));

    expect(actions?.editor).toBeNull();
    expect(actions?.edit.has("area")).toBe(false);
    expect(place).not.toHaveBeenCalled();
    expect(leave).not.toHaveBeenCalledWith({
      kind: "showStep",
      nodeId: "area",
    });

    const updated = {
      ...upstream,
      data: {
        ...producer,
        run: {
          ...producer.run!,
          outputs: [
            {
              port: "raster",
              kind: "single" as const,
              value: scan,
              artifacts: [],
            },
          ],
        },
      },
    };
    act(() =>
      root.render(<Host {...props} document={graph} nodes={[updated, area]} />),
    );
    act(() => draft?.apply(rect, false));

    expect(actions?.editor?.input).toEqual(scan);
    expect(place).not.toHaveBeenCalled();
  },
);

it.each(["edit", "select"])(
  "invalidates %s immediately when the room changes during a pending result refresh",
  async (action) => {
    const graph = { ...props.document, origins: [], edges: [edge] };
    act(() => root.render(<Host {...props} document={graph} />));
    act(() => {
      if (action === "edit") actions?.edit.get("area")?.open();
      else actions?.select?.(raster, "raster-card");
    });
    const draft = actions?.editor;
    expect(draft?.input).toEqual(raster);

    const refresh = deferred<Props["nodes"]>();
    const next = { preprocess: { ...fresh, last_result_fingerprint: "next" } };
    const published = refresh.promise.then((nodes) =>
      root.render(
        <Host
          {...props}
          document={graph}
          nodes={nodes}
          nodeInstanceStates={next}
        />,
      ),
    );
    const stale = { preprocess: { ...fresh, state: "stale" as const } };
    act(() =>
      root.render(
        <Host {...props} document={graph} nodeInstanceStates={stale} />,
      ),
    );

    expect(actions?.editor).toBeNull();
    expect(actions?.edit.has("area")).toBe(false);

    act(() => draft?.apply(rect, false));

    expect(place).not.toHaveBeenCalled();

    act(() =>
      root.render(
        <Host {...props} document={graph} nodeInstanceStates={next} />,
      ),
    );

    expect(actions?.editor).toBeNull();
    expect(actions?.edit.has("area-card")).toBe(false);

    await act(async () => {
      const run = { ...producer.run!, result_fingerprint: "next" };
      refresh.resolve([{ ...upstream, data: { ...producer, run } }, area]);
      await published;
    });
    act(() => draft?.apply(rect, false));

    expect(actions?.editor?.input).toEqual(raster);
    expect(place).not.toHaveBeenCalled();

    act(() => actions?.editor?.apply(rect, false));

    expect(place).toHaveBeenCalledOnce();
  },
);

it.each(["scope", "page", "col", "row", "width", "height"])(
  "withdraws both Edit area actions when config.%s is connected",
  (field) => {
    act(() => actions?.edit.get("area")?.open());
    const draft = actions?.editor;
    const graph = {
      ...props.document,
      edges: [{ ...edge, to_port: "config." + field }],
    };

    act(() => root.render(<Host {...props} document={graph} />));
    act(() => draft?.apply(rect, false));

    expect(actions?.edit.has("area")).toBe(false);
    expect(actions?.edit.has("area-card")).toBe(false);
    expect(actions?.editor).toBeNull();
    expect(place).not.toHaveBeenCalled();
    expect(leave).not.toHaveBeenCalledWith({
      kind: "showStep",
      nodeId: "area",
    });

    const disabled = {
      ...graph,
      edges: graph.edges.map((connection) => ({
        ...connection,
        enabled: false,
      })),
    };
    act(() => root.render(<Host {...props} document={disabled} />));

    expect(actions?.edit.has("area")).toBe(true);
    expect(actions?.edit.has("area-card")).toBe(true);
  },
);

it("keeps Stage open when placement rejects an edit at commit time", () => {
  act(() => actions?.edit.get("area")?.open());
  place.mockReturnValueOnce(null);

  act(() => actions?.editor?.apply(rect, false));

  expect(place).toHaveBeenCalledOnce();
  expect(leave).not.toHaveBeenCalledWith({ kind: "showStep", nodeId: "area" });
});

it("uses the live item port for a picked window and rejects the draft after its fingerprint changes", () => {
  const ref = { ...scan, artifact_type: "image.virtual_raster" };
  const pick = {
    id: "pick",
    position: upstream.position,
    data: {
      ...producer,
      spec: nodeSpecFixture({ operator_id: "sequence.item_at" }),
      run: {
        ...producer.run!,
        node_id: "pick",
        outputs: [
          { port: "item", kind: "single" as const, value: ref, artifacts: [] },
        ],
      },
    },
  };
  const cards = {
    ...props.cards,
    edges: [
      {
        id: "picked",
        source: "pick",
        target: "picked-card",
        data: { sourcePortName: "item" },
      },
    ],
  };
  const render = (fingerprint: string) =>
    root.render(
      <Host
        {...props}
        nodes={[pick, area]}
        cards={cards}
        nodeInstanceStates={{
          pick: { ...fresh, last_result_fingerprint: fingerprint },
        }}
      />,
    );
  act(() => render("fp"));
  act(() => actions?.select?.(ref, "picked-card"));
  const draft = actions?.editor;
  expect(draft?.source).toEqual({
    kind: "output",
    nodeId: "pick",
    port: "item",
  });

  act(() => render("replacement"));
  act(() => draft?.apply(rect, false));

  expect(actions?.editor).toBeNull();
  expect(place).not.toHaveBeenCalled();
});

it("keeps a trial on its materialized producer without opening a second editor", () => {
  const from = { ref: raster, cardId: "raster-card" };

  act(() => actions?.keep?.(from, rect, false));

  expect(place).toHaveBeenCalledExactlyOnceWith(
    spec,
    { kind: "output", nodeId: "preprocess", port: "raster" },
    rect,
    false,
  );
  expect(actions?.editor).toBeNull();
  expect(leave).toHaveBeenCalledExactlyOnceWith({
    kind: "showStep",
    nodeId: "area",
  });
});

it.each(["existing", "new"])(
  "returns to the canvas on cancel for a %s selection",
  (kind) => {
    act(() => root.render(<Host {...props} open={false} />));
    act(() => {
      if (kind === "existing") actions?.edit.get("area")?.open();
      else actions?.select?.(scan);
    });
    act(() => root.render(<Host {...props} />));

    act(() => actions?.editor?.cancel());

    expect(leave).toHaveBeenLastCalledWith(
      kind === "existing"
        ? { kind: "showStep", nodeId: "area" }
        : { kind: "closeStage" },
    );
  },
);
it("keeps a trial from an older producer result without running ancestors", () => {
  const ref = { ...raster, artifact_id: "old" };

  act(() => actions?.keep?.({ ref, cardId: "raster-card" }, rect, false));

  expect(track).toHaveBeenCalledExactlyOnceWith(placed, false);
});
it("redraws a missing page starting at page one without the old seed", () => {
  act(() => actions?.edit.get("area")?.open(0));

  expect(actions?.editor).toMatchObject({ page: 0, seed: null });
});
