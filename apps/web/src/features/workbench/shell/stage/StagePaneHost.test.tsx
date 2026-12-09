// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import { createWorkflowNodeData } from "../../authoring/types";
import type { ArtifactViewerNode } from "../../artifacts/artifact-viewer";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { RoomInstanceState } from "../../collaboration/protocol";
import { nodeSpecFixture } from "../../test-fixtures";

import type { PaneSourceOption } from "./PaneSourcePicker";
import {
  StagePaneHost,
  StagePaneProvider,
  stageOutputKey,
  type StagePaneData,
} from "./StagePaneHost";
import type { SplitPaneRenderMeta } from "./SplitTreeRenderer";
import type { PaneSource, SplitAxis, StagePane } from "./stage-types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function mount(element: React.ReactElement): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => root.render(element));
  return container;
}

const fileRef: ArtifactRef = {
  artifact_id: "art-1",
  artifact_type: "file.bin",
  schema_version: 1,
};

const spec = nodeSpecFixture({
  operator_id: "ocr.transcribe",
  title: "Transcribe pages",
  description: "Reads the text of scanned pages.",
  outputs: [
    {
      name: "transcript",
      title: "Transcript",
      direction: "output",
      kind: "artifact",
      shape: "one",
      accepted_shapes: ["one"],
      required: false,
      variadic: false,
      instance_plugs: false,
    },
  ],
});

const step = {
  id: "step-1",
  position: { x: 0, y: 0 },
  data: createWorkflowNodeData(spec),
};

const viewer: ArtifactViewerNode = {
  id: "card-1",
  position: { x: 0, y: 0 },
  data: {
    layout: null,
    mode: null,
    title: "Parish register",
    artifactRef: fileRef,
  },
};

const running: RoomInstanceState = {
  project_id: "project",
  graph_id: "graph",
  call_path: [],
  node_id: "step-1",
  map_index: null,
  state: "running",
  fingerprint: "fp",
  last_result_fingerprint: "fp",
  error: null,
};

const surface: CellCardSurfaceData = {
  kind: "operator",
  progress: {
    latestMessage: "Reading page 2",
    current: 2,
    total: 5,
    recentMessages: [],
  },
  canCancel: true,
  onCancelRun: () => undefined,
};

function data(overrides: Partial<StagePaneData> = {}): StagePaneData {
  return {
    workspaceId: "workspace",
    projectId: null,
    graphId: null,
    refreshToken: 0,
    artifactTypes: [],
    registry: null,
    viewers: [viewer],
    viewerEdges: [],
    nodes: [step],
    edges: [],
    origins: [],
    instanceStates: {},
    surfaces: {},
    canEdit: true,
    canStartRun: true,
    onConfigChange: vi.fn(),
    onRunNode: vi.fn(),
    onCancelRun: vi.fn(),
    onShowOnCanvas: vi.fn(),
    onSplitBeside: vi.fn(),
    ...overrides,
  };
}

function hostPane(source: PaneSource): StagePane {
  return { id: "pane-a", source };
}

function meta(
  overrides: Partial<SplitPaneRenderMeta> = {},
): SplitPaneRenderMeta {
  return {
    isActive: true,
    isMaximized: false,
    paneCount: 2,
    canSplit: true,
    canClose: true,
    ...overrides,
  };
}

const cardOption: PaneSourceOption = {
  id: "card:card-1",
  group: "cards",
  label: "Parish register",
  source: { kind: "card", cardId: "card-1" },
};

const outputOption: PaneSourceOption = {
  id: "output:step-1:transcript",
  group: "outputs",
  label: "Transcript",
  detail: "Transcribe pages",
  source: { kind: "output", nodeId: "step-1", port: "transcript" },
};

function renderHost(
  source: PaneSource,
  paneData: StagePaneData,
  options: readonly PaneSourceOption[],
  handlers: {
    onSplit?: (paneId: string, axis: SplitAxis, source: PaneSource) => void;
    onClosePane?: (paneId: string) => void;
    onToggleMaximize?: (paneId: string) => void;
    onSetSource?: (paneId: string, source: PaneSource) => void;
  } = {},
  paneMeta: SplitPaneRenderMeta = meta(),
): HTMLElement {
  return mount(
    <StagePaneProvider value={paneData}>
      <StagePaneHost
        pane={hostPane(source)}
        meta={paneMeta}
        options={options}
        openSources={[source]}
        onSplit={(paneId, axis, source) => {
          handlers.onSplit?.(paneId, axis, source);
        }}
        onClosePane={(paneId) => {
          handlers.onClosePane?.(paneId);
        }}
        onToggleMaximize={(paneId) => {
          handlers.onToggleMaximize?.(paneId);
        }}
        onSetSource={(paneId, source) => {
          handlers.onSetSource?.(paneId, source);
        }}
      />
    </StagePaneProvider>,
  );
}

describe("StagePaneHost", () => {
  it("draws a card through the presentation registry", () => {
    const container = renderHost({ kind: "card", cardId: "card-1" }, data(), [
      cardOption,
    ]);
    expect(container.querySelector("[data-stage-pane='card']")).not.toBeNull();
    expect(container.textContent).toContain("Parish register");
    expect(
      container.querySelector("button[aria-label='Parish register']"),
    ).not.toBeNull();
  });

  it("shows a live run beside an output", () => {
    const container = renderHost(
      { kind: "output", nodeId: "step-1", port: "transcript" },
      data({
        instanceStates: { "step-1": running },
        surfaces: { "step-1": surface },
        outputOverride: {
          [stageOutputKey("step-1", "transcript")]: fileRef,
        },
      }),
      [outputOption, cardOption],
    );
    const status = container.querySelector("[data-pane-run-status='running']");
    expect(status?.textContent).toContain("Working 2/5");
    expect(container.textContent).toContain("Transcript");
  });

  it("draws a step as its config", () => {
    const container = renderHost({ kind: "node", nodeId: "step-1" }, data(), [
      outputOption,
    ]);
    expect(container.textContent).toContain("Transcribe pages");
    expect(container.textContent).toContain("Reads the text of scanned pages.");
    expect(
      container.querySelector("button[aria-label='Show on canvas']"),
    ).not.toBeNull();
  });

  it("hands a decision queue pane to the bridge, provider or not", () => {
    // The queue draws its own PaneShell and reads no Graph data, so a test can
    // mount it without a provider at all.
    const container = mount(
      <StagePaneHost
        pane={hostPane({ kind: "decision-queue", nodeId: "step-1" })}
        meta={meta()}
        options={[outputOption]}
        openSources={[]}
        onSplit={() => undefined}
        onClosePane={() => undefined}
        onToggleMaximize={() => undefined}
        onSetSource={() => undefined}
        renderDecisionQueueSlot={(_pane, _meta, windowControls) => (
          <div data-queue-slot="">{windowControls}</div>
        )}
      />,
    );
    const slot = container.querySelector("[data-queue-slot]");
    expect(slot).not.toBeNull();
    expect(
      slot?.querySelector("button[aria-label='Close pane']"),
    ).not.toBeNull();
    expect(container.textContent).not.toContain("This step is no longer");
  });

  it("splits, maximizes and closes the pane", () => {
    const onSplit =
      vi.fn<(paneId: string, axis: SplitAxis, source: PaneSource) => void>();
    const onClosePane = vi.fn<(paneId: string) => void>();
    const onToggleMaximize = vi.fn<(paneId: string) => void>();
    const container = renderHost(
      { kind: "card", cardId: "card-1" },
      data(),
      [cardOption, outputOption],
      { onSplit, onClosePane, onToggleMaximize },
    );
    const click = (label: string) => {
      const button = container.querySelector(`button[aria-label='${label}']`);
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error(`missing ${label}`);
      }
      React.act(() => button.click());
    };
    click("Split right");
    click("Split down");
    click("Maximize");
    click("Close pane");
    expect(onSplit).toHaveBeenCalledWith("pane-a", "row", outputOption.source);
    expect(onSplit).toHaveBeenCalledWith("pane-a", "col", outputOption.source);
    expect(onToggleMaximize).toHaveBeenCalledWith("pane-a");
    expect(onClosePane).toHaveBeenCalledWith("pane-a");
  });

  it("hides split once four panes are open", () => {
    const container = renderHost(
      { kind: "card", cardId: "card-1" },
      data(),
      [cardOption],
      {},
      meta({ canSplit: false, paneCount: 4 }),
    );
    expect(
      container.querySelector("button[aria-label='Split right']"),
    ).toBeNull();
    expect(
      container.querySelector("button[aria-label='Close pane']"),
    ).not.toBeNull();
  });
});
