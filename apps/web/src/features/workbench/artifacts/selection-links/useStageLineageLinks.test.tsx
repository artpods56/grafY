// @vitest-environment jsdom

import { act } from "react";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ResolveLineageResponse } from "@/lib/api";

import type { ArtifactViewerInteractionContext } from "../artifact-interactions";
import {
  useStageLineageLinks,
  type StageLineageLinks,
  type UseStageLineageLinksOptions,
} from "./useStageLineageLinks";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const api = vi.hoisted(() => ({ resolveArtifactLineage: vi.fn() }));

vi.mock("@/lib/api/artifacts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/artifacts")>();
  return { ...actual, resolveArtifactLineage: api.resolveArtifactLineage };
});

const PANES = [
  { paneId: "pane-table", artifactId: "table-1" },
  { paneId: "pane-map", artifactId: "map-1" },
];

function answer(rowOrFeature: number): ResolveLineageResponse {
  return {
    source_artifact_id: "table-1",
    targets: {
      "map-1": {
        artifact_id: "map-1",
        artifact_type: "geo.map_document",
        relationship: "downstream",
        status: "resolved",
        matches: [
          {
            artifact_id: "features-1",
            kind: "feature",
            index: rowOrFeature,
            layer_id: "layer-1",
          },
        ],
      },
    },
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("useStageLineageLinks", () => {
  const roots: Root[] = [];

  beforeEach(() => {
    api.resolveArtifactLineage.mockReset();
  });

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
  });

  function mount(options: UseStageLineageLinksOptions) {
    const view: { current: StageLineageLinks | null } = { current: null };
    function Harness(props: UseStageLineageLinksOptions) {
      view.current = useStageLineageLinks(props);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    roots.push(root);
    act(() => root.render(<Harness {...options} />));
    return {
      get links(): StageLineageLinks {
        if (!view.current) throw new Error("not mounted");
        return view.current;
      },
      rerender(next: UseStageLineageLinksOptions) {
        act(() => root.render(<Harness {...next} />));
      },
    };
  }

  const ids = Array.from(
    { length: 65 },
    (_, i) => `scan-${String(i).padStart(2, "0")}`,
  );
  const sequence = {
    workspaceId: "ws-1",
    openPanes: [
      { paneId: "pane-table", artifactId: "table-1" },
      {
        paneId: "images",
        artifactId: "scan-00",
        sequenceArtifactIds: [...ids, "scan-01"],
      },
    ],
    graphArtifactIds: Array.from(
      { length: 260 },
      (_, index) => `other-${index}`,
    ),
  };
  const selection = {
    artifactId: "table-1",
    items: [{ kind: "row" as const, index: 8 }],
  };

  function scanAnswer(id: string): ResolveLineageResponse {
    return {
      source_artifact_id: "table-1",
      targets: {
        [id]: {
          artifact_id: id,
          artifact_type: "file.image",
          relationship: "upstream",
          status: "resolved",
          matches: [{ artifact_id: id, kind: "page", index: 0 }],
        },
      },
    };
  }

  it("publishes all batches together and pins their combined matches", async () => {
    const first = Promise.withResolvers<ResolveLineageResponse>();
    const last = Promise.withResolvers<ResolveLineageResponse>();
    api.resolveArtifactLineage
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(last.promise);
    const view = mount(sequence);

    act(() => view.links.publishSelection("pane-table", selection));

    const requests = api.resolveArtifactLineage.mock.calls.map(
      ([, body]) => body,
    );
    expect(requests.map((body) => body.target_artifact_ids)).toEqual([
      ids.slice(0, 64),
      ids.slice(64),
    ]);
    for (const body of requests) {
      expect(body.graph_artifact_ids).toHaveLength(256);
      expect(body.graph_artifact_ids).toEqual(
        expect.arrayContaining(["table-1", ...body.target_artifact_ids]),
      );
    }

    await act(async () => last.resolve(scanAnswer("scan-64")));

    expect(view.links.incomingFor("images", "scan-00")).toBeNull();

    await act(async () => first.resolve(scanAnswer("scan-02")));

    const merged = view.links.mergeInteraction("images", "scan-00");
    expect(merged?.lineageIncoming).toMatchObject({
      selectionRevision: 1,
      pageMatches: [{ artifactId: "scan-02" }, { artifactId: "scan-64" }],
    });
    expect(view.links.mergeInteraction("images", "scan-00")).toBe(merged);

    act(() => view.links.setSyncMode("images", "pinned"));
    act(() => view.links.clearSelection());

    expect(view.links.incomingFor("images", "scan-00")).toEqual({
      ...merged?.lineageIncoming,
      syncMode: "pinned",
    });

    view.rerender({
      ...sequence,
      openPanes: [
        {
          paneId: "images",
          artifactId: "scan-00",
          sequenceArtifactIds: ids.slice(0, 2),
        },
      ],
    });

    expect(view.links.syncModeFor("images")).toBe("follow");
  });

  it("keeps a successful batch when another fails", async () => {
    api.resolveArtifactLineage
      .mockRejectedValueOnce(new Error("Unavailable"))
      .mockResolvedValueOnce(scanAnswer("scan-64"));
    const view = mount(sequence);

    await act(async () => view.links.publishSelection("pane-table", selection));

    expect(view.links.incomingFor("images", "scan-00")?.pageMatches).toEqual([
      { artifactId: "scan-64", kind: "page", index: 0 },
    ]);
  });

  it("aborts every superseded batch and ignores late answers", async () => {
    const previous = Promise.withResolvers<ResolveLineageResponse>();
    api.resolveArtifactLineage
      .mockReturnValueOnce(previous.promise)
      .mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce(scanAnswer("scan-02"))
      .mockResolvedValueOnce({ targets: {} });
    const view = mount(sequence);
    act(() => view.links.publishSelection("pane-table", selection));

    await act(async () =>
      view.links.publishSelection("pane-table", {
        artifactId: "table-1",
        items: [{ kind: "row", index: 4 }],
      }),
    );
    await act(async () => previous.resolve(scanAnswer("scan-64")));

    const signals = api.resolveArtifactLineage.mock.calls.map(
      ([, , signal]) => signal,
    );
    expect(signals.map((signal) => signal.aborted)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(view.links.incomingFor("images", "scan-00")).toMatchObject({
      selectionRevision: 2,
      pageMatches: [{ artifactId: "scan-02" }],
    });
  });

  it("aborts pending batches on unmount", () => {
    api.resolveArtifactLineage.mockImplementation(() => new Promise(() => {}));
    const view = mount(sequence);
    act(() => view.links.publishSelection("pane-table", selection));

    act(() => roots.pop()?.unmount());

    expect(
      api.resolveArtifactLineage.mock.calls.map(
        ([, , signal]) => signal.aborted,
      ),
    ).toEqual([true, true]);
  });

  it("resolves a published row onto the other panes and never echoes it back", async () => {
    api.resolveArtifactLineage.mockResolvedValue(answer(4));
    const view = mount({
      workspaceId: "ws-1",
      openPanes: PANES,
      graphArtifactIds: ["table-1", "map-1", "table-1"],
    });

    act(() =>
      view.links.publishSelection("pane-table", {
        artifactId: "table-1",
        items: [{ kind: "row", index: 3 }],
      }),
    );
    await flush();

    expect(api.resolveArtifactLineage).toHaveBeenCalledTimes(1);
    const [workspaceId, body, signal] =
      api.resolveArtifactLineage.mock.calls[0] ?? [];
    expect(workspaceId).toBe("ws-1");
    expect(body).toEqual({
      source_artifact_id: "table-1",
      items: [{ kind: "row", index: 3 }],
      target_artifact_ids: ["map-1"],
      graph_artifact_ids: ["table-1", "map-1"],
      max_hops: 8,
    });
    expect(signal).toBeInstanceOf(AbortSignal);

    expect(view.links.incomingFor("pane-map", "map-1")).toMatchObject({
      syncMode: "follow",
      sourcePaneId: "pane-table",
      status: "resolved",
      featureMatches: [
        { artifactId: "features-1", layerId: "layer-1", featureIndex: 4 },
      ],
    });
    expect(view.links.incomingFor("pane-table", "table-1")).toBeNull();
  });

  it("asks nothing for a pane that is off, and pins what a pane showed", async () => {
    api.resolveArtifactLineage.mockResolvedValue(answer(4));
    const view = mount({
      workspaceId: "ws-1",
      openPanes: PANES,
      graphArtifactIds: [],
    });
    act(() => view.links.setSyncMode("pane-map", "off"));
    act(() =>
      view.links.publishSelection("pane-table", {
        artifactId: "table-1",
        items: [{ kind: "row", index: 3 }],
      }),
    );
    await flush();
    expect(api.resolveArtifactLineage).not.toHaveBeenCalled();
    expect(view.links.syncModeFor("pane-map")).toBe("off");

    act(() => view.links.setSyncMode("pane-map", "follow"));
    await flush();
    expect(api.resolveArtifactLineage).toHaveBeenCalledTimes(1);

    act(() => view.links.setSyncMode("pane-map", "pinned"));
    api.resolveArtifactLineage.mockResolvedValue(answer(9));
    act(() =>
      view.links.publishSelection("pane-table", {
        artifactId: "table-1",
        items: [{ kind: "row", index: 5 }],
      }),
    );
    await flush();
    // A pinned pane is no longer a target, and keeps the old feature.
    expect(api.resolveArtifactLineage).toHaveBeenCalledTimes(1);
    expect(view.links.incomingFor("pane-map", "map-1")).toMatchObject({
      syncMode: "pinned",
      featureMatches: [{ featureIndex: 4 }],
    });
  });

  it("aborts a resolve the next selection replaces", async () => {
    const signals: AbortSignal[] = [];
    api.resolveArtifactLineage.mockImplementation(
      (_workspace: string, _body: unknown, signal: AbortSignal) => {
        signals.push(signal);
        return new Promise(() => {});
      },
    );
    const view = mount({
      workspaceId: "ws-1",
      openPanes: PANES,
      graphArtifactIds: [],
    });
    act(() =>
      view.links.publishSelection("pane-table", {
        artifactId: "table-1",
        items: [{ kind: "row", index: 1 }],
      }),
    );
    act(() =>
      view.links.publishSelection("pane-table", {
        artifactId: "table-1",
        items: [{ kind: "row", index: 2 }],
      }),
    );
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
  });

  it("keeps a manual link and the same context object across renders", async () => {
    api.resolveArtifactLineage.mockResolvedValue(answer(4));
    const view = mount({
      workspaceId: "ws-1",
      openPanes: PANES,
      graphArtifactIds: [],
    });
    const onSelectionChange = vi.fn();
    const manual: ArtifactViewerInteractionContext = {
      outgoingFields: ["name"],
      selection: { kind: "key-selection", items: [] },
      incoming: [],
      onFieldsChange: vi.fn(),
      onSelectionChange,
      onActivityChange: vi.fn(),
    };

    expect(view.links.mergeInteraction("pane-map", null, manual)).toBe(manual);

    const first = view.links.mergeInteraction("pane-map", "map-1", manual);
    expect(first?.outgoingFields).toEqual(["name"]);
    expect(first?.onSelectionChange).toBe(onSelectionChange);
    expect(first?.lineageIncoming).toBeNull();
    expect(view.links.mergeInteraction("pane-map", "map-1", manual)).toBe(
      first,
    );

    const bare = view.links.mergeInteraction("pane-table", "table-1");
    expect(bare?.incoming).toEqual([]);
    expect(() => bare?.onActivityChange(null)).not.toThrow();

    act(() =>
      bare?.onLineageSelectionChange?.({
        artifactId: "table-1",
        items: [{ kind: "row", index: 3 }],
      }),
    );
    await flush();

    // The publisher shows its row as selected without a manual link.
    expect(
      view.links.mergeInteraction("pane-table", "table-1")?.selection.items,
    ).toEqual([{ values: {}, sourceIndex: 3 }]);
    const linked = view.links.mergeInteraction("pane-map", "map-1", manual);
    expect(linked).not.toBe(first);
    expect(linked?.lineageIncoming?.featureMatches).toHaveLength(1);
    expect(view.links.mergeInteraction("pane-map", "map-1", manual)).toBe(
      linked,
    );
  });

  it("exposes the driving selection and its answer, and clears them", async () => {
    api.resolveArtifactLineage.mockResolvedValue(answer(4));
    const view = mount({
      workspaceId: "ws-1",
      openPanes: PANES,
      graphArtifactIds: [],
    });
    expect(view.links.activeSourcePaneId).toBeNull();
    expect(view.links.activeSelection).toBeNull();

    const selection = {
      artifactId: "table-1",
      items: [{ kind: "row" as const, index: 3 }],
    };
    act(() => view.links.publishSelection("pane-table", selection));
    await flush();
    expect(view.links.activeSourcePaneId).toBe("pane-table");
    expect(view.links.activeSelection).toEqual(selection);
    expect(view.links.resolvedByArtifactId["map-1"]).toMatchObject({
      status: "resolved",
      sourcePaneId: "pane-table",
    });

    act(() => view.links.clearSelection());
    expect(view.links.activeSourcePaneId).toBeNull();
    expect(view.links.activeSelection).toBeNull();
    expect(view.links.incomingFor("pane-map", "map-1")).toBeNull();
  });

  it("forgets the selection when its pane closes", async () => {
    api.resolveArtifactLineage.mockResolvedValue(answer(4));
    const view = mount({
      workspaceId: "ws-1",
      openPanes: PANES,
      graphArtifactIds: [],
    });
    act(() =>
      view.links.publishSelection("pane-table", {
        artifactId: "table-1",
        items: [{ kind: "row", index: 3 }],
      }),
    );
    await flush();
    expect(view.links.incomingFor("pane-map", "map-1")).not.toBeNull();

    view.rerender({
      workspaceId: "ws-1",
      openPanes: [{ paneId: "pane-map", artifactId: "map-1" }],
      graphArtifactIds: [],
    });
    expect(view.links.incomingFor("pane-map", "map-1")).toBeNull();
  });

  it("drops a pin when its pane switches to another artifact", async () => {
    api.resolveArtifactLineage.mockResolvedValue(answer(4));
    const view = mount({
      workspaceId: "ws-1",
      openPanes: PANES,
      graphArtifactIds: [],
    });
    act(() =>
      view.links.publishSelection("pane-table", {
        artifactId: "table-1",
        items: [{ kind: "row", index: 3 }],
      }),
    );
    await flush();
    act(() => view.links.setSyncMode("pane-map", "pinned"));
    expect(view.links.syncModeFor("pane-map")).toBe("pinned");

    // The same artifact again is not a switch.
    view.rerender({
      workspaceId: "ws-1",
      openPanes: [...PANES],
      graphArtifactIds: [],
    });
    expect(view.links.syncModeFor("pane-map")).toBe("pinned");

    view.rerender({
      workspaceId: "ws-1",
      openPanes: [
        { paneId: "pane-table", artifactId: "table-1" },
        { paneId: "pane-map", artifactId: "map-2" },
      ],
      graphArtifactIds: [],
    });
    expect(view.links.syncModeFor("pane-map")).toBe("follow");
    expect(view.links.incomingFor("pane-map", "map-2")).toBeNull();
  });

  it("exposes every pane's mode and restores a saved view's modes at once", () => {
    const view = mount({
      workspaceId: "ws-1",
      openPanes: PANES,
      graphArtifactIds: [],
    });
    act(() => view.links.setSyncMode("pane-map", "off"));
    expect(view.links.paneModes).toEqual({ "pane-map": "off" });

    act(() =>
      view.links.applySyncModes({
        "pane-table": "filter",
        "pane-map": "follow",
      }),
    );
    expect(view.links.paneModes).toEqual({
      "pane-table": "filter",
      "pane-map": "follow",
    });
    expect(view.links.syncModeFor("pane-table")).toBe("filter");
    expect(view.links.syncModeFor("pane-map")).toBe("follow");
  });
});
