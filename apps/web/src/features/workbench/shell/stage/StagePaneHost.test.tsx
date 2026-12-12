// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef, RunNodeResult } from "@/lib/api";
import { reportClientError } from "@/lib/report-client-error";
import {
  WorkspaceContextScope,
  type WorkspaceContextValue,
} from "@/features/workspaces/workspace-context";

import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import { defaultPresentationRegistry } from "../../artifacts/presentation/registry";
import type { ArtifactPresentationEntry } from "../../artifacts/presentation/types";
import { createWorkflowNodeData } from "../../authoring/types";
import {
  ARTIFACT_VIEWER_INPUT_HANDLE,
  type ArtifactViewerEdge,
  type ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { RoomInstanceState } from "../../collaboration/protocol";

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

const api = vi.hoisted(() => ({
  callNodeTool: vi.fn(),
  fetchArtifactJsonPayload: vi.fn(),
  getArtifactTableSchema: vi.fn(),
  getArtifactTablePage: vi.fn(),
  getRelatedArtifactLineage: vi.fn(),
}));

vi.mock("@/lib/report-client-error", () => ({ reportClientError: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    callNodeTool: api.callNodeTool,
    fetchArtifactJsonPayload: api.fetchArtifactJsonPayload,
    getArtifactTableSchema: api.getArtifactTableSchema,
    getArtifactTablePage: api.getArtifactTablePage,
    getRelatedArtifactLineage: api.getRelatedArtifactLineage,
  };
});

/** One macrotask, with React's effects and the mock's promise chain inside it. */
async function flush(): Promise<void> {
  return React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }) as unknown as Promise<void>;
}

async function settle(ready: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (ready()) return;
    await flush();
  }
  throw new Error("the live call never settled");
}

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
  mark: { kind: "artifact", artifactTypeId: "table.data" },
  label: "Parish register",
  source: { kind: "card", cardId: "card-1" },
};

const outputOption: PaneSourceOption = {
  id: "output:step-1:transcript",
  group: "outputs",
  mark: { kind: "artifact", artifactTypeId: "scalar.text" },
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

/** A step that takes exactly one artifact, so any pane value can run it. */
const transcriber = {
  id: "step-live",
  position: { x: 0, y: 0 },
  data: createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: "ocr.transcribe",
      title: "Transcribe pages",
      inputs: [
        artifactPortFixture({
          name: "scan",
          direction: "input",
          required: true,
          artifact_type: { id: "file.bin", schema_version: 1 },
        }),
      ],
      outputs: [
        artifactPortFixture({
          name: "transcript",
          direction: "output",
          required: false,
          artifact_type: { id: "scalar.text", schema_version: 1 },
        }),
      ],
    }),
  ),
};

const catalog = {
  areas: [],
  artifact_conversions: [],
  artifact_types: [],
  nodes: [],
  packs: [],
  plugins: [],
  tasks: [],
};

const liveOutput: ArtifactRef = {
  artifact_id: "art-out",
  artifact_type: "scalar.text",
  schema_version: 1,
};

function liveData(overrides: Partial<StagePaneData> = {}): StagePaneData {
  return data({
    projectId: "project",
    graphId: "graph",
    registry: catalog,
    nodes: [transcriber],
    ...overrides,
  });
}

function buttonNamed(root: ParentNode, name: string): HTMLButtonElement {
  const button = [...root.querySelectorAll("button")].find(
    (element) =>
      element.getAttribute("aria-label") === name ||
      element.textContent?.trim() === name,
  );
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`no control named ${name}`);
  }
  return button;
}

async function click(root: ParentNode, name: string): Promise<void> {
  const button = buttonNamed(root, name);
  await React.act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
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

  it("draws the output a following card presents, not the empty notice", () => {
    const fedViewer: ArtifactViewerNode = {
      id: "card-1",
      position: { x: 0, y: 0 },
      data: { layout: null, mode: "artifact", title: null, artifactRef: null },
    };
    const feed: ArtifactViewerEdge = {
      id: "link-1",
      source: "step-1",
      target: "card-1",
      targetHandle: ARTIFACT_VIEWER_INPUT_HANDLE,
      data: { sourcePortName: "transcript" },
    };
    const run: RunNodeResult = {
      node_id: "step-1",
      status: "succeeded",
      error: null,
      outputs: [
        {
          port: "transcript",
          kind: "single",
          artifacts: [],
          value: fileRef,
        },
      ],
      result_fingerprint: "fp",
      created_at: null,
    };
    const producer = {
      ...step,
      data: { ...step.data, run },
    };
    const container = renderHost(
      { kind: "card", cardId: "card-1" },
      data({
        viewers: [fedViewer],
        viewerEdges: [feed],
        nodes: [producer],
      }),
      [cardOption],
    );
    expect(container.querySelector("[data-stage-pane='card']")).not.toBeNull();
    expect(container.textContent).not.toContain("This card is empty");
    // The header names the feed the way the canvas does: the producing step's
    // output, not the stored ref the card does not have.
    expect(container.textContent).toContain("Transcript");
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
    // A split opens a chooser that remembers the pane and what it draws.
    const chooser: PaneSource = {
      kind: "chooser",
      originPaneId: "pane-a",
      originArtifactId: "art-1",
    };
    expect(onSplit).toHaveBeenCalledWith("pane-a", "row", chooser);
    expect(onSplit).toHaveBeenCalledWith("pane-a", "col", chooser);
    expect(onToggleMaximize).toHaveBeenCalledWith("pane-a");
    expect(onClosePane).toHaveBeenCalledWith("pane-a");
  });

  it("disables split with an explanatory tooltip once the pane ceiling is reached", () => {
    const onSplit = vi.fn();
    const container = renderHost(
      { kind: "card", cardId: "card-1" },
      data(),
      [cardOption],
      { onSplit },
      meta({ canSplit: false, paneCount: 8 }),
    );
    const splitRight = container.querySelector<HTMLButtonElement>(
      "button[aria-label='Split right']",
    );
    const splitDown = container.querySelector<HTMLButtonElement>(
      "button[aria-label='Split down']",
    );
    expect(splitRight).not.toBeNull();
    expect(splitRight?.disabled).toBe(true);
    expect(splitRight?.getAttribute("title")).toContain("Up to 8 panes");
    expect(splitDown?.disabled).toBe(true);
    expect(
      container.querySelector("button[aria-label='Close pane']"),
    ).not.toBeNull();
  });

  it("renders a Data flow tile inside PaneShell", () => {
    const container = renderHost(
      { kind: "flow" },
      data(),
      [cardOption],
      {},
      meta({ paneCount: 2 }),
    );
    expect(container.querySelector("[data-stage-pane='flow']")).not.toBeNull();
  });

  it("hides maximize while the pane is the Stage's only one", () => {
    const container = renderHost(
      { kind: "card", cardId: "card-1" },
      data(),
      [cardOption],
      {},
      meta({ paneCount: 1 }),
    );
    expect(container.querySelector("button[aria-label='Maximize']")).toBeNull();
    expect(
      container.querySelector("button[aria-label='Close pane']"),
    ).not.toBeNull();
  });

  it("offers restore, not maximize, to the pane that fills the Stage", () => {
    const container = renderHost(
      { kind: "card", cardId: "card-1" },
      data(),
      [cardOption],
      {},
      meta({ paneCount: 2, isMaximized: true }),
    );
    expect(
      container.querySelector("button[aria-label='Restore']"),
    ).not.toBeNull();
    expect(container.querySelector("button[aria-label='Maximize']")).toBeNull();
  });

  it("runs a matching Graph step on the pane's artifact", async () => {
    api.callNodeTool.mockResolvedValue({
      fingerprint: "fp-1",
      outputs: { transcript: liveOutput },
    });
    const onSplitBeside = vi.fn();
    const container = renderHost(
      { kind: "artifact", ref: fileRef, title: "Register" },
      liveData({ onSplitBeside }),
      [cardOption],
    );

    // The only matching step: a button named after it, no menu to open.
    const trigger = buttonNamed(container, "Transcribe pages");
    expect(trigger.hasAttribute("aria-haspopup")).toBe(false);
    await click(container, "Transcribe pages");

    expect(api.callNodeTool).toHaveBeenCalledOnce();
    const [workspace, project, graph, nodeId, body] =
      api.callNodeTool.mock.calls[0] ?? [];
    expect([workspace, project, graph, nodeId]).toEqual([
      "workspace",
      "project",
      "graph",
      "step-live",
    ]);
    expect(body).toMatchObject({
      arguments: [{ to_port: "scan", value: fileRef, conversion_path: [] }],
    });

    // The pane's line under the header, not a notice inside the body.
    await settle(() =>
      Boolean(container.querySelector("[data-live-tool-bar='preview']")),
    );
    const bar = container.querySelector("[data-pane-slot='sub-header']");
    expect(bar?.textContent).toContain("Transcribe pages finished");

    await click(bar ?? container, "Open beside");
    expect(onSplitBeside).toHaveBeenCalledExactlyOnceWith("pane-a", {
      kind: "artifact",
      ref: liveOutput,
      title: "Transcribe pages",
    });
    expect(container.querySelector("[data-live-tool-bar]")).toBeNull();
  });

  it("offers nothing when no Graph step takes the pane's artifact", () => {
    const container = renderHost(
      { kind: "artifact", ref: fileRef, title: "Register" },
      liveData({ registry: catalog, nodes: [] }),
      [cardOption],
    );
    expect(container.querySelector("[data-live-tool-menu]")).toBeNull();
    expect(container.querySelector("[data-pane-slot='sub-header']")).toBeNull();
  });

  it("asks for run permission before it offers a step", () => {
    const container = renderHost(
      { kind: "artifact", ref: fileRef, title: "Register" },
      liveData({ canStartRun: false }),
      [cardOption],
    );
    const trigger = buttonNamed(container, "Transcribe pages");
    expect(trigger.disabled).toBe(true);
  });

  describe("when a viewer throws", () => {
    /** A renderer that throws for one artifact and draws a marker for the rest. */
    function breakRendererFor(brokenId: string) {
      const base = defaultPresentationRegistry.resolve({});
      const entry: ArtifactPresentationEntry = {
        ...base,
        PaneRenderer: ({ artifact }) => {
          if (artifact.artifact_id === brokenId) {
            throw new Error("renderer exploded");
          }
          return <div data-viewer-ok={artifact.artifact_id} />;
        },
      };
      vi.spyOn(defaultPresentationRegistry, "resolve").mockReturnValue(entry);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    }

    const okRef: ArtifactRef = { ...fileRef, artifact_id: "art-2" };

    function twoPanes(first: ArtifactRef, second: ArtifactRef) {
      const sources: PaneSource[] = [
        { kind: "artifact", ref: first, title: "First" },
        { kind: "artifact", ref: second, title: "Second" },
      ];
      return (
        <StagePaneProvider value={data()}>
          {sources.map((source, index) => (
            <StagePaneHost
              key={index}
              pane={{ id: `pane-${index}`, source }}
              meta={meta()}
              options={[]}
              openSources={sources}
              onSplit={() => undefined}
              onClosePane={() => undefined}
              onToggleMaximize={() => undefined}
              onSetSource={() => undefined}
            />
          ))}
        </StagePaneProvider>
      );
    }

    afterEach(() => vi.mocked(reportClientError).mockClear());

    it("keeps the pane's header and the other pane", () => {
      breakRendererFor("art-1");
      const container = mount(twoPanes(fileRef, okRef));

      expect(container.querySelectorAll("[role=alert]")).toHaveLength(1);
      expect(
        container.querySelector("[data-viewer-ok='art-2']"),
      ).not.toBeNull();
      // The broken pane keeps its window controls, so it can still be closed.
      expect(
        container.querySelectorAll("button[aria-label='Close pane']"),
      ).toHaveLength(2);
      expect(reportClientError).toHaveBeenCalledTimes(1);
      expect(reportClientError).toHaveBeenCalledWith(
        expect.objectContaining({ message: "renderer exploded" }),
        expect.objectContaining({ boundary: "pane" }),
      );
    });

    it("recovers when the pane is pointed at another artifact", () => {
      breakRendererFor("art-1");
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      roots.push(root);
      React.act(() => root.render(twoPanes(fileRef, okRef)));
      expect(container.querySelectorAll("[role=alert]")).toHaveLength(1);

      React.act(() => root.render(twoPanes(okRef, okRef)));

      expect(container.querySelectorAll("[role=alert]")).toHaveLength(0);
      expect(container.querySelectorAll("[data-viewer-ok]")).toHaveLength(2);
    });
  });

  it("forwards selection-link interaction context for card and output panes", () => {
    const selectionInteractionFor = vi.fn().mockReturnValue({
      outgoingFields: new Set(["seat_id"]),
      selection: { kind: "key-selection", items: [] },
      incoming: [],
      onFieldsChange: vi.fn(),
      onSelectionChange: vi.fn(),
      onActivityChange: vi.fn(),
    });
    renderHost(
      { kind: "card", cardId: "card-1" },
      data({ selectionInteractionFor }),
      [cardOption],
    );
    expect(selectionInteractionFor).toHaveBeenCalledWith(
      { kind: "card", cardId: "card-1" },
      "pane-a",
      "art-1",
    );

    selectionInteractionFor.mockClear();
    renderHost(
      { kind: "output", nodeId: "step-1", port: "transcript" },
      data({
        selectionInteractionFor,
        outputOverride: {
          [stageOutputKey("step-1", "transcript")]: fileRef,
        },
      }),
      [outputOption],
    );
    expect(selectionInteractionFor).toHaveBeenCalledWith(
      {
        kind: "output",
        nodeId: "step-1",
        port: "transcript",
        historyId: undefined,
      },
      "pane-a",
      "art-1",
    );

    selectionInteractionFor.mockClear();
    renderHost(
      { kind: "artifact", ref: fileRef, title: "Library file" },
      data({ selectionInteractionFor }),
      [],
    );
    expect(selectionInteractionFor).toHaveBeenCalledWith(
      { kind: "artifact", ref: fileRef },
      "pane-a",
      "art-1",
    );
  });

  it("puts the linked-selection control in the header once a second pane is open", () => {
    const onModeChange = vi.fn();
    const paneSyncFor = vi.fn().mockReturnValue({
      mode: "filter",
      onModeChange,
      receiving: true,
    });
    const split = renderHost(
      { kind: "card", cardId: "card-1" },
      data({ paneSyncFor }),
      [cardOption],
    );
    expect(paneSyncFor).toHaveBeenCalledWith("pane-a", {
      kind: "card",
      cardId: "card-1",
    });
    const trigger = split.querySelector('[data-pane-sync="filter"]');
    expect(trigger?.getAttribute("aria-label")).toBe(
      "Linked selection: Filter",
    );

    const alone = renderHost(
      { kind: "card", cardId: "card-1" },
      data({ paneSyncFor }),
      [cardOption],
      {},
      meta({ paneCount: 1 }),
    );
    expect(alone.querySelector("[data-pane-sync]")).toBeNull();

    const unlinked = renderHost(
      { kind: "node", nodeId: "step-1" },
      data({ paneSyncFor: () => null }),
      [],
    );
    expect(unlinked.querySelector("[data-pane-sync]")).toBeNull();
  });

  it("offers Review decisions on a table pane when a decision step reads it, and Start reviewing rows otherwise", () => {
    api.getArtifactTableSchema.mockResolvedValue({
      columns: [],
      total_rows: 0,
    });
    api.getArtifactTablePage.mockResolvedValue({
      columns: [],
      rows: [],
      offset: 0,
      total_rows: 0,
    });
    const workspaceScope = {
      workspace: {
        id: "workspace",
        slug: "ws",
        name: "WS",
        kind: "personal",
        role: "owner",
        capabilities: [],
      },
      workspaces: [],
    } as unknown as WorkspaceContextValue;
    const tableRef: ArtifactRef = {
      artifact_id: "table-1",
      artifact_type: "table.data",
      schema_version: 1,
    };
    const tableArtifactTypes = [
      { key: { id: "table.data", schema_version: 1 }, preview_kind: "table" },
    ] as unknown as StagePaneData["artifactTypes"];
    const decisionNode = {
      id: "decide-1",
      position: { x: 0, y: 0 },
      data: createWorkflowNodeData(
        nodeSpecFixture({
          operator_id: "table.apply_decisions",
          title: "Review decisions",
          inputs: [
            artifactPortFixture({
              name: "items",
              direction: "input",
              artifact_type: { id: "table.data", schema_version: 1 },
            }),
          ],
          outputs: [],
        }),
      ),
    };
    const onOpenDecisionQueue = vi.fn();
    const onStartTableReview = vi.fn();

    const wiredContainer = mount(
      <WorkspaceContextScope value={workspaceScope}>
        <StagePaneProvider
          value={data({
            artifactTypes: tableArtifactTypes,
            nodes: [step, decisionNode],
            edges: [
              {
                id: "e1",
                source: "step-1",
                sourcePort: "transcript",
                target: "decide-1",
                targetPort: "items",
                data: {
                  enabled: true,
                  collectionMode: "direct",
                  conversionPath: [],
                },
              },
            ],
            outputOverride: {
              [stageOutputKey("step-1", "transcript")]: tableRef,
            },
            onOpenDecisionQueue,
            onStartTableReview,
          })}
        >
          <StagePaneHost
            pane={{
              id: "pane-a",
              source: { kind: "output", nodeId: "step-1", port: "transcript" },
            }}
            meta={meta()}
            options={[outputOption]}
            openSources={[
              { kind: "output", nodeId: "step-1", port: "transcript" },
            ]}
            onSplit={() => undefined}
            onClosePane={() => undefined}
            onToggleMaximize={() => undefined}
            onSetSource={() => undefined}
          />
        </StagePaneProvider>
      </WorkspaceContextScope>,
    );
    const reviewBtn = wiredContainer.querySelector<HTMLButtonElement>(
      "[data-table-review-decisions]",
    );
    expect(reviewBtn).not.toBeNull();
    expect(reviewBtn?.textContent).toContain("Review decisions");
    React.act(() => reviewBtn?.click());
    expect(onOpenDecisionQueue).toHaveBeenCalledWith("decide-1");

    const unwiredContainer = mount(
      <WorkspaceContextScope value={workspaceScope}>
        <StagePaneProvider
          value={data({
            artifactTypes: tableArtifactTypes,
            nodes: [step],
            edges: [],
            outputOverride: {
              [stageOutputKey("step-1", "transcript")]: tableRef,
            },
            onOpenDecisionQueue,
            onStartTableReview,
          })}
        >
          <StagePaneHost
            pane={{
              id: "pane-a",
              source: { kind: "output", nodeId: "step-1", port: "transcript" },
            }}
            meta={meta()}
            options={[outputOption]}
            openSources={[
              { kind: "output", nodeId: "step-1", port: "transcript" },
            ]}
            onSplit={() => undefined}
            onClosePane={() => undefined}
            onToggleMaximize={() => undefined}
            onSetSource={() => undefined}
          />
        </StagePaneProvider>
      </WorkspaceContextScope>,
    );
    const startBtn = unwiredContainer.querySelector<HTMLButtonElement>(
      "[data-table-start-review]",
    );
    expect(startBtn).not.toBeNull();
    expect(startBtn?.textContent).toContain("Start reviewing rows");
    React.act(() => startBtn?.click());
    expect(onStartTableReview).toHaveBeenCalledWith(
      {
        kind: "output",
        nodeId: "step-1",
        port: "transcript",
        historyId: undefined,
      },
      tableRef,
    );
  });
});

describe("StagePaneHost chooser pane", () => {
  beforeEach(() => {
    api.callNodeTool.mockReset();
    api.getRelatedArtifactLineage.mockReset();
  });

  const transcriptRef: RunNodeResult["outputs"][number]["artifacts"][number] = {
    artifact_id: "art-tx",
    artifact_type: "scalar.text",
    schema_version: 1,
    content_hash: null,
  };
  const ranStep = {
    ...step,
    data: {
      ...step.data,
      run: {
        node_id: "step-1",
        status: "succeeded",
        error: null,
        outputs: [
          {
            port: "transcript",
            kind: "single",
            artifacts: [transcriptRef],
            value: transcriptRef,
          },
        ],
        result_fingerprint: "fp",
        created_at: null,
      } satisfies RunNodeResult,
    },
  };
  const chooserSource: PaneSource = {
    kind: "chooser",
    originPaneId: "pane-origin",
    originArtifactId: "art-1",
  };

  function renderChooser(
    paneData: StagePaneData,
    options: readonly PaneSourceOption[],
    originSource: PaneSource,
    handlers: {
      onSetSource?: (paneId: string, source: PaneSource) => void;
      onClosePane?: (paneId: string) => void;
    } = {},
  ): HTMLElement {
    const origin: StagePane = { id: "pane-origin", source: originSource };
    const chooser: StagePane = { id: "pane-a", source: chooserSource };
    return mount(
      <StagePaneProvider
        value={{
          ...paneData,
          stagePanes: { "pane-origin": origin, "pane-a": chooser },
        }}
      >
        <StagePaneHost
          pane={chooser}
          meta={meta()}
          options={options}
          openSources={[originSource, chooserSource]}
          onSplit={() => undefined}
          onClosePane={(paneId) => handlers.onClosePane?.(paneId)}
          onToggleMaximize={() => undefined}
          onSetSource={(paneId, source) =>
            handlers.onSetSource?.(paneId, source)
          }
        />
      </StagePaneProvider>,
    );
  }

  it("suggests what lineage relates to the origin pane and opens it in one click", async () => {
    api.getRelatedArtifactLineage.mockResolvedValue({
      artifact_id: "art-1",
      related: [
        {
          artifact_id: "art-tx",
          artifact_type: "scalar.text",
          relationship: "downstream",
          hops: 1,
          has_record_lineage: true,
          roles: [],
        },
      ],
    });
    const onSetSource = vi.fn<(paneId: string, source: PaneSource) => void>();
    const onClosePane = vi.fn<(paneId: string) => void>();
    const container = renderChooser(
      data({ nodes: [ranStep] }),
      [cardOption, outputOption],
      { kind: "card", cardId: "card-1" },
      { onSetSource, onClosePane },
    );

    expect(
      container.querySelector("[data-stage-pane='chooser']"),
    ).not.toBeNull();
    expect(container.textContent).toContain("Open beside Parish register");
    // A chooser asks one question at a time: it cannot be split again.
    expect(
      container.querySelector("button[aria-label='Split right']"),
    ).toBeNull();
    expect(container.querySelector("[data-pane-sync]")).toBeNull();
    // The Graph's flow leads; the related list is one click away.
    expect(container.querySelector("[data-chooser-graph]")).not.toBeNull();
    const listToggle = [
      ...container.querySelectorAll<HTMLElement>("[role='radio']"),
    ].find((radio) => radio.textContent === "List");
    React.act(() => listToggle?.click());
    expect(container.querySelector("[data-chooser-graph]")).toBeNull();

    await settle(() =>
      Boolean(
        container.querySelector(`[data-chooser-row='${outputOption.id}']`),
      ),
    );
    expect(api.getRelatedArtifactLineage).toHaveBeenCalledWith("workspace", {
      artifact_id: "art-1",
      candidate_artifact_ids: ["art-tx"],
      max_hops: 8,
    });
    const row = container.querySelector(
      `[data-chooser-section='related'] [data-chooser-row='${outputOption.id}']`,
    );
    expect(row?.textContent).toContain("Linked · Downstream");

    React.act(() => {
      row?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onSetSource).toHaveBeenCalledExactlyOnceWith(
      "pane-a",
      outputOption.source,
    );

    React.act(() => buttonNamed(container, "Close pane").click());
    expect(onClosePane).toHaveBeenCalledWith("pane-a");
  });

  it("runs a tool on the origin's artifact and turns into its answer", async () => {
    api.callNodeTool.mockResolvedValue({
      fingerprint: "fp-1",
      outputs: { transcript: liveOutput },
    });
    const onSetSource = vi.fn<(paneId: string, source: PaneSource) => void>();
    const container = renderChooser(
      liveData(),
      [cardOption],
      { kind: "artifact", ref: fileRef, title: "Register" },
      { onSetSource },
    );

    const tool = container.querySelector(
      "[data-chooser-section='tools'] [data-chooser-row='tool:step-live']",
    );
    expect(tool?.textContent).toContain("Transcribe pages");
    await React.act(async () => {
      tool?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle(() => onSetSource.mock.calls.length > 0);

    expect(api.callNodeTool).toHaveBeenCalledOnce();
    expect(api.callNodeTool.mock.calls[0]?.[4]).toMatchObject({
      arguments: [{ to_port: "scan", value: fileRef }],
    });
    expect(onSetSource).toHaveBeenCalledExactlyOnceWith("pane-a", {
      kind: "artifact",
      ref: liveOutput,
      title: "Transcribe pages",
    });
  });

  it("closes on Escape without letting the Stage see the key", () => {
    const onClosePane = vi.fn<(paneId: string) => void>();
    const container = renderChooser(
      data(),
      [cardOption, outputOption],
      { kind: "card", cardId: "card-1" },
      { onClosePane },
    );
    const stageListener = vi.fn();
    document.addEventListener("keydown", stageListener);
    const search = container.querySelector("[data-split-chooser-search]");
    expect(document.activeElement).toBe(search);
    React.act(() => {
      search?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    document.removeEventListener("keydown", stageListener);
    expect(onClosePane).toHaveBeenCalledExactlyOnceWith("pane-a");
    expect(stageListener).not.toHaveBeenCalled();
  });
});
