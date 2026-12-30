// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ArtifactOutputValue,
  ArtifactRef,
  RunNodeResult,
} from "@/lib/api";
import * as pdf from "@/lib/api/pdf";
import * as artifacts from "@/lib/api/artifacts";
import {
  useStageLineageLinks,
  type StageLineageLinks,
} from "../../artifacts/selection-links/useStageLineageLinks";
import { reportClientError } from "@/lib/report-client-error";
import {
  WorkspaceContextScope,
  type WorkspaceContextValue,
} from "@/features/workspaces/workspace-context";

import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import {
  canvasOf,
  lookupGraph,
} from "../../artifacts/presentation/live-tool-fixtures";
import { PaneShell } from "../../artifacts/presentation/PaneShell";
import { usePaneChrome } from "../../artifacts/presentation/pane-chrome-context";
import { artifactCardValue } from "../../artifacts/artifact-card";
import { defaultPresentationRegistry } from "../../artifacts/presentation/registry";
import type { ArtifactPresentationEntry } from "../../artifacts/presentation/types";
import * as outputs from "../../artifacts/use-graph-outputs";
import * as windows from "../../artifacts/virtual-raster";
import * as windowRenderer from "../../artifacts/TiffArtifactView";
import { TiffWindowContext } from "../../authoring/tiff-window-context";
import { useTiffWindowActions } from "../use-tiff-window-actions";
import { createWorkflowNodeData } from "../../authoring/types";
import {
  CARD_INPUT_HANDLE_ID,
  type ArtifactCardEdge,
  type ArtifactCardNode,
} from "../../artifacts/card-presentation";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { RoomInstanceState } from "../../collaboration/protocol";

import {
  ViewSessionPaneProvider,
  type ViewSessionPane,
} from "../../artifacts/presentation/view-session-context";
import { liveToolSourceKey } from "./stage-types";
import { StageModeContext } from "./stage-mode";
import type { LiveToolPaneModel } from "./LiveToolCandidatesPane";
import type { PaneSourceOption } from "./PaneSourcePicker";
import { StagePaneHost, stageOutputKey } from "./StagePaneHost";
import {
  StagePaneProvider,
  useStagePaneActions,
  useStagePaneState,
  type StagePaneActions,
  type StagePaneData,
  type StagePaneState,
} from "./stage-pane-context";
import { stagePaneProps } from "./stage-pane-props.test-support";
import type { StageFlowPaneContext } from "./StageFlowPane";
import type { SplitPaneRenderMeta } from "./SplitTreeRenderer";
import type {
  PaneSource,
  SplitAxis,
  StagePane,
  StageView,
} from "./stage-types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({
  callNodeTool: vi.fn(),
  fetchArtifactJsonPayload: vi.fn(),
  getArtifactTableSchema: vi.fn(),
  getArtifactTablePage: vi.fn(),
  getRelatedArtifactLineage: vi.fn(),
}));

vi.mock("@/lib/report-client-error", () => ({ reportClientError: vi.fn() }));

vi.mock("@/lib/api/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/runs")>()),
  callNodeTool: api.callNodeTool,
}));
vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  fetchArtifactJsonPayload: api.fetchArtifactJsonPayload,
  getArtifactTableSchema: api.getArtifactTableSchema,
  getArtifactTablePage: api.getArtifactTablePage,
  getRelatedArtifactLineage: api.getRelatedArtifactLineage,
}));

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
  vi.mocked(reportClientError).mockClear();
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

/**
 * Rests the pointer on `target` the way a mouse does, then lets `ms` of real
 * time pass so a chrome tooltip's open delay elapses.
 */
async function restPointerOn(target: Element, ms: number): Promise<void> {
  await React.act(async () => {
    target.dispatchEvent(
      new PointerEvent("pointerenter", {
        bubbles: false,
        pointerType: "mouse",
      }),
    );
    target.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
    target.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  });
  await React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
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

const cardNode: ArtifactCardNode = {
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
    canvas: canvasOf([], [], []),
    refreshToken: 0,
    artifactTypes: [],
    registry: null,
    cards: [cardNode],
    cardEdges: [],
    nodes: [step],
    edges: [],
    origins: [],
    instanceStates: {},
    surfaces: {},
    canEdit: true,
    canStartRun: true,
    onConfigChange: vi.fn(),
    onRunNode: vi.fn(),
    cancelForNode: vi.fn(),
    onShowOnCanvas: vi.fn(),
    onSplitBeside: vi.fn(),
    ...overrides,
  };
}

function liveToolModel(toolNodeId: string): LiveToolPaneModel {
  return {
    toolNodeId,
    toolTitle: "GeoNames lookup",
    phase: {
      kind: "ready",
      recordKey: "r1",
      recordLabel: "Gorodishche",
      toolNodeId,
      toolTitle: "GeoNames lookup",
      candidates: { source: "GeoNames", query: null, near: null, rows: [] },
      artifactRef: null,
    },
    statusLine: "GeoNames lookup found 1 candidate for Gorodishche",
    rows: [
      {
        index: 1,
        pinIndex: 1,
        id: "geonames:1",
        label: "Gorodishche",
        source: "GeoNames",
        lon: 30.1,
        lat: 53.2,
        distanceKm: 2.5,
        matchedBy: "both",
        detail: "Populated place",
        attributes: {},
      },
    ],
    chosenCandidateId: null,
    hoveredCandidateId: null,
    canChoose: true,
    idleMessage: "Select a record.",
    onChoose: vi.fn(),
    onHover: vi.fn(),
    onRetry: vi.fn(),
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
    <StagePaneProvider {...stagePaneProps(paneData)}>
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

/** Opens the pane's `⋯` menu under `root` and returns its item `id`, or null. */
async function paneMenuItem(
  root: ParentNode,
  id: string,
): Promise<HTMLElement | null> {
  const trigger = root.querySelector<HTMLButtonElement>("[data-pane-menu]");
  if (!trigger) throw new Error("the pane has no menu");
  await React.act(async () => trigger.click());
  return document.querySelector<HTMLElement>(`[data-pane-menu-item='${id}']`);
}

async function choosePaneMenuItem(root: ParentNode, id: string): Promise<void> {
  const item = await paneMenuItem(root, id);
  if (!item) throw new Error(`the pane menu has no ${id}`);
  await React.act(async () => item.click());
}

async function click(root: ParentNode, name: string): Promise<void> {
  const button = buttonNamed(root, name);
  await React.act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("StagePaneHost in Use", () => {
  function display(
    source: PaneSource,
    value: StagePaneData,
    mode: "edit" | "use" = "use",
  ) {
    return mount(
      <StageModeContext.Provider value={mode}>
        <StagePaneProvider {...stagePaneProps(value)}>
          <StagePaneHost
            pane={{ ...hostPane(source), visibleColumns: ["place"] }}
            meta={meta({ onHeaderDragStart: vi.fn() })}
            options={[cardOption, outputOption]}
            openSources={[source]}
            onSplit={vi.fn()}
            onClosePane={vi.fn()}
            onToggleMaximize={vi.fn()}
            onSetSource={vi.fn()}
          />
        </StagePaneProvider>
      </StageModeContext.Provider>,
    );
  }

  it("preserves authored columns and the data, but never exposes tools or edit callbacks to a reader", () => {
    const entry: ArtifactPresentationEntry = {
      ...defaultPresentationRegistry.resolve({}),
      PaneRenderer: (props) => (
        <button
          type="button"
          data-reading={props.artifact.artifact_id}
          data-editable={props.canEdit}
          data-editor={Boolean(
            props.onSaveArtifact || props.onReplaceArtifact || props.editScope,
          )}
          data-tools={Boolean(props.liveTools)}
          data-controlled={Boolean(props.onVisibleColumnsChange)}
          onClick={() => props.onVisibleColumnsChange?.(["private"])}
        >
          {props.visibleColumns?.join()}
        </button>
      ),
    };
    vi.spyOn(defaultPresentationRegistry, "resolve").mockReturnValue(entry);
    const value = data({
      onSetPaneColumns: vi.fn(),
      onReplaceCardArtifact: vi.fn(),
      onAdoptPaneArtifact: vi.fn(),
      paneSyncFor: vi.fn(),
      instanceStates: { "step-1": { ...running, state: "stale" } },
      outputOverride: { [stageOutputKey("step-1", "transcript")]: fileRef },
    });
    const sources: PaneSource[] = [
      cardOption.source,
      outputOption.source,
      { kind: "artifact", title: "Transcript", ref: fileRef },
    ];
    for (const source of sources) {
      const host = display(source, value);
      const renderer = host.querySelector<HTMLButtonElement>("[data-reading]");
      expect(renderer?.getAttribute("data-reading")).toBe(fileRef.artifact_id);
      expect(renderer?.textContent).toBe("place");
      expect(renderer?.getAttribute("data-controlled")).toBe("true");
      expect(renderer?.getAttribute("data-editable")).toBe("false");
      expect(renderer?.getAttribute("data-editor")).toBe("false");
      expect(renderer?.getAttribute("data-tools")).toBe("false");
      React.act(() => renderer?.click());
      expect(host.querySelector("header button")).toBeNull();
      expect(host.querySelector("[data-pane-drag-handle]")).toBeNull();
      expect(host.querySelector("[data-pane-run-status]")).toBeNull();
      expect(host.textContent).not.toContain("Transcribe pages");
    }
    expect(value.onSetPaneColumns).not.toHaveBeenCalled();
    expect(value.paneSyncFor).not.toHaveBeenCalled();
    expect(value.onRunNode).not.toHaveBeenCalled();
    expect(value.onSplitBeside).not.toHaveBeenCalled();
  });

  it.each([
    ["idle", "Not run yet", "Run"],
    ["stale", "Not run yet", "Run"],
    ["queued", "Queued", null],
    ["running", "Running…", null],
    ["failed", "Missing map layer", "Retry"],
  ] as const)(
    "shows a %s producer on an empty following card only in Edit",
    (state, label, action) => {
      const value = data({
        cards: [{ ...cardNode, data: { ...cardNode.data, artifactRef: null } }],
        cardEdges: [
          {
            id: "link-1",
            source: step.id,
            target: cardNode.id,
            targetHandle: CARD_INPUT_HANDLE_ID,
            data: { sourcePortName: "transcript" },
          },
        ],
        instanceStates:
          state === "idle"
            ? {}
            : {
                [step.id]: {
                  ...running,
                  state,
                  last_result_fingerprint: null,
                  error_code: "step_reported",
                  error_detail: { message: "Missing map layer" },
                },
              },
      });

      const author = display(cardOption.source, value, "edit");
      const reader = display(cardOption.source, value, "use");

      expect(author.textContent).toContain("Transcribe pages");
      expect(author.textContent).toContain(label);
      expect(author.textContent).not.toContain("reconnect");
      expect(reader.textContent).toContain(
        state === "failed" ? "Data is not ready yet." : "Waiting for data…",
      );
      expect(reader.textContent).not.toContain("Transcribe pages");
      expect(reader.textContent).not.toContain("Missing map layer");
      expect(reader.querySelector("button")).toBeNull();
      if (action) {
        React.act(() => buttonNamed(author, action).click());

        expect(value.onRunNode).toHaveBeenCalledWith(step.id);
      } else {
        expect(author.querySelector("[data-pane-notice] button")).toBeNull();
      }
    },
  );

  it("keeps a producer read-only without Run permission", () => {
    const value = data({
      canStartRun: false,
      outputOverride: { [stageOutputKey(step.id, "transcript")]: null },
    });

    const author = display(outputOption.source, value, "edit");

    expect(author.textContent).toContain("Not run yet");
    expect(author.querySelector("[data-pane-notice] button")).toBeNull();
  });

  it("keeps a named card readable while its producer is being replaced and allows a new source in Edit", () => {
    const value = data({
      cards: [{ ...cardNode, data: { ...cardNode.data, artifactRef: null } }],
    });
    const reader = display(cardOption.source, value);
    expect(reader.textContent).toContain("Parish register");
    expect(reader.textContent).toContain("No data is available");
    expect(reader.querySelector("button")).toBeNull();
    const author = display(cardOption.source, value, "edit");
    expect(author.textContent).toContain(
      "Choose a different source or reconnect this card.",
    );
    expect(buttonNamed(author, "Parish register")).toBeDefined();
    expect(author.querySelector("[data-pane-menu]")).not.toBeNull();
    expect(author.querySelector("[data-pane-drag-handle]")).not.toBeNull();
  });

  it("keeps table review actions while omitting changes to the author's columns", () => {
    function TableInPane() {
      const slots = React.useMemo(
        () => ({
          headerTools: <button type="button">Choose columns</button>,
          subHeader: <button type="button">Approve reading</button>,
        }),
        [],
      );
      usePaneChrome(slots);
      return <p>Register</p>;
    }
    vi.spyOn(defaultPresentationRegistry, "resolve").mockReturnValue({
      ...defaultPresentationRegistry.resolve({}),
      PaneRenderer: TableInPane,
    });
    const source: PaneSource = {
      kind: "artifact",
      ref: { ...fileRef, artifact_type: "table.data" },
    };
    const reader = display(source, data());
    expect(reader.textContent).not.toContain("Choose columns");
    expect(buttonNamed(reader, "Approve reading")).toBeDefined();
    const author = display(source, data(), "edit");
    expect(buttonNamed(author, "Choose columns")).toBeDefined();
    expect(buttonNamed(author, "Approve reading")).toBeDefined();
  });

  it("does not print an internal render error in a shared pane", () => {
    const entry: ArtifactPresentationEntry = {
      ...defaultPresentationRegistry.resolve({}),
      PaneRenderer: () => {
        throw new Error("internal renderer trace");
      },
    };
    vi.spyOn(defaultPresentationRegistry, "resolve").mockReturnValue(entry);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const host = display(cardOption.source, data());
    expect(reportClientError).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Try again",
    );
    expect(host.textContent).not.toContain("internal renderer trace");
    expect(host.querySelector("header button")).toBeNull();
  });
});

function showOutput(port: string, value: ArtifactOutputValue) {
  const isList = "item_refs" in value;
  vi.spyOn(outputs, "useInstanceOutputs").mockReturnValue({
    outputs: [
      {
        port,
        value,
        artifactType: value.artifact_type,
        schemaVersion: 1,
        count: isList ? value.item_refs.length : 1,
        isList,
        single: isList ? null : value,
      },
    ],
    createdAt: null,
    error: null,
    loading: false,
  });
}

describe("Stage image panes", () => {
  const scans = ["scan-c", "scan-b", "scan-a"].map((artifact_id) => ({
    artifact_id,
    artifact_type: "file.image",
    schema_version: 1,
  }));
  const sequence = {
    artifact_type: "file.image",
    schema_version: 1,
    index_key: "order_index",
    ordered: true,
    item_refs: scans,
  };
  const artifactTypes = [
    { key: { id: "file.image", schema_version: 1 }, preview_kind: "image" },
    { key: { id: "file.pdf", schema_version: 1 }, preview_kind: "pdf" },
  ] as unknown as StagePaneData["artifactTypes"];
  const card = { kind: "card", cardId: cardNode.id } as const;
  const output = {
    kind: "output",
    nodeId: step.id,
    port: "transcript",
  } as const;

  function imageData(value: ArtifactOutputValue) {
    return data({
      artifactTypes,
      cards: [{ ...cardNode, data: { ...cardNode.data, artifactRef: value } }],
    });
  }

  function button(host: HTMLElement, label: string) {
    const control = host.querySelector<HTMLButtonElement>(
      `[data-pane-slot="viewport-bar"] button[aria-label="${label}"]`,
    );
    if (!control) throw new Error(`Missing ${label}: ${host.textContent}`);
    return control;
  }

  it.each([card, output])(
    "pages the $kind with zoom in the same bar",
    (source) => {
      if (source.kind === "output") showOutput(source.port, sequence);

      const host = renderHost(source, imageData(sequence), []);
      const viewport = host.querySelector<HTMLElement>("[data-image-viewport]");
      const bar = host.querySelector('[data-pane-slot="viewport-bar"]');

      expect(bar?.textContent).toContain("1 / 3");
      expect(button(host, "Previous page").disabled).toBe(true);
      expect(viewport?.querySelector("img")?.src).toContain("/scan-c/content");

      React.act(() => button(host, "Zoom in").click());

      expect(bar?.textContent).toContain("125%");

      React.act(() => button(host, "Next page").click());

      expect(host.querySelector("[data-image-viewport]")).toBe(viewport);
      expect(viewport?.querySelector("img")?.src).toContain("/scan-b/content");
      expect(bar?.textContent).toContain("2 / 3");
      expect(bar?.textContent).toContain("100%");

      React.act(() => button(host, "Previous page").click());

      expect(bar?.textContent).toContain("1 / 3");
      expect(viewport?.querySelector("img")?.src).toContain("/scan-c/content");
    },
  );

  it("uses Page Down and Page Up without taking the pan keys", () => {
    const host = renderHost(card, imageData(sequence), []);
    const viewport = host.querySelector<HTMLElement>("[data-image-viewport]")!;
    viewport.focus();
    const press = (key: string) =>
      React.act(() => {
        viewport.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
      });

    press("PageDown");
    press("ArrowRight");

    expect(viewport.querySelector("img")?.src).toContain("/scan-b/content");

    press("PageUp");

    expect(viewport.querySelector("img")?.src).toContain("/scan-c/content");
  });

  it.each([card, output])(
    "keeps an empty $kind sequence unavailable",
    (source) => {
      const empty = { ...sequence, item_refs: [] };
      if (source.kind === "output") showOutput(source.port, empty);

      const host = renderHost(source, imageData(empty), []);

      expect(host.querySelector("[data-pane-notice]")).not.toBeNull();
      expect(host.querySelector("[data-image-viewport]")).toBeNull();
    },
  );

  it.each([card, output])(
    "shows a singleton $kind without paging",
    (source) => {
      const single = { ...sequence, item_refs: scans.slice(0, 1) };
      if (source.kind === "output") showOutput(source.port, single);

      const host = renderHost(source, imageData(single), []);

      expect(
        host.querySelector("[data-image-viewport] img")?.getAttribute("src"),
      ).toContain("/scan-c/content");
      expect(host.querySelector('[aria-label="Next page"]')).toBeNull();
      expect(button(host, "Zoom in")).toBeDefined();
    },
  );

  it("keeps a scalar image zoomable without paging", () => {
    const image = { ...fileRef, artifact_type: "file.image" };

    const host = renderHost(card, imageData(image), []);

    expect(host.querySelector('[aria-label="Next page"]')).toBeNull();
    expect(button(host, "Zoom in")).toBeDefined();
  });

  it("pages a PDF within its own artifact", async () => {
    vi.spyOn(pdf, "getPdfInfo").mockResolvedValue({ page_count: 2 });
    const document = { ...fileRef, artifact_type: "file.pdf" };

    const host = renderHost(card, imageData(document), []);
    await React.act(async () => {});

    expect(
      host.querySelector("[data-image-viewport] img")?.getAttribute("src"),
    ).toContain("/art-1/pdf/pages/0");

    React.act(() => button(host, "Next page").click());

    expect(
      host.querySelector("[data-image-viewport] img")?.getAttribute("src"),
    ).toContain("/art-1/pdf/pages/1");
  });

  function linkedImages() {
    const ids = scans.map((ref) => ref.artifact_id);
    const openPanes = [
      { paneId: "table", artifactId: "rows" },
      { paneId: "pane-a", artifactId: "scan-c", sequenceArtifactIds: ids },
    ];
    const resolve = vi.spyOn(artifacts, "resolveArtifactLineage");
    let links: StageLineageLinks;
    function LinkedPane() {
      links = useStageLineageLinks({
        workspaceId: "workspace",
        openPanes,
        graphArtifactIds: ids,
      });
      const paneData = imageData(sequence);
      return (
        <StagePaneProvider
          {...stagePaneProps({
            ...paneData,
            selectionInteractionFor: (_, paneId, id) =>
              links.mergeInteraction(paneId!, id ?? null),
          })}
        >
          <StagePaneHost
            pane={hostPane(card)}
            meta={meta()}
            options={[]}
            openSources={[card]}
            onSplit={vi.fn()}
            onClosePane={vi.fn()}
            onToggleMaximize={vi.fn()}
            onSetSource={vi.fn()}
          />
        </StagePaneProvider>
      );
    }
    const host = mount(<LinkedPane />);
    return {
      host,
      get links() {
        return links;
      },
      image: () =>
        host.querySelector("[data-image-viewport] img")?.getAttribute("src"),
      async select(index: number, matched: string[] | null) {
        resolve.mockResolvedValueOnce({
          source_artifact_id: "rows",
          targets: Object.fromEntries(
            ids.map((id) => [
              id,
              {
                artifact_id: id,
                artifact_type: "file.image",
                relationship: "upstream",
                status: matched ? "resolved" : "artifact_only",
                matches: matched
                  ?.filter((item) => item === id)
                  .map((artifact_id) => ({
                    artifact_id,
                    kind: "page",
                    index: 0,
                  })),
              },
            ]),
          ),
        });
        await React.act(async () =>
          links.publishSelection("table", {
            artifactId: "rows",
            items: [{ kind: "row", index }],
          }),
        );
      },
    };
  }

  it("follows each row revision once by scan identity, allowing manual turns between rows", async () => {
    const view = linkedImages();

    await view.select(27, ["scan-a"]);

    expect(view.image()).toContain("/scan-a/content");
    expect(button(view.host, "Next page").disabled).toBe(true);

    React.act(() => button(view.host, "Previous page").click());
    React.act(() => view.links.setSyncMode("table", "filter"));

    expect(view.image()).toContain("/scan-b/content");

    await view.select(4, ["scan-a"]);

    expect(view.image()).toContain("/scan-a/content");

    await view.select(6, null);
    React.act(() => view.links.clearSelection());

    expect(view.image()).toContain("/scan-a/content");
    expect(view.host.textContent).toContain("3 / 3");
  });

  it("cycles distinct matches in reading order and keeps the snapshot pinned", async () => {
    const view = linkedImages();
    await view.select(9, ["scan-a"]);

    await view.select(10, ["scan-a", "scan-c", "scan-a"]);

    expect(view.image()).toContain("/scan-c/content");
    expect(button(view.host, "Next match").textContent).toContain(
      "Match 1 / 2",
    );

    React.act(() => button(view.host, "Next match").click());
    React.act(() => view.links.setSyncMode("pane-a", "pinned"));
    React.act(() => view.links.clearSelection());

    expect(view.image()).toContain("/scan-a/content");
    expect(button(view.host, "Next match").textContent).toContain(
      "Match 2 / 2",
    );

    React.act(() => button(view.host, "Next match").click());

    expect(view.image()).toContain("/scan-c/content");
  });

  it("browses independently with sync off", async () => {
    const view = linkedImages();
    await view.select(1, ["scan-a"]);
    React.act(() => view.links.setSyncMode("pane-a", "off"));

    React.act(() => button(view.host, "Previous page").click());
    await view.select(5, ["scan-c"]);

    expect(view.image()).toContain("/scan-b/content");
  });

  it("shows only the matched scan even when it is the last in the sequence", async () => {
    const view = linkedImages();
    React.act(() => view.links.setSyncMode("pane-a", "filter"));

    await view.select(2, ["scan-a"]);

    expect(view.image()).toContain("/scan-a/content");
    expect(view.host.querySelector('[aria-label="Next page"]')).toBeNull();

    React.act(() => view.links.clearSelection());

    expect(view.host.textContent).toContain("3 / 3");
  });

  it("filters to matches, shows an empty result, and restores the current scan on clear", async () => {
    const view = linkedImages();
    React.act(() => view.links.setSyncMode("pane-a", "filter"));

    await view.select(2, ["scan-a", "scan-c"]);

    expect(view.host.textContent).toContain("1 / 2");

    React.act(() => button(view.host, "Next page").click());

    expect(view.image()).toContain("/scan-a/content");

    await view.select(3, []);

    expect(view.host.textContent).toContain("No matching images");
    expect(view.image()).toBeUndefined();

    React.act(() => view.links.clearSelection());

    expect(view.host.textContent).toContain("3 / 3");
    expect(view.image()).toContain("/scan-a/content");
  });

  it("preserves zoom during automatic follow and resets on manual turns", async () => {
    const view = linkedImages();

    React.act(() => button(view.host, "Zoom in").click());
    expect(view.host.textContent).toContain("125%");

    await view.select(12, ["scan-b"]);

    expect(view.image()).toContain("/scan-b/content");
    expect(view.host.textContent).toContain("2 / 3");
    expect(view.host.textContent).toContain("125%");

    React.act(() => button(view.host, "Next page").click());

    expect(view.image()).toContain("/scan-a/content");
    expect(view.host.textContent).toContain("3 / 3");
    expect(view.host.textContent).toContain("100%");
  });

  it("deduplicates repeated scan artifacts in the sequence match count", async () => {
    const [scanC, scanB] = scans;
    if (!scanC || !scanB) throw new Error("Missing scan fixtures");
    const repeatedSeq = {
      artifact_type: "file.image",
      schema_version: 1,
      ordered: true,
      index_key: "order_index",
      item_refs: [scanC, scanB, scanC],
    };
    const ids = ["scan-c", "scan-b"];
    const resolve = vi.spyOn(artifacts, "resolveArtifactLineage");
    let links!: StageLineageLinks;
    function RepeatedPane() {
      links = useStageLineageLinks({
        workspaceId: "workspace",
        openPanes: [
          { paneId: "table", artifactId: "rows" },
          { paneId: "pane-a", artifactId: "scan-c", sequenceArtifactIds: ids },
        ],
        graphArtifactIds: ids,
      });
      const paneData = imageData(repeatedSeq);
      return (
        <StagePaneProvider
          {...stagePaneProps({
            ...paneData,
            selectionInteractionFor: (_, paneId, id) =>
              links.mergeInteraction(paneId!, id ?? null),
          })}
        >
          <StagePaneHost
            pane={hostPane(card)}
            meta={meta()}
            options={[]}
            openSources={[card]}
            onSplit={vi.fn()}
            onClosePane={vi.fn()}
            onToggleMaximize={vi.fn()}
            onSetSource={vi.fn()}
          />
        </StagePaneProvider>
      );
    }
    const host = mount(<RepeatedPane />);
    resolve.mockResolvedValueOnce({
      source_artifact_id: "rows",
      targets: {
        "scan-c": {
          artifact_id: "scan-c",
          artifact_type: "file.image",
          relationship: "upstream",
          status: "resolved",
          matches: [{ artifact_id: "scan-c", kind: "page", index: 0 }],
        },
        "scan-b": {
          artifact_id: "scan-b",
          artifact_type: "file.image",
          relationship: "upstream",
          status: "resolved",
          matches: [],
        },
      },
    });
    await React.act(async () =>
      links.publishSelection("table", {
        artifactId: "rows",
        items: [{ kind: "row", index: 0 }],
      }),
    );

    expect(host.querySelector('[aria-label="Next match"]')).toBeNull();
    React.act(() => links.setSyncMode("pane-a", "filter"));
    expect(host.querySelector('[aria-label="Next page"]')).toBeNull();
    expect(
      host.querySelector("[data-image-viewport] img")?.getAttribute("src"),
    ).toContain("/scan-c/content");
  });
});

describe("StagePaneHost", () => {
  it("lets a pane replace only an artifact that is the card's own", () => {
    let replace:
      ((ref: ArtifactRef, expectedArtifactId: string) => unknown) | undefined;
    const entry: ArtifactPresentationEntry = {
      ...defaultPresentationRegistry.resolve({}),
      PaneRenderer: ({ onReplaceArtifact }) => {
        replace = onReplaceArtifact;
        return null;
      },
    };
    vi.spyOn(defaultPresentationRegistry, "resolve").mockReturnValue(entry);
    const onReplaceCardArtifact = vi.fn(() => ({ ok: true as const }));
    const source: PaneSource = { kind: "card", cardId: "card-1" };
    const show = (overrides: Partial<StagePaneData> = {}) => {
      replace = undefined;
      renderHost(source, data({ onReplaceCardArtifact, ...overrides }), [
        cardOption,
      ]);
    };

    show();
    const saved: ArtifactRef = { ...fileRef, artifact_id: "art-2" };
    replace?.(saved, fileRef.artifact_id);
    expect(onReplaceCardArtifact).toHaveBeenCalledWith("card-1", saved, {
      expectedArtifactId: fileRef.artifact_id,
      expectedCanvasKey: "workspace\0",
    });

    show({ canEdit: false });
    expect(replace).toBeUndefined();

    // Both a multi-item sequence and a 1-item sequence stay non-replaceable as a scalar.
    for (const seq of [
      artifactCardValue([fileRef, saved]),
      artifactCardValue([fileRef], null, { asSequence: true }),
    ]) {
      show({
        cards: [
          {
            ...cardNode,
            data: {
              ...cardNode.data,
              artifactRef: seq,
            },
          },
        ],
      });
      expect(replace).toBeUndefined();
    }

    // A card that follows a step shows the step's result.
    const run: RunNodeResult = {
      node_id: "step-1",
      status: "succeeded",
      error: null,
      outputs: [
        { port: "transcript", kind: "single", artifacts: [], value: fileRef },
      ],
      result_fingerprint: "fp",
      created_at: null,
    };
    show({
      cards: [{ ...cardNode, data: { ...cardNode.data, artifactRef: null } }],
      cardEdges: [
        {
          id: "link-1",
          source: "step-1",
          target: "card-1",
          targetHandle: CARD_INPUT_HANDLE_ID,
          data: { sourcePortName: "transcript" },
        },
      ],
      nodes: [{ ...step, data: { ...step.data, run } }],
    });
    expect(replace).toBeUndefined();
  });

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
    const fedCard: ArtifactCardNode = {
      id: "card-1",
      position: { x: 0, y: 0 },
      data: { layout: null, mode: "artifact", title: null, artifactRef: null },
    };
    const feed: ArtifactCardEdge = {
      id: "link-1",
      source: "step-1",
      target: "card-1",
      targetHandle: CARD_INPUT_HANDLE_ID,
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
        cards: [fedCard],
        cardEdges: [feed],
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

  it.each([true, false])(
    "stops the output's Run with operator present = %s",
    (withOperator) => {
      const operatorStop = vi.fn();
      const fallbackStop = vi.fn();
      const cancelForNode = vi.fn((id: string) =>
        id === "step-1" ? fallbackStop : undefined,
      );
      const container = renderHost(
        { kind: "output", nodeId: "step-1", port: "transcript" },
        data({
          instanceStates: { "step-1": running },
          surfaces: withOperator
            ? { "step-1": { ...surface, onCancelRun: operatorStop } }
            : {},
          cancelForNode,
          outputOverride: { [stageOutputKey("step-1", "transcript")]: fileRef },
        }),
        [outputOption],
      );
      const stop = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Stop",
      );

      React.act(() => stop?.click());

      expect(operatorStop).toHaveBeenCalledTimes(withOperator ? 1 : 0);
      expect(fallbackStop).toHaveBeenCalledTimes(withOperator ? 0 : 1);
    },
  );

  it("marks an out-of-date output with why, and keeps its refresh in the pane menu", async () => {
    const onRunNode = vi.fn<(nodeId: string) => void>();
    const staleReasonFor = vi.fn(
      () => "Out of date: from before your saved decisions",
    );
    const container = renderHost(
      { kind: "output", nodeId: "step-1", port: "transcript" },
      data({
        instanceStates: { "step-1": { ...running, state: "stale" } },
        outputOverride: {
          [stageOutputKey("step-1", "transcript")]: fileRef,
        },
        onRunNode,
        staleReasonFor,
      }),
      [outputOption],
    );
    const mark = container.querySelector("[data-pane-run-status='stale']");
    expect(mark?.textContent).toBe("Out of date");
    expect(mark?.getAttribute("aria-label")).toBe(
      "Out of date: from before your saved decisions",
    );
    expect(staleReasonFor).toHaveBeenCalledWith("step-1");
    // The header carries no second Run beside the View's Update.
    expect(mark?.tagName).not.toBe("BUTTON");
    const item = await paneMenuItem(container, "refresh-result");
    expect(item?.textContent).toContain("Refresh Transcript");
    await React.act(async () => item?.click());
    expect(onRunNode).toHaveBeenCalledWith("step-1");
  });

  it("marks a card pane out of date with the step that feeds it", () => {
    const fedCard: ArtifactCardNode = {
      ...cardNode,
      data: { ...cardNode.data, title: "Map" },
    };
    const feed: ArtifactCardEdge = {
      id: "link-1",
      source: "step-1",
      target: "card-1",
      targetHandle: CARD_INPUT_HANDLE_ID,
      data: { sourcePortName: "transcript" },
    };
    const run: RunNodeResult = {
      node_id: "step-1",
      status: "succeeded",
      error: null,
      outputs: [
        { port: "transcript", kind: "single", artifacts: [], value: fileRef },
      ],
      result_fingerprint: "fp",
      created_at: null,
    };
    const container = renderHost(
      { kind: "card", cardId: "card-1" },
      data({
        cards: [fedCard],
        cardEdges: [feed],
        nodes: [{ ...step, data: { ...step.data, run } }],
        instanceStates: { "step-1": { ...running, state: "stale" } },
      }),
      [cardOption],
    );
    expect(
      container.querySelector("[data-pane-run-status='stale']"),
    ).not.toBeNull();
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

  it("asks for a review when a live-tool pane has no record to follow", () => {
    const container = renderHost(
      { kind: "live-tool", nodeId: "step-1" },
      data(),
      [outputOption],
    );
    expect(
      container.querySelector("[data-stage-pane='live-tool']"),
    ).not.toBeNull();
    expect(
      container.querySelector("button[aria-label='Transcribe pages']"),
    ).not.toBeNull();
    expect(container.textContent).toContain(
      "Transcribe pages searches for the record in hand.",
    );
    expect(container.querySelector("[data-live-tool-pane]")).toBeNull();
  });

  it("draws the review's pinned tool answer in a live-tool pane on its node", () => {
    const container = mount(
      <StagePaneProvider {...stagePaneProps(data())}>
        <StagePaneHost
          pane={hostPane({ kind: "live-tool", nodeId: "step-1" })}
          meta={meta()}
          options={[outputOption]}
          openSources={[]}
          liveToolPane={liveToolModel("step-1")}
          onSplit={() => undefined}
          onClosePane={() => undefined}
          onToggleMaximize={() => undefined}
          onSetSource={() => undefined}
        />
      </StagePaneProvider>,
    );
    expect(
      container.querySelector("[data-live-tool-pane='ready']"),
    ).not.toBeNull();
    expect(container.querySelectorAll("[data-candidate-row]")).toHaveLength(1);
    // The pane keeps the standard header: picker titled after the step.
    expect(
      container.querySelector("button[aria-label='Transcribe pages']"),
    ).not.toBeNull();
  });

  it("renders distinct local and direct Graph answers side by side", () => {
    const sources = [
      { kind: "live-tool", nodeId: "step-1" },
      { kind: "live-tool", graphId: "atlas", nodeId: null },
    ] as const;
    const container = mount(
      <StagePaneProvider
        {...stagePaneProps(
          data({ canvas: canvasOf([], [], [lookupGraph("atlas")]) }),
        )}
      >
        {sources.map((source, index) => (
          <StagePaneHost
            key={index}
            pane={{ id: `pane-${index}`, source }}
            meta={meta()}
            options={[]}
            openSources={sources}
            liveToolPane={{
              ...liveToolModel("step-1"),
              toolNodeId: source.nodeId,
              targetKey: liveToolSourceKey(source),
              statusLine: `Answer ${index}`,
            }}
            onSplit={vi.fn()}
            onClosePane={vi.fn()}
            onToggleMaximize={vi.fn()}
            onSetSource={vi.fn()}
          />
        ))}
      </StagePaneProvider>,
    );
    expect(
      [...container.querySelectorAll("[data-live-tool-status]")].map(
        (el) => el.textContent,
      ),
    ).toEqual(["Answer 0", "Answer 1"]);
    expect(
      container.querySelector("button[aria-label='Atlas atlas']"),
    ).not.toBeNull();
  });

  it("does not draw another node's answer in a live-tool pane", () => {
    const container = mount(
      <StagePaneProvider {...stagePaneProps(data())}>
        <StagePaneHost
          pane={hostPane({ kind: "live-tool", nodeId: "step-1" })}
          meta={meta()}
          options={[outputOption]}
          openSources={[]}
          liveToolPane={liveToolModel("other-node")}
          onSplit={() => undefined}
          onClosePane={() => undefined}
          onToggleMaximize={() => undefined}
          onSetSource={() => undefined}
        />
      </StagePaneProvider>,
    );
    expect(container.querySelector("[data-live-tool-pane]")).toBeNull();
    expect(container.querySelector("[data-pane-notice]")).not.toBeNull();
  });

  it("titles a live-tool pane 'Live tool' when its step is gone", () => {
    const container = renderHost(
      { kind: "live-tool", nodeId: "gone" },
      data(),
      [outputOption],
    );
    expect(
      container.querySelector("button[aria-label='Live tool']"),
    ).not.toBeNull();
  });

  it("hands a decision queue pane to the bridge, provider or not", async () => {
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
          <div data-queue-slot="">
            <PaneShell
              ariaLabel="Queue"
              headerLeading={<span>Queue</span>}
              {...windowControls}
            >
              rows
            </PaneShell>
          </div>
        )}
      />,
    );
    const slot = container.querySelector("[data-queue-slot]");
    expect(slot).not.toBeNull();
    expect(await paneMenuItem(slot!, "close")).not.toBeNull();
    expect(container.textContent).not.toContain("This step is no longer");
  });

  it("keeps maximize in the header and splits and closes from the pane menu", async () => {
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
    // The header draws maximize and the menu, not four window buttons.
    expect(
      container.querySelector("button[aria-label='Split right']"),
    ).toBeNull();
    expect(container.querySelector("button[aria-label='Close pane']")).toBe(
      null,
    );
    await choosePaneMenuItem(container, "split-right");
    await choosePaneMenuItem(container, "split-down");
    React.act(() => buttonNamed(container, "Maximize").click());
    await choosePaneMenuItem(container, "close");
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

  it("disables split with an explanatory tooltip once the pane ceiling is reached", async () => {
    const onSplit = vi.fn();
    const container = renderHost(
      { kind: "card", cardId: "card-1" },
      data(),
      [cardOption],
      { onSplit },
      meta({ canSplit: false, paneCount: 8 }),
    );
    const splitRight = await paneMenuItem(container, "split-right");
    const splitDown = document.querySelector(
      "[data-pane-menu-item='split-down']",
    );
    expect(splitRight?.getAttribute("aria-disabled")).toBe("true");
    expect(splitRight?.getAttribute("title")).toContain("Up to 8 panes");
    expect(splitDown?.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.querySelector("[data-pane-menu-item='close']"),
    ).not.toBeNull();
    React.act(() => (splitRight as HTMLElement).click());
    expect(onSplit).not.toHaveBeenCalled();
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
    expect(container.querySelector("[data-pane-menu]")).not.toBeNull();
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
    const [workspace, project, nodeId, body] =
      api.callNodeTool.mock.calls[0] ?? [];
    expect([workspace, project, nodeId]).toEqual([
      "workspace",
      "project",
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

  it("keeps a live-tool result on its own row even in a wide pane", async () => {
    // Only the review bar folds into the header: this line names no fold width.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 1800,
    } as DOMRect);
    api.callNodeTool.mockResolvedValue({
      fingerprint: "fp-1",
      outputs: { transcript: liveOutput },
    });
    const container = renderHost(
      { kind: "artifact", ref: fileRef, title: "Register" },
      liveData(),
      [cardOption],
    );
    await click(container, "Transcribe pages");
    await settle(() =>
      Boolean(container.querySelector("[data-live-tool-bar='preview']")),
    );
    expect(
      container.querySelector(
        "[data-pane-slot='sub-header'] [data-live-tool-bar]",
      ),
    ).not.toBeNull();
    expect(
      container.querySelector("[data-pane-slot='header-fold']"),
    ).toBeNull();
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
        <StagePaneProvider {...stagePaneProps(data())}>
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
      expect(container.querySelectorAll("[data-pane-menu]")).toHaveLength(2);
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

  it("offers Review decisions on a table pane when a decision step reads it, and Start reviewing rows in the pane menu otherwise", async () => {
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
          title: "Check seats",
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
          {...stagePaneProps(
            data({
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
            }),
          )}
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
    // The button names the step it opens, since that step is often also
    // titled "Review decisions".
    await restPointerOn(reviewBtn!, 650);
    expect(document.body.textContent).toContain(
      'Opens "Check seats", the review step reading this table',
    );
    // A wired table offers no Start reviewing.
    expect(
      wiredContainer.querySelector("[data-pane-menu-item='start-review']"),
    ).toBeNull();

    const unwiredContainer = mount(
      <WorkspaceContextScope value={workspaceScope}>
        <StagePaneProvider
          {...stagePaneProps(
            data({
              artifactTypes: tableArtifactTypes,
              nodes: [step],
              edges: [],
              outputOverride: {
                [stageOutputKey("step-1", "transcript")]: tableRef,
              },
              onOpenDecisionQueue,
              onStartTableReview,
            }),
          )}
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
    // Adding a review step is a building action: it is not in the header but
    // in the pane menu, with a tooltip that says what it does.
    expect(
      unwiredContainer.querySelector("[data-table-review-decisions]"),
    ).toBe(null);
    const menuTrigger =
      unwiredContainer.querySelector<HTMLButtonElement>("[data-pane-menu]");
    expect(menuTrigger).not.toBeNull();
    await React.act(async () => menuTrigger!.click());
    const startItem = document.querySelector<HTMLElement>(
      "[data-pane-menu-item='start-review']",
    );
    expect(startItem?.textContent).toContain("Start reviewing rows");
    expect(startItem?.getAttribute("title")).toBe(
      "Adds a review step that reads this table and opens it",
    );
    await React.act(async () => startItem!.click());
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
        {...stagePaneProps({
          ...paneData,
          stagePanes: { "pane-origin": origin, "pane-a": chooser },
        })}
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
    expect(await paneMenuItem(container, "split-right")).toBeNull();
    await React.act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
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

    await choosePaneMenuItem(container, "close");
    expect(onClosePane).toHaveBeenCalledWith("pane-a");
  });

  it("seeds related discovery with a fresh links-only table that has no open pane", async () => {
    api.getRelatedArtifactLineage.mockResolvedValue({
      artifact_id: "art-1",
      related: [],
    });
    const pairRef = {
      artifact_id: "pairs-hidden",
      artifact_type: "table.data",
      schema_version: 1,
      content_hash: null,
    };
    const pairSpec = nodeSpecFixture({
      operator_id: "table.join",
      outputs: [
        artifactPortFixture({
          name: "table",
          direction: "output",
          artifact_type: { id: "table.data", schema_version: 1 },
        }),
      ],
    });
    const pairData = createWorkflowNodeData(pairSpec);
    const pairNode = {
      id: "pair-step",
      position: { x: 0, y: 0 },
      data: {
        ...pairData,
        config: { ...pairData.config, how: "links_only" },
        execution: { status: "succeeded" as const },
        run: {
          node_id: "pair-step",
          status: "succeeded" as const,
          error: null,
          outputs: [
            {
              port: "table",
              kind: "single" as const,
              artifacts: [pairRef],
              value: pairRef,
            },
          ],
          result_fingerprint: "pairs-fp",
          created_at: null,
        },
      },
    };

    renderChooser(
      data({ nodes: [ranStep, pairNode] }),
      [cardOption, outputOption],
      { kind: "card", cardId: "card-1" },
    );

    await settle(() => api.getRelatedArtifactLineage.mock.calls.length > 0);
    expect(api.getRelatedArtifactLineage).toHaveBeenCalledWith("workspace", {
      artifact_id: "art-1",
      candidate_artifact_ids: ["pairs-hidden", "art-tx"],
      max_hops: 8,
    });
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
    expect(api.callNodeTool.mock.calls[0]?.[3]).toMatchObject({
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

  it("threads pane visibleColumns and onSetPaneColumns into a table artifact pane", async () => {
    const columns = [
      { id: "match_id", title: "Match ID", value_type: "text" as const },
      { id: "ocr_text", title: "OCR text", value_type: "text" as const },
      { id: "settlement", title: "Settlement", value_type: "text" as const },
    ];
    api.getArtifactTableSchema.mockResolvedValue({
      columns,
      total_rows: 1,
    });
    api.getArtifactTablePage.mockImplementation(
      async (
        _workspace: string,
        _id: string,
        _offset: number,
        _limit: number,
        columnIds?: readonly string[],
      ) => {
        const cols = columnIds?.length
          ? columnIds
              .map((cid) => columns.find((col) => col.id === cid))
              .filter((col): col is (typeof columns)[number] => Boolean(col))
          : columns;
        return {
          columns: cols,
          rows: [
            Object.fromEntries(
              cols.map((col) => [
                col.id,
                { display: col.id, truncated: false, original_length: null },
              ]),
            ),
          ],
          row_indices: [0],
          offset: 0,
          limit: 50,
          total_rows: 1,
          column_offset: 0,
          column_limit: cols.length,
          total_columns: columns.length,
        };
      },
    );
    const onSetPaneColumns = vi.fn();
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
    const tableArtifactTypes = [
      { key: { id: "table.data", schema_version: 1 }, preview_kind: "table" },
    ] as unknown as StagePaneData["artifactTypes"];
    const tableRef: ArtifactRef = {
      artifact_id: "art-table-cols",
      artifact_type: "table.data",
      schema_version: 1,
      content_hash: null,
    };
    const pane: StagePane = {
      id: "pane-table",
      source: { kind: "artifact", ref: tableRef, title: "Matches" },
      visibleColumns: ["settlement", "ocr_text"],
    };
    const container = mount(
      <WorkspaceContextScope value={workspaceScope}>
        <StagePaneProvider
          {...stagePaneProps(
            data({
              artifactTypes: tableArtifactTypes,
              onSetPaneColumns,
            }),
          )}
        >
          <StagePaneHost
            pane={pane}
            meta={meta()}
            options={[cardOption]}
            openSources={[pane.source]}
            onSplit={() => undefined}
            onClosePane={() => undefined}
            onToggleMaximize={() => undefined}
            onSetSource={() => undefined}
          />
        </StagePaneProvider>
      </WorkspaceContextScope>,
    );
    await settle(
      () => container.querySelectorAll("thead th[data-column-id]").length === 2,
    );
    expect(
      [...container.querySelectorAll("thead th[data-column-id]")].map((th) =>
        th.getAttribute("data-column-id"),
      ),
    ).toEqual(["settlement", "ocr_text"]);

    const ocrHeader = container.querySelector<HTMLElement>(
      'th[data-column-id="ocr_text"]',
    );
    const settlementHeader = container.querySelector<HTMLElement>(
      'th[data-column-id="settlement"]',
    );
    await React.act(async () => {
      ocrHeader?.dispatchEvent(new Event("dragstart", { bubbles: true }));
      settlementHeader?.dispatchEvent(
        new Event("dragover", { bubbles: true, cancelable: true }),
      );
      settlementHeader?.dispatchEvent(
        new Event("drop", { bubbles: true, cancelable: true }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onSetPaneColumns).toHaveBeenCalledWith("pane-table", [
      "ocr_text",
      "settlement",
    ]);
  });
});

function sessionPane(
  candidates: ViewSessionPane["candidates"],
): ViewSessionPane {
  return {
    pane_id: "pane-a",
    selection: null,
    filters: [],
    viewport: null,
    candidates,
    session_id: "sess-1",
    revision: 4,
  };
}

function renderSharedLiveTool(candidates: ViewSessionPane["candidates"]) {
  return mount(
    <StagePaneProvider {...stagePaneProps(data())}>
      <ViewSessionPaneProvider value={sessionPane(candidates)}>
        <StagePaneHost
          pane={hostPane({ kind: "live-tool", nodeId: "step-1" })}
          meta={meta()}
          options={[outputOption]}
          openSources={[]}
          liveToolPane={liveToolModel("step-1")}
          onSplit={vi.fn()}
          onClosePane={vi.fn()}
          onToggleMaximize={vi.fn()}
          onSetSource={vi.fn()}
        />
      </ViewSessionPaneProvider>
    </StagePaneProvider>,
  );
}

describe("StagePaneHost shared view-session candidates", () => {
  it("draws a ready shared answer read-only: rows, no Choose, shared status", () => {
    const container = renderSharedLiveTool({
      status: "ready",
      revision: 4,
      rows: [
        {
          id: "geonames:1",
          label: "Kraków",
          lon: 19.9,
          lat: 50.06,
          score: 0.9,
        },
        { id: "geonames:2", label: "Krakowiec", lon: null, lat: null },
      ],
    });
    expect(
      container.querySelector("[data-live-tool-pane='ready']"),
    ).not.toBeNull();
    const rows = [...container.querySelectorAll("[data-candidate-row]")];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Kraków");
    // Read-only: no Choose action anywhere, and the pin numbers skip the unlocated row.
    expect(container.querySelector("[data-candidate-choose]")).toBeNull();
    expect(rows[0]?.getAttribute("data-candidate-number")).toBe("1");
    expect(rows[1]?.getAttribute("data-candidate-number")).toBeNull();
    expect(
      container.querySelector("[data-live-tool-status]")?.textContent,
    ).toBe("Shared candidates");
  });

  it("shows the session's pending lookup as loading", () => {
    const container = renderSharedLiveTool({
      status: "pending",
      revision: 4,
      rows: [],
    });
    expect(
      container.querySelector("[data-live-tool-pane='loading']"),
    ).not.toBeNull();
    expect(
      container.querySelector("[data-live-tool-status]")?.textContent,
    ).toBe("Looking up places…");
  });

  it("shows the session's failure with its error, or the fallback", () => {
    const withError = renderSharedLiveTool({
      status: "failed",
      revision: 4,
      rows: [],
      error: "GeoNames said no",
    });
    expect(
      withError.querySelector("[data-live-tool-pane='error']"),
    ).not.toBeNull();
    expect(
      withError.querySelector("[data-live-tool-detail]")?.textContent,
    ).toContain("GeoNames said no");
    const without = renderSharedLiveTool({
      status: "failed",
      revision: 4,
      rows: [],
    });
    expect(
      without.querySelector("[data-live-tool-detail]")?.textContent,
    ).toContain("Lookup failed.");
  });

  it("says when the shared answer has no matches", () => {
    const container = renderSharedLiveTool({
      status: "ready",
      revision: 4,
      rows: [],
    });
    expect(
      container.querySelector("[data-live-tool-pane='empty']"),
    ).not.toBeNull();
    expect(
      container.querySelector("[data-live-tool-status]")?.textContent,
    ).toBe("No matches found.");
  });

  it("ignores the local live answer while the session shares candidates", () => {
    // The local model is ready with a row; the shared one is pending: the
    // shared session wins and the tool is never invoked from following.
    const container = renderSharedLiveTool({
      status: "pending",
      revision: 4,
      rows: [],
    });
    expect(
      container.querySelector(
        "[data-live-tool-pane='pending'], [data-live-tool-pane='loading']",
      ),
    ).not.toBeNull();
    expect(container.querySelectorAll("[data-candidate-row]")).toHaveLength(0);
    expect(api.callNodeTool).not.toHaveBeenCalled();
  });
});

describe("StagePaneProvider context split", () => {
  const flowView: StageView = {
    id: "stage",
    root: {
      kind: "split",
      id: "s0",
      axis: "row",
      ratio: 0.5,
      first: { kind: "leaf", paneId: "pane-a" },
      second: { kind: "leaf", paneId: "pane-flow" },
    },
    panes: {
      "pane-a": { id: "pane-a", source: { kind: "card", cardId: "card-1" } },
      "pane-flow": { id: "pane-flow", source: { kind: "flow" } },
    },
    activePaneId: "pane-a",
    maximizedPaneId: null,
    coordinator: null,
  };

  function flowContext(
    overrides: Partial<StageFlowPaneContext> = {},
  ): StageFlowPaneContext {
    return {
      view: flowView,
      activeSourcePaneId: null,
      activeSelection: null,
      resolvedByArtifactId: {},
      paneTitle: (paneId) => (paneId === "pane-a" ? "Parish register" : paneId),
      onActivatePane: vi.fn(),
      onClearSelection: vi.fn(),
      onOpenCanvas: vi.fn(),
      onHoverPane: vi.fn(),
      ...overrides,
    };
  }

  const idleFlow = flowContext();
  const brushingFlow = flowContext({
    activeSourcePaneId: "pane-a",
    activeSelection: {
      artifactId: "art-1",
      items: [{ kind: "row", index: 0 }],
    },
  });

  const splitState: StagePaneState = {
    workspaceId: "workspace",
    projectId: null,
    canvas: canvasOf([], [], []),
    refreshToken: 0,
    artifactTypes: [],
    registry: null,
    cards: [cardNode],
    cardEdges: [],
    nodes: [step],
    edges: [],
    origins: [],
    instanceStates: {},
    surfaces: {},
    canEdit: true,
    canStartRun: true,
  };
  const splitActions: StagePaneActions = {
    onConfigChange: vi.fn(),
    onRunNode: vi.fn(),
    cancelForNode: vi.fn(),
    onShowOnCanvas: vi.fn(),
    onSplitBeside: vi.fn(),
  };

  const cardPane = hostPane({ kind: "card", cardId: "card-1" });
  const flowPane: StagePane = { id: "pane-flow", source: { kind: "flow" } };
  const hostProps = {
    meta: meta(),
    options: [cardOption] as readonly PaneSourceOption[],
    openSources: [] as readonly PaneSource[],
    onSplit: vi.fn(),
    onClosePane: vi.fn(),
    onToggleMaximize: vi.fn(),
    onSetSource: vi.fn(),
  };

  function mountRoot(element: React.ReactElement) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    React.act(() => root.render(element));
    return { container, root };
  }

  function flowStatusOf(container: HTMLElement): string | null {
    return (
      container
        .querySelector("[data-stage-flow-status]")
        ?.getAttribute("data-stage-flow-status") ?? null
    );
  }

  it("rerenders only the flow tile when flowContext changes and state/actions are stable", () => {
    let stateRenders = 0;
    let actionsRenders = 0;
    // Child spies subscribing exactly like the host shell (state only) and the
    // pane bodies (state + actions) do.
    function StateSpy() {
      useStagePaneState();
      stateRenders += 1;
      return null;
    }
    function ActionsSpy() {
      useStagePaneActions();
      actionsRenders += 1;
      return null;
    }
    // One element tree, reused verbatim on the second render: only the
    // provider's flowContext prop changes between the two renders.
    const children = (
      <>
        <StateSpy />
        <ActionsSpy />
        <StagePaneHost pane={cardPane} {...hostProps} />
        <StagePaneHost pane={flowPane} {...hostProps} />
      </>
    );
    const { container, root } = mountRoot(
      <StagePaneProvider
        state={splitState}
        actions={splitActions}
        flowContext={idleFlow}
      >
        {children}
      </StagePaneProvider>,
    );
    expect(flowStatusOf(container)).toBe("idle");
    expect(container.querySelector("[data-stage-pane='card']")).not.toBeNull();
    expect(container.textContent).toContain("Parish register");
    const stateRendersAfterMount = stateRenders;
    const actionsRendersAfterMount = actionsRenders;

    React.act(() => {
      root.render(
        <StagePaneProvider
          state={splitState}
          actions={splitActions}
          flowContext={brushingFlow}
        >
          {children}
        </StagePaneProvider>,
      );
    });

    // The flow pane took the new context…
    expect(flowStatusOf(container)).toBe("brushing");
    // …and nothing that reads state or actions rendered again.
    expect(stateRenders).toBe(stateRendersAfterMount);
    expect(actionsRenders).toBe(actionsRendersAfterMount);
    expect(container.querySelector("[data-stage-pane='card']")).not.toBeNull();
    expect(container.textContent).toContain("Parish register");
  });
});

describe("Stage TIFF region cards", () => {
  const regions = {
    artifact_id: "detected-regions",
    artifact_type: "ocr.tiff_text_regions",
    schema_version: 1,
  };
  const payload = {
    source: { ...fileRef, artifact_type: "file.tiff" },
    window: { page: 0, col: 0, row: 0, width: 800, height: 600 },
    regions: [
      {
        polygon: [
          [10, 10],
          [50, 10],
          [50, 30],
        ],
        text: null,
        score: 0.81,
      },
      {
        polygon: [
          [70, 10],
          [90, 10],
          [90, 30],
        ],
        text: null,
        score: 0.94,
      },
    ],
  };
  const spec = {
    key: { id: regions.artifact_type, schema_version: 1 },
    title: "TIFF text regions",
    preview_kind: "tiff-text",
    authorable: true,
    bundle: { format: "inline-json", version: 1 },
    payload_schema: {},
    field_projections: [],
  } as const;
  const card = {
    ...cardNode,
    data: { ...cardNode.data, artifactRef: regions },
  };
  const saved = { ...regions, artifact_id: "corrected", content_hash: "hash" };
  const create = vi.fn();

  beforeEach(() => {
    create.mockReset().mockResolvedValue(saved);
    vi.spyOn(artifacts, "createArtifact").mockImplementation(create);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json(payload),
    );
    // Stand in for the tile viewer and its pointer gestures. The pane, edit
    // session, controls and save path are real.
    vi.spyOn(windowRenderer, "TiffArtifactView").mockImplementation(
      ({ regionEditor }) => {
        if (!regionEditor?.canEdit) return <span>Read-only scan</span>;
        if (!regionEditor.active)
          return (
            <button onClick={regionEditor.onStartEdit}>Edit regions</button>
          );
        return (
          <>
            <button
              onClick={() =>
                regionEditor.dispatch({ type: "delete_region", index: 0 })
              }
            >
              Remove outline
            </button>
            {regionEditor.renderControls?.({
              shortcutsActive: true,
              view: null,
            })}
          </>
        );
      },
    );
  });

  async function openCard(overrides: Partial<StagePaneData> = {}) {
    const pane = renderHost(
      cardOption.source,
      data({
        projectId: "project",
        cards: [card],
        artifactTypes: [spec],
        onReplaceCardArtifact: vi.fn(() => ({ ok: true as const })),
        ...overrides,
      }),
      [cardOption],
    );
    await settle(() =>
      /Edit regions|Read-only scan/.test(pane.textContent ?? ""),
    );
    return pane;
  }

  it("saves a derived version on the same card with the original baseline and canvas", async () => {
    const replace = vi.fn(() => ({ ok: true as const }));
    const adopt = vi.fn();
    const pane = await openCard({
      onReplaceCardArtifact: replace,
      onAdoptPaneArtifact: adopt,
    });
    await click(pane, "Edit regions");
    await click(pane, "Remove outline");

    await click(pane, "Done");

    expect(create).toHaveBeenCalledExactlyOnceWith("workspace", {
      artifact_type: regions.artifact_type,
      schema_version: 1,
      derived_from_artifact_id: regions.artifact_id,
      payload: { ...payload, regions: [payload.regions[1]] },
    });
    expect(replace).toHaveBeenCalledExactlyOnceWith(card.id, saved, {
      expectedArtifactId: regions.artifact_id,
      expectedCanvasKey: "workspace\0project",
    });
    expect(adopt).not.toHaveBeenCalled();
    expect(pane.textContent).toContain("Edit regions");
  });

  it("discards a changed outline without creating a version", async () => {
    const pane = await openCard();
    await click(pane, "Edit regions");
    await click(pane, "Remove outline");

    await click(pane, "Cancel");
    await click(pane, "Discard");

    expect(create).not.toHaveBeenCalled();
    expect(pane.textContent).toContain("Edit regions");
  });

  it("finishes an unchanged session without creating a version", async () => {
    const pane = await openCard();
    await click(pane, "Edit regions");
    const controls = pane.querySelector('[data-pane-slot="editor-actions"]');
    expect(controls?.textContent).toBe("CancelDone");

    await click(pane, "Done");

    expect(create).not.toHaveBeenCalled();
    expect(pane.textContent).toContain("Edit regions");
  });

  it.each([
    ["conflict", "Your edits were not applied"],
    ["forbidden", "You can no longer edit this card"],
  ] as const)(
    "keeps the draft when replacement fails with %s",
    async (reason, message) => {
      const pane = await openCard({
        onReplaceCardArtifact: () => ({ ok: false, reason }),
      });
      await click(pane, "Edit regions");
      await click(pane, "Remove outline");

      await click(pane, "Done");

      expect(pane.textContent).toContain(message);
      expect(buttonNamed(pane, "Done").disabled).toBe(false);
    },
  );

  it("keeps live regions on a following card read-only", async () => {
    const run: RunNodeResult = {
      node_id: step.id,
      status: "succeeded",
      error: null,
      outputs: [
        { port: "regions", kind: "single", artifacts: [], value: regions },
      ],
      result_fingerprint: "fp",
      created_at: null,
    };

    const pane = await openCard({
      cards: [{ ...card, data: { ...card.data, artifactRef: null } }],
      cardEdges: [
        {
          id: "feed",
          source: step.id,
          target: card.id,
          targetHandle: CARD_INPUT_HANDLE_ID,
          data: { sourcePortName: "regions" },
        },
      ],
      nodes: [{ ...step, data: { ...step.data, run } }],
    });

    expect(pane.textContent).toContain("Read-only scan");
  });

  it.each([
    ["read-only project", { canEdit: false }],
    [
      "non-authorable type",
      { artifactTypes: [{ ...spec, authorable: false }] },
    ],
    ["no card writer", { onReplaceCardArtifact: undefined }],
    [
      "one-item sequence",
      {
        cards: [
          {
            ...card,
            data: {
              ...card.data,
              artifactRef: artifactCardValue([regions], null, {
                asSequence: true,
              }),
            },
          },
        ],
      },
    ],
  ] as const)("shows only the scan for a %s", async (_, overrides) => {
    const pane = await openCard(overrides);

    expect(pane.textContent).toContain("Read-only scan");
  });
});

describe("Stage TIFF area actions", () => {
  const scan = { ...fileRef, artifact_type: "file.tiff" };
  const area = {
    ...fileRef,
    artifact_type: "image.virtual_raster",
    artifact_id: "area",
  };
  const selector = nodeSpecFixture({ operator_id: "image.select_tiff_window" });
  const windowOutput = {
    kind: "output",
    nodeId: "selector",
    port: "window",
  } as const;
  const leave = vi.fn();

  beforeEach(() => {
    leave.mockClear();
    vi.spyOn(windows, "useVirtualRaster").mockReturnValue({
      data: {
        source: scan,
        steps: [],
        masks: [],
        window: { page: 0, col: 3, row: 4, width: 20, height: 30 },
      },
      error: undefined,
      isLoading: false,
      isValidating: false,
      mutate: vi.fn(),
    });
    vi.spyOn(windowRenderer, "TiffArtifactView").mockImplementation(() => (
      <span>Window preview</span>
    ));
  });

  function AreaPane({
    source,
    paneData,
  }: {
    source: PaneSource;
    paneData: StagePaneData;
  }) {
    const actions = useTiffWindowActions({
      enabled: true,
      graph: "graph",
      registry: { nodes: [selector] },
      nodes: paneData.nodes,
      nodeInstanceStates: paneData.instanceStates,
      document: {
        name: "Graph",
        nodes: [],
        edges: [],
        origins: paneData.origins,
        graphs: [],
        cards: [],
        bindings: [],
        notes: [],
        views: [],
      },
      cards: {
        nodes: [...paneData.cards],
        edges: [...paneData.cardEdges],
        views: [],
        bindings: [],
        notes: [],
      },
      open: true,
      place: vi.fn(),
      track: vi.fn(),
      leave,
    });
    return (
      <TiffWindowContext.Provider value={actions}>
        <StagePaneProvider {...stagePaneProps(paneData)}>
          <StagePaneHost
            pane={hostPane(source)}
            meta={meta()}
            options={[]}
            openSources={[source]}
            onSplit={vi.fn()}
            onClosePane={vi.fn()}
            onToggleMaximize={vi.fn()}
            onSetSource={vi.fn()}
          />
        </StagePaneProvider>
      </TiffWindowContext.Provider>
    );
  }

  it.each([1, 3])(
    "previews a %i-item Split output without offering Select area",
    (count) => {
      const source = {
        kind: "output",
        nodeId: "split",
        port: "windows",
      } as const;
      const value = artifactCardValue(
        Array.from({ length: count }, (_, i) => ({
          ...area,
          artifact_id: String(i),
        })),
        undefined,
        { asSequence: true },
      )!;
      showOutput("windows", value);

      const pane = mount(<AreaPane source={source} paneData={data()} />);

      expect(pane.textContent).toContain("Window preview");
      expect(pane.textContent).not.toContain("Select area");
    },
  );

  it("keeps a sequence card a sequence even when only one window remains", () => {
    const artifactRef = artifactCardValue([area], undefined, {
      asSequence: true,
    });
    const paneData = data({
      cards: [{ ...cardNode, data: { ...cardNode.data, artifactRef } }],
    });

    const pane = mount(
      <AreaPane source={cardOption.source} paneData={paneData} />,
    );

    expect(pane.textContent).toContain("Window preview");
    expect(pane.textContent).not.toContain("Select area");
  });

  const run: RunNodeResult = {
    node_id: "selector",
    status: "succeeded",
    error: null,
    created_at: null,
    result_fingerprint: "fp",
    outputs: [{ port: "window", kind: "single", value: area, artifacts: [] }],
  };
  const fresh = { ...running, node_id: "selector", state: "fresh" as const };
  const origin = {
    id: "input",
    to_node: "selector",
    to_port: "tiff",
    collection_mode: "direct" as const,
    conversion_path: [],
    value: scan,
  };
  const editable = data({
    nodes: [
      {
        ...step,
        id: "selector",
        data: {
          ...createWorkflowNodeData(selector),
          run,
          execution: { status: "succeeded" },
        },
      },
    ],
    origins: [{ ...origin, role: "constant" }],
    instanceStates: { selector: fresh },
    cardEdges: [
      {
        id: "link",
        source: "selector",
        target: cardNode.id,
        data: { sourcePortName: "window" },
      },
    ],
  });

  it.each([windowOutput, cardOption.source])(
    "edits the existing selector from a $kind pane",
    (source) => {
      showOutput("window", area);
      const pane = mount(<AreaPane source={source} paneData={editable} />);
      expect(pane.textContent).toContain("Select area");

      React.act(() => buttonNamed(pane, "Edit area").click());

      expect(leave).toHaveBeenCalledExactlyOnceWith({
        kind: "openSources",
        sources: [{ kind: "artifact", ref: scan }],
      });
    },
  );

  it.each([
    [
      "stale",
      windowOutput,
      { instanceStates: { selector: { ...fresh, state: "stale" } } },
    ],
    [
      "following a stale result on a card",
      cardOption.source,
      { instanceStates: { selector: { ...fresh, state: "stale" } } },
    ],
    [
      "waiting for the current result",
      windowOutput,
      {
        instanceStates: {
          selector: { ...fresh, last_result_fingerprint: "new" },
        },
      },
    ],
    [
      "externally bound",
      windowOutput,
      {
        origins: [
          { ...origin, role: "constant" },
          { ...origin, id: "bound", to_port: "config.width", role: "constant" },
        ],
      },
    ],
    ["detached", { kind: "artifact", ref: area }, {}],
    ["read-only", windowOutput, { canEdit: false }],
  ] as const)("withholds Edit area when %s", (_, source, overrides) => {
    showOutput("window", area);

    const pane = mount(
      <AreaPane source={source} paneData={{ ...editable, ...overrides }} />,
    );

    expect(pane.textContent).toContain("Window preview");
    expect(pane.textContent).not.toContain("Edit area");
  });
});
