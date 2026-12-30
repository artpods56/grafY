// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import { t } from "@/lib/i18n";
import { pickSelectOption } from "@/components/ui/select.test-helpers";
import type { ArtifactRef, TablePage } from "@/lib/api";
import type { TableQueryInput } from "@/lib/api/artifacts";
import {
  WorkspaceContextScope,
  type WorkspaceContextValue,
} from "@/features/workspaces/workspace-context";

import { createWorkflowNodeData } from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import { editOverlayFocusKey } from "../../artifacts/geo-map/edit-overlay";
import {
  canvasOf,
  graphSteps,
  lookupGraph,
  lookupSpec,
} from "../../artifacts/presentation/live-tool-fixtures";
import { reduceStage } from "./stage-layout-reducer";
import {
  presentationToStageView,
  stageViewToPresentation,
} from "./stage-views-adapter";
import type {
  GeoMapCandidatePin,
  GeoMapEditOverlay,
} from "../../artifacts/geo-map/edit-overlay";

import {
  DecisionQueueBridge,
  followableLookupTools,
  lookupPinsFor,
  pinnedToolRecordFor,
  resolveFollowConsent,
  withLiveLookupPins,
  withPaneConsent,
} from "./DecisionQueueBridge";
import { StagePaneProvider, type StagePaneData } from "./stage-pane-context";
import { stagePaneProps } from "./stage-pane-props.test-support";
import type { PaneLiveToolGraph } from "../../artifacts/presentation/types";
import type { PaneSourceOption } from "./PaneSourcePicker";
import type { StageView } from "./stage-types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** The bridge's own calls into the session, and the overlay it hands the map. */
const bridge = vi.hoisted(() => ({
  pickFoundCandidate: vi.fn(),
  moveOrDropPin: vi.fn(),
  mapEditOverlay: undefined as unknown,
  overlays: new Map<string, GeoMapEditOverlay | undefined>(),
}));

vi.mock("./useDecisionQueueSession", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./useDecisionQueueSession")>();
  return {
    ...actual,
    useDecisionQueueSession: (
      input: Parameters<typeof actual.useDecisionQueueSession>[0],
    ) => {
      const session = actual.useDecisionQueueSession(input);
      const { pickFoundCandidate, moveOrDropPin } = session;
      return {
        ...session,
        pickFoundCandidate: React.useCallback(
          (candidate: Parameters<typeof pickFoundCandidate>[0]) => {
            bridge.pickFoundCandidate(candidate);
            pickFoundCandidate(candidate);
          },
          [pickFoundCandidate],
        ),
        moveOrDropPin: React.useCallback(
          (lon: number, lat: number) => {
            bridge.moveOrDropPin(lon, lat);
            moveOrDropPin(lon, lat);
          },
          [moveOrDropPin],
        ),
      };
    },
  };
});

vi.mock("./StagePaneHost", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./StagePaneHost")>();
  return {
    ...actual,
    StagePaneHost: (
      props: React.ComponentProps<typeof actual.StagePaneHost>,
    ) => {
      bridge.mapEditOverlay = props.mapEditOverlay;
      bridge.overlays.set(props.pane.id, props.mapEditOverlay);
      return <actual.StagePaneHost {...props} />;
    },
  };
});

const api = vi.hoisted(() => ({
  fetchArtifactJsonPayload: vi.fn(),
  getArtifactTableSchema: vi.fn(),
  getArtifactTableCell: vi.fn(),
  getArtifactTablePage: vi.fn(),
  queryArtifactTablePage: vi.fn(),
  createArtifact: vi.fn(),
  listReviewDecisions: vi.fn(),
  submitReviewDecisions:
    vi.fn<typeof import("@/lib/api/reviews").submitReviewDecisions>(),
  callNodeTool: vi.fn(),
  callGraphTool: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  fetchArtifactJsonPayload: api.fetchArtifactJsonPayload,
  getArtifactTableSchema: api.getArtifactTableSchema,
  getArtifactTableCell: api.getArtifactTableCell,
  getArtifactTablePage: api.getArtifactTablePage,
  queryArtifactTablePage: api.queryArtifactTablePage,
  createArtifact: api.createArtifact,
}));
vi.mock("@/lib/api/reviews", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/reviews")>()),
  listReviewDecisions: api.listReviewDecisions,
  submitReviewDecisions: api.submitReviewDecisions,
}));
vi.mock("@/lib/api/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/runs")>()),
  callNodeTool: api.callNodeTool,
  callGraphTool: api.callGraphTool,
}));

const workspaceScope = {
  workspace: {
    id: "ws",
    slug: "ws",
    name: "Workspace",
    kind: "personal",
    role: "owner",
    capabilities: [],
  },
  workspaces: [],
} as unknown as WorkspaceContextValue;

const hashA = "a".repeat(64);
const rowA = { seat_id: "a", name: "Alpha", longitude: 1, latitude: 2 };
const rowB = { seat_id: "b", name: "Beta", longitude: 3, latitude: 4 };

const itemsPayload = {
  columns: [
    { id: "seat_id", title: "Seat", value_type: "text" as const },
    { id: "name", title: "Name", value_type: "text" as const },
    { id: "longitude", title: "Longitude", value_type: "number" as const },
    { id: "latitude", title: "Latitude", value_type: "number" as const },
  ],
  rows: [rowA, rowB],
};

function makeTablePage(indices?: readonly number[]): TablePage {
  const chosen = indices ?? [0, 1];
  const rows = chosen
    .map((idx) => itemsPayload.rows[idx])
    .filter((row): row is (typeof itemsPayload.rows)[number] => Boolean(row))
    .map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([k, v]) => [
          k,
          { display: v, truncated: false, original_length: null },
        ]),
      ),
    );
  return {
    columns: itemsPayload.columns,
    rows,
    row_indices: [...chosen],
    highlighted_row_indices: [],
    offset: 0,
    limit: 50,
    column_offset: 0,
    column_limit: 25,
    total_rows: rows.length,
    total_columns: itemsPayload.columns.length,
  };
}

const CONFIG = {
  key_column: "seat_id",
  label_column: "name",
  lon_column: "longitude",
  lat_column: "latitude",
};

function artifact(id: string): ArtifactRef {
  return {
    artifact_id: id,
    artifact_type: "table.data",
    schema_version: 1,
    content_hash: null,
  };
}

function queueView(): StageView {
  return {
    id: "stage",
    root: { kind: "leaf", paneId: "p0" },
    panes: {
      p0: { id: "p0", source: { kind: "decision-queue", nodeId: "step-1" } },
    },
    activePaneId: "p0",
    maximizedPaneId: null,
    coordinator: { kind: "decision-queue", nodeId: "step-1" },
  };
}

const OPTIONS: readonly PaneSourceOption[] = [
  {
    id: "decision-queue:step-1",
    group: "steps",
    mark: { kind: "decisions" },
    label: "Review decisions",
    detail: "Review seats",
    source: { kind: "decision-queue", nodeId: "step-1" },
  },
];

function mockArtifacts(columns: TablePage["columns"] = itemsPayload.columns) {
  api.fetchArtifactJsonPayload.mockImplementation(
    async (_workspace: string, id: string) => {
      if (id === "items-1") return { ...itemsPayload, columns };
      return {
        columns: [
          { id: "record_key", title: "Record", value_type: "text" },
          { id: "status", title: "Status", value_type: "text" },
        ],
        rows: [],
      };
    },
  );
  api.getArtifactTableSchema.mockResolvedValue({
    columns,
    total_rows: itemsPayload.rows.length,
  });
  api.getArtifactTablePage.mockResolvedValue({ ...makeTablePage(), columns });
  api.queryArtifactTablePage.mockImplementation(
    async (_workspace: string, _id: string, query: TableQueryInput) => ({
      ...makeTablePage(query.filter_row_indices ?? undefined),
      columns,
    }),
  );
  api.submitReviewDecisions.mockImplementation(async (_w, _p, _n, body) => ({
    room_epoch: "epoch",
    collaboration_sequence: 123,
    decisions_artifact_id: "dec-new",
    content_hash: "server",
    decisions: body.changes.map((change) => ({
      ...change,
      needs_review: false,
      decided_by: "Ada",
      decided_at: "2026-12-10",
    })),
  }));
}

function mockReviewColumn(
  valueType: TablePage["columns"][number]["value_type"],
  value: unknown,
  display: string | null,
  truncated = false,
) {
  mockArtifacts();
  const columns = [
    ...itemsPayload.columns.slice(0, 2),
    { id: "detail", title: "Detail", value_type: valueType },
    ...itemsPayload.columns.slice(2),
  ];
  const rows = itemsPayload.rows.map((row) =>
    value === undefined ? row : { ...row, detail: value },
  );
  api.fetchArtifactJsonPayload.mockResolvedValue({ columns, rows });
  api.getArtifactTableSchema.mockResolvedValue({
    columns,
    total_rows: rows.length,
  });
  const page = (indices?: readonly number[]) => {
    const base = makeTablePage(indices);
    return {
      ...base,
      columns,
      total_columns: columns.length,
      rows: base.rows.map((row) => ({
        ...row,
        detail: { display, truncated },
      })),
    };
  };
  api.getArtifactTablePage.mockResolvedValue(page());
  api.queryArtifactTablePage.mockImplementation(
    async (_workspace: string, _id: string, query: TableQueryInput) =>
      page(query.filter_row_indices ?? undefined),
  );
}

async function startCell(container: ParentNode, column = "detail", row = 0) {
  const cell = tableRows(container)[row]!.querySelector(
    `td[data-column-id="${column}"]`,
  )!;
  await React.act(async () => {
    cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  return cell.querySelector("input")!;
}

async function typeCell(input: HTMLInputElement, text: string) {
  await React.act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const roots: Root[] = [];

interface MountOptions {
  readonly pendingInput?:
    import("./useDecisionQueueInputs").PendingReviewInput | null;
  readonly decisions?: readonly Record<string, unknown>[];
  readonly itemKeys?: readonly string[];
  readonly groupCandidateIds?: readonly string[];
  readonly itemsArtifactRef?: ArtifactRef | null;
  readonly candidatesArtifactRef?: ArtifactRef | null;
  readonly nodeConfig?: Readonly<Record<string, unknown>>;
  readonly decisionsOrigin?: {
    id: string;
    artifactRef: ArtifactRef | null;
  } | null;
  readonly onReopenInspection?: import("./DecisionQueueBridge").DecisionQueueBridgeProps["onReopenInspection"];
  readonly canEdit?: boolean;
  readonly useMode?: boolean;
  readonly liveGraph?: PaneLiveToolGraph;
  readonly companionMapSource?: import("./stage-types").PaneSource | null;
  readonly hasOpenMapPane?: boolean;
  readonly mapPaneIds?: readonly string[];
  readonly canAutoUpdateDownstream?: boolean;
  readonly incomingLineageRowIndex?: number | null;
  readonly incomingLineageKey?: string | null;
  readonly stageView?: StageView;
  readonly paneData?: StagePaneData;
  readonly onSplitRoot?: import("./DecisionQueueBridge").DecisionQueueBridgeProps["onSplitRoot"];
  readonly onSetPaneColumns?: import("./DecisionQueueBridge").DecisionQueueBridgeProps["onSetPaneColumns"];
  readonly placeLookup?: Partial<
    Pick<
      import("./DecisionQueueBridge").DecisionQueueBridgeProps,
      | "workspaceCredentials"
      | "deploymentDefaults"
      | "canEditProject"
      | "openMapPaneOptions"
      | "geonamesSpec"
      | "sgkpSpec"
      | "onProvisionPlaceLookupGraph"
      | "onOpenGraphInCanvas"
      | "onOpenCredentialSettings"
    >
  >;
}

function mount(options: MountOptions = {}) {
  const onOpenNodeSettings = vi.fn();
  const onPickKeyColumn = vi.fn();
  const onSaved = vi.fn();
  const onPublishLineageSelection = vi.fn();
  const onBack = vi.fn();
  const onSplitPane = vi.fn();
  const onSplitRoot =
    options.onSplitRoot ??
    vi.fn<
      NonNullable<
        import("./DecisionQueueBridge").DecisionQueueBridgeProps["onSplitRoot"]
      >
    >();
  const onSetPaneColumns =
    options.onSetPaneColumns ??
    vi.fn<
      NonNullable<
        import("./DecisionQueueBridge").DecisionQueueBridgeProps["onSetPaneColumns"]
      >
    >();
  const onUnsavedCountChange = vi.fn();
  const onUpdateLiveToolSource = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const renderBridge = (overrides: Partial<MountOptions> = {}) => {
    const merged = { ...options, ...overrides };
    api.listReviewDecisions.mockImplementation(async () => ({
      items_artifact_id: "items-1",
      candidates_artifact_id: merged.candidatesArtifactRef?.artifact_id ?? null,
      decisions_artifact_id:
        merged.decisionsOrigin?.artifactRef?.artifact_id ?? null,
      decisions: merged.decisions ?? [],
      group_candidate_ids: merged.groupCandidateIds ?? [],
      related_candidate_keys: [
        ["a", "c1"],
        ["a", "c2"],
        ["a", null],
        ["b", "c1"],
      ],
      item_keys:
        merged.itemKeys ??
        (merged.nodeConfig?.key_column === "match_id" ? ["m-1"] : ["a", "b"]),
      evidence_hashes: {
        a: { item: hashA, related: { c1: "c".repeat(64), c2: "d".repeat(64) } },
        b: { item: "b".repeat(64), related: { c1: "e".repeat(64) } },
        "m-1": { item: hashA, related: {} },
      },
    }));
    const bridge = (
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <DecisionQueueBridge
          stageView={merged.stageView ?? queueView()}
          compact={false}
          workspaceId="ws"
          projectId="project"
          graphId="graph"
          useMode={merged.useMode}
          nodeId="step-1"
          nodeTitle="Review seats"
          nodeConfig={merged.nodeConfig ?? CONFIG}
          itemsArtifactRef={
            merged.itemsArtifactRef === undefined
              ? artifact("items-1")
              : merged.itemsArtifactRef
          }
          pendingInput={merged.pendingInput}
          candidatesArtifactRef={merged.candidatesArtifactRef ?? null}
          decisionsOrigin={merged.decisionsOrigin ?? null}
          onReopenInspection={merged.onReopenInspection}
          canEdit={merged.canEdit ?? true}

          options={OPTIONS}
          onBack={onBack}
          onOpenNodeSettings={onOpenNodeSettings}
          onPickKeyColumn={onPickKeyColumn}
          canAutoUpdateDownstream={merged.canAutoUpdateDownstream}
          onSaved={onSaved}
          companionMapSource={merged.companionMapSource}
          hasOpenMapPane={merged.hasOpenMapPane}
          mapPaneIds={merged.mapPaneIds}
          liveGraph={merged.liveGraph}
          onPublishLineageSelection={onPublishLineageSelection}
          incomingLineageRowIndex={merged.incomingLineageRowIndex}
          incomingLineageKey={merged.incomingLineageKey}
          onUnsavedCountChange={onUnsavedCountChange}
          onToggleMaximize={() => undefined}
          onActivatePane={() => undefined}
          onResizeSplit={() => undefined}
          onSplitPane={onSplitPane}
          onSplitRoot={merged.onSplitRoot}
          onClosePane={() => undefined}
          onSetSource={() => undefined}
          onSetPaneColumns={onSetPaneColumns}
          onUpdateLiveToolSource={onUpdateLiveToolSource}
          {...merged.placeLookup}
        />
      </SWRConfig>
    );
    React.act(() => {
      root.render(
        <WorkspaceContextScope value={workspaceScope}>
          {merged.paneData ? (
            <StagePaneProvider {...stagePaneProps(merged.paneData)}>
              {bridge}
            </StagePaneProvider>
          ) : (
            bridge
          )}
        </WorkspaceContextScope>,
      );
    });
  };
  renderBridge();
  return {
    container,
    onOpenNodeSettings,
    onPickKeyColumn,
    onSaved,
    onPublishLineageSelection,
    onBack,
    onSplitPane,
    onSplitRoot,
    onSetPaneColumns,
    onUnsavedCountChange,
    onUpdateLiveToolSource,
    rerender: renderBridge,
    unmount: () => React.act(() => root.unmount()),
  };
}

async function settle(ready: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (ready()) return;
    await flush();
  }
  throw new Error("the queue never settled");
}

function flush(): Promise<void> {
  return React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }) as unknown as Promise<void>;
}

function text(container: ParentNode): string {
  return container.textContent ?? "";
}

function positionLabel(container: ParentNode): string {
  return (
    container.querySelector("[data-decision-position]")?.textContent?.trim() ??
    ""
  );
}

function press(target: EventTarget, init: KeyboardEventInit): Promise<void> {
  return React.act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  }) as unknown as Promise<void>;
}

function click(container: ParentNode, name: string): Promise<void> {
  const button = [...container.querySelectorAll("button")].find(
    (element) =>
      element.getAttribute("aria-label") === name ||
      element.textContent?.trim() === name,
  );
  if (!button) throw new Error(`no control named ${name}`);
  return React.act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }) as unknown as Promise<void>;
}

function tableRows(container: ParentNode): Element[] {
  return [...container.querySelectorAll("tr[data-review-key]")];
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    React.act(() => root.unmount());
  }
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("DecisionQueueBridge (unified TableArtifactRenderer)", () => {
  it("adds a list, edits it to an empty check and clears it in Use", async () => {
    mockArtifacts();
    const stageView = queueView();
    const { container } = mount({ stageView, useMode: true });
    await settle(() => tableRows(container).length === 2);

    await click(container, "Filter");
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    await pickSelectOption(
      dialog.querySelectorAll('[role="combobox"]')[1]!,
      "is one of",
    );
    await typeCell(
      dialog.querySelector("input:not([aria-hidden]):not([type=hidden])")!,
      "b, c",
    );
    await click(dialog, "Apply filter");
    await settle(() => tableRows(container).length === 1);

    expect(tableRows(container)[0]?.getAttribute("data-review-key")).toBe("b");
    expect(stageView.panes.p0?.filters).toBeUndefined();

    await click(container, "Edit filter Seat is one of b, c");
    const editor = document.querySelector<HTMLElement>('[role="dialog"]')!;
    await pickSelectOption(
      editor.querySelectorAll('[role="combobox"]')[1]!,
      "is empty",
    );
    expect(
      editor.querySelector("input:not([aria-hidden]):not([type=hidden])"),
    ).toBeNull();
    await click(editor, "Apply filter");
    await settle(() => tableRows(container).length === 0);

    expect(text(container)).toContain("No rows match the current filters.");
    expect(text(container)).not.toContain("All rows have been reviewed.");

    await click(container, "Clear filters");
    await settle(() => tableRows(container).length === 2);

    expect(positionLabel(container)).toBe("1 / 2");
  });

  it("keeps local Use toggles, the counter and original table indices in sync", async () => {
    mockArtifacts();
    const view = queueView();
    const filters = [{ column: "name", op: "eq", value: "Beta" }] as const;
    const stageView = {
      ...view,
      panes: { p0: { ...view.panes.p0!, filters } },
    };
    const { container } = mount({ stageView, useMode: true });
    await settle(
      () =>
        positionLabel(container) === "1 / 1" &&
        tableRows(container).length === 1,
    );
    expect(tableRows(container)[0]?.getAttribute("data-review-key")).toBe("b");
    expect(api.queryArtifactTablePage.mock.calls.at(-1)?.[2]).toMatchObject({
      filter_row_indices: [1],
    });
    expect(
      api.queryArtifactTablePage.mock.calls.at(-1)?.[2],
    ).not.toHaveProperty("value_filters");

    await click(container, "Disable filter Name equals Beta");
    await settle(() => tableRows(container).length === 2);

    expect(positionLabel(container)).toBe("2 / 2");
    expect(stageView.panes.p0.filters).toEqual(filters);

    await click(container, "Restore saved");
    await settle(() => tableRows(container).length === 1);

    expect(positionLabel(container)).toBe("1 / 1");
  });

  it("shows the catalog's keyboard guidance on editable Review cells", async () => {
    mockReviewColumn("text", "Full text", "Full…", true);
    const { container } = mount();

    await settle(() => tableRows(container).length === 2);

    const cell =
      tableRows(container)[0]!.querySelector<HTMLElement>('td[tabindex="0"]')!;
    expect(cell.title).toContain(t("review.queue.editCellHint"));
  });

  it.each(["Enter", " "])(
    "leaves %j on the cell detail button to the button",
    async (key) => {
      mockReviewColumn("text", "Long text", "Long…", true);
      const { container } = mount();
      await settle(() => tableRows(container).length === 2);
      const detail =
        tableRows(container)[1]!.querySelector<HTMLButtonElement>("td button")!;
      detail.focus();
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      });

      await React.act(async () => {
        detail.dispatchEvent(event);
      });

      expect(event.defaultPrevented).toBe(false);
      expect(positionLabel(container)).toBe("1 / 2");
      expect(container.querySelector("td input")).toBeNull();
    },
  );

  it.each([
    ["Enter", "Escape"],
    ["F2", "Enter"],
  ])(
    "opens a Review cell with %s and restores focus after %s",
    async (open, finish) => {
      mockReviewColumn("text", "Full text", "Full…", true);
      const { container } = mount();
      await settle(() => tableRows(container).length === 2);
      const row = tableRows(container)[0]!;
      const first = row.querySelector<HTMLElement>('td[tabindex="0"]')!;
      const detail = row.querySelector<HTMLElement>(
        'td[data-column-id="detail"]',
      )!;
      React.act(() => first.focus());

      await press(first, { key: "ArrowRight" });

      expect(document.activeElement).toBe(detail);
      expect(detail.tabIndex).toBe(0);
      expect(first.tabIndex).toBe(-1);

      await press(detail, { key: open });

      const input = detail.querySelector("input")!;
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe("Full text");

      await press(input, { key: finish });

      expect(document.activeElement).toBe(detail);
      expect(detail.querySelector("input")).toBeNull();
    },
  );

  it("keeps the active record when a click completes a text selection", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);
    const cell = tableRows(container)[1]!.querySelector<HTMLElement>(
      'td[data-column-id="name"]',
    )!;
    window.getSelection()!.selectAllChildren(cell);

    await React.act(async () => cell.click());

    expect(positionLabel(container)).toBe("1 / 2");
  });

  it.each(["double-click", "Tab"])(
    "keeps the complete suffix on %s and saves the first active edit",
    async (entry) => {
      const value = "Original " + "x".repeat(300) + " suffix";
      mockReviewColumn("text", value, value.slice(0, 256) + "…", true);
      const { container } = mount();
      await settle(() => tableRows(container).length === 2);
      const first = await startCell(
        container,
        entry === "Tab" ? "name" : "detail",
      );
      if (entry === "Tab") await press(first, { key: "Tab" });
      const input = container.querySelector<HTMLInputElement>(
        'td[data-column-id="detail"] input',
      )!;
      expect(input.value).toBe(value);

      await typeCell(input, input.value.replace("Original", "Edited"));
      await press(input, {
        key: "s",
        ctrlKey: entry === "Tab",
        metaKey: entry !== "Tab",
      });

      expect(api.submitReviewDecisions).toHaveBeenCalledOnce();
      expect(
        api.submitReviewDecisions.mock.calls[0]?.[3].changes,
      ).toMatchObject([
        {
          record_key: "a",
          field_overrides: { detail: "Edited " + "x".repeat(300) + " suffix" },
        },
      ]);
    },
  );

  it.each([
    { type: "integer", value: 42, display: "42", original: "42" },
    { type: "text", value: null, display: "stale", original: "" },
    {
      type: "json",
      value: { list: [1, 2] },
      display: '{"list":[1,2]}',
      original: '{"list":[1,2]}',
    },
  ] as const)(
    "leaves unchanged $type cells clean",
    async ({ type, value, display, original }) => {
      mockReviewColumn(type, value, display);
      const { container, onUnsavedCountChange } = mount();
      await settle(() => tableRows(container).length === 2);
      const input = await startCell(container);
      expect(input.value).toBe(original);

      await press(input, { key: "Enter" });

      expect(input.isConnected).toBe(false);
      expect(onUnsavedCountChange).toHaveBeenLastCalledWith(0, "live");
      expect(api.getArtifactTableCell).not.toHaveBeenCalled();
    },
  );

  it("keeps a pending row through Tab and saves both edits together", async () => {
    mockReviewColumn("json", { page: 1 }, '{"page":1}');
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);
    const input = await startCell(container, "name");
    await typeCell(input, "Edited");

    await press(input, { key: "Tab" });

    const detail = container.querySelector<HTMLInputElement>(
      'tr[data-review-key="a"] td[data-column-id="detail"] input',
    )!;
    expect(detail.value).toBe('{"page":1}');
    expect(document.activeElement).toBe(detail);

    await typeCell(detail, '{"page":2}');
    await press(detail, { key: "s", ctrlKey: true });

    expect(api.submitReviewDecisions.mock.calls[0]?.[3].changes).toMatchObject([
      {
        record_key: "a",
        field_overrides: { name: "Edited", detail: { page: 2 } },
      },
    ]);
  });

  async function openCandidateGroup(
    groupCandidateIds = ["alpha-id", "beta-id"],
  ) {
    mockArtifacts();
    api.fetchArtifactJsonPayload.mockResolvedValue({
      ...itemsPayload,
      rows: [rowA, { ...rowB, seat_id: "a" }],
    });
    const { container } = mount({
      nodeConfig: { ...CONFIG, mode: "candidate_groups" },
      itemKeys: ["a", "a"],
      groupCandidateIds,
    });
    await React.act(async () => {});
    await React.act(async () =>
      container
        .querySelector<HTMLElement>("[data-decision-filter-menu]")!
        .click(),
    );
    const all = document.querySelector<HTMLElement>(
      "[data-decision-filter='all']",
    )!;
    await React.act(async () => all.click());
    await press(all, { key: "Escape" });
    await settle(() => !all.isConnected);
    return container;
  }

  it.each([0, 1])(
    "explains why the name on duplicate candidate row %i is read-only",
    async (row) => {
      const container = await openCandidateGroup(["duplicate", "duplicate"]);

      const input = await startCell(container, "name", row);

      expect(input).toBeNull();
      const name = tableRows(container)[row]!.querySelector<HTMLElement>(
        'td[data-column-id="name"]',
      )!;
      expect(name.title).toBe(t("review.queue.duplicateCandidate"));
      expect(name.hasAttribute("aria-keyshortcuts")).toBe(false);
      expect(container.textContent).toContain("Candidates with the same ID");
      expect(api.submitReviewDecisions).not.toHaveBeenCalled();
    },
  );

  it("navigates past a read-only candidate name and saves a coordinate with Ctrl+S", async () => {
    const container = await openCandidateGroup(["duplicate", "duplicate"]);
    const row = tableRows(container)[0]!;
    const longitude = row.querySelector<HTMLElement>(
      'td[data-column-id="longitude"]',
    )!;
    const latitude = row.querySelector<HTMLElement>(
      'td[data-column-id="latitude"]',
    )!;
    expect(longitude.tabIndex).toBe(0);
    React.act(() => longitude.focus());

    await press(longitude, { key: "ArrowRight" });

    expect(document.activeElement).toBe(latitude);
    expect(latitude.title).toContain(t("review.queue.editCellHint"));

    await press(latitude, { key: "F2" });
    const input = latitude.querySelector("input")!;
    await typeCell(input, "35");
    await press(input, { key: "s", ctrlKey: true });

    expect(api.submitReviewDecisions).toHaveBeenCalledOnce();
    expect(api.submitReviewDecisions.mock.calls[0]?.[3].changes).toMatchObject([
      { record_key: "a", field_overrides: { latitude: 35 } },
    ]);
  });

  it.each([
    { row: 0, first: "longitude", next: "latitude", shiftKey: false },
    { row: 1, first: "latitude", next: "longitude", shiftKey: true },
  ])(
    "matches main when tabbing from $first on duplicate candidate row $row (#600)",
    async ({ row, first, next, shiftKey }) => {
      const container = await openCandidateGroup(["duplicate", "duplicate"]);

      const input = await startCell(container, first, row);

      expect(input).not.toBeNull();
      expect(input.closest("td")?.title).not.toContain("same ID");

      await typeCell(input, "25");
      await press(input, { key: "Tab", shiftKey });

      const second = tableRows(container)[row]!.querySelector<HTMLInputElement>(
        `td[data-column-id="${next}"] input`,
      )!;
      expect(document.activeElement).toBe(second);

      await typeCell(second, "35");
      await press(second, { key: "Enter" });
      await React.act(async () =>
        container
          .querySelector<HTMLButtonElement>("[data-decision-save]")!
          .click(),
      );

      const changes = api.submitReviewDecisions.mock.calls[0]?.[3].changes;
      expect(changes).toEqual([
        expect.objectContaining({
          record_key: "a",
          picked_candidate: null,
          picked_candidate_source: null,
          decision_lon: null,
          decision_lat: null,
          field_overrides: { [first]: 25, [next]: 35 },
        }),
      ]);
    },
  );

  it("matches main when correcting the item's own longitude to 1.0 (#600)", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);
    const input = await startCell(container, "longitude");
    await typeCell(input, "250");
    await press(input, { key: "Enter" });

    const reopened = await startCell(container, "longitude");
    await typeCell(reopened, "1.0");
    await press(reopened, { key: "s", ctrlKey: true });

    const changes = api.submitReviewDecisions.mock.calls[0]?.[3].changes;
    expect(changes).toEqual([
      expect.objectContaining({
        picked_candidate: null,
        decision_lon: null,
        decision_lat: null,
        field_overrides: { longitude: 1 },
      }),
    ]);
  });

  function mockCoordinateColumns(type: "integer" | "decimal") {
    const columns = itemsPayload.columns.map((column) =>
      column.id === "longitude" || column.id === "latitude"
        ? { ...column, value_type: type }
        : column,
    );
    mockArtifacts(columns);
    if (type === "integer") return;
    api.fetchArtifactJsonPayload.mockResolvedValue({
      columns,
      rows: [
        { ...rowA, longitude: "1.00", latitude: "2.00" },
        { ...rowB, longitude: "3.00", latitude: "4.00" },
      ],
    });
  }

  function cellsShown(container: ParentNode): (string | undefined)[] {
    return ["longitude", "latitude"].map(
      (column) =>
        tableRows(container)[0]!.querySelector(`td[data-column-id="${column}"]`)
          ?.textContent ?? undefined,
    );
  }

  async function dragPin(lon: number, lat: number) {
    await React.act(async () => {
      bridge.overlays.get("p0")!.onMoveOrDropPin(lon, lat);
    });
  }

  it.each([
    { type: "integer", point: { lon: 13, lat: 34 }, shown: ["13", "34"] },
    {
      type: "decimal",
      point: { lon: 12.6, lat: 34.4 },
      shown: ["12.6", "34.4"],
    },
  ] as const)(
    "saves a pin dragged over a cell edit as the only coordinates of $type columns (#600)",
    async ({ type, point, shown }) => {
      mockCoordinateColumns(type);
      const { container } = mount({ mapPaneIds: ["p0"] });
      await settle(() => tableRows(container).length === 2);
      const input = await startCell(container, "longitude");
      await typeCell(input, "25");
      await press(input, { key: "Enter" });

      await dragPin(12.6, 34.4);

      expect(cellsShown(container)).toEqual(shown);
      expect(bridge.overlays.get("p0")?.activePin).toEqual(point);

      await React.act(async () =>
        container
          .querySelector<HTMLButtonElement>("[data-decision-save]")!
          .click(),
      );

      const changes = api.submitReviewDecisions.mock.calls[0]?.[3].changes;
      expect(changes).toEqual([
        expect.objectContaining({
          decision_status: "manual_pin",
          decision_lon: point.lon,
          decision_lat: point.lat,
          field_overrides: {},
        }),
      ]);
    },
  );

  it.each([
    { type: "integer", cells: { longitude: 25, latitude: 34 } },
    { type: "decimal", cells: { longitude: "25", latitude: "34.4" } },
  ] as const)(
    "saves a cell edit over a dragged pin as two $type cells (#600)",
    async ({ type, cells }) => {
      mockCoordinateColumns(type);
      const { container } = mount({ mapPaneIds: ["p0"] });
      await settle(() => tableRows(container).length === 2);
      await dragPin(12.6, 34.4);
      const input = await startCell(container, "longitude");

      await typeCell(input, "25");
      await press(input, { key: "Enter" });

      expect(bridge.overlays.get("p0")?.activePin).toEqual({
        lon: 25,
        lat: Number(cells.latitude),
      });

      await React.act(async () =>
        container
          .querySelector<HTMLButtonElement>("[data-decision-save]")!
          .click(),
      );

      const changes = api.submitReviewDecisions.mock.calls[0]?.[3].changes;
      expect(changes).toEqual([
        expect.objectContaining({
          decision_status: "edited",
          decision_lon: null,
          decision_lat: null,
          field_overrides: cells,
        }),
      ]);
    },
  );

  it("shows a dragged pin in coordinate columns the step names by title", async () => {
    mockArtifacts();
    const { container } = mount({
      nodeConfig: {
        ...CONFIG,
        lon_column: "Longitude",
        lat_column: "Latitude",
      },
      mapPaneIds: ["p0"],
    });
    await settle(() => tableRows(container).length === 2);

    await dragPin(12.5, 34.25);

    expect(cellsShown(container)).toEqual(["12.5", "34.25"]);
  });

  it.each([
    { text: "25", expected: 25 },
    { text: "1.0", expected: 1 },
    { text: "3.0", expected: 3 },
  ])(
    "matches main when setting the second grouped longitude to $text (#600)",
    async ({ text, expected }) => {
      const container = await openCandidateGroup();
      const longitude = tableRows(container)[1]!.querySelector(
        'td[data-column-id="longitude"]',
      )!;

      expect(longitude.textContent).toBe("3");

      const input = await startCell(container, "longitude", 1);

      // Main opens the group's shared value even on the second row (#600).
      expect(input.value).toBe("1");

      await typeCell(input, text);
      await press(input, { key: "Enter" });
      await React.act(async () =>
        container
          .querySelector<HTMLButtonElement>("[data-decision-save]")!
          .click(),
      );

      const changes = api.submitReviewDecisions.mock.calls[0]?.[3].changes;
      expect(changes).toEqual([
        expect.objectContaining({
          record_key: "a",
          decision_status: "edited",
          picked_candidate: null,
          picked_candidate_source: null,
          decision_lon: null,
          decision_lat: null,
          field_overrides: { longitude: expected },
        }),
      ]);
    },
  );

  it("edits and submits the second candidate on its own row", async () => {
    const container = await openCandidateGroup();
    const names = container.querySelectorAll<HTMLTableCellElement>(
      'td[data-column-id="name"]',
    );
    const input = await startCell(container, "name", 1);

    expect(input.value).toBe("Beta");
    expect(api.getArtifactTableCell).not.toHaveBeenCalled();

    await typeCell(input, "Beta edited");

    await React.act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });

    expect([...names].map((cell) => cell.textContent)).toEqual([
      "Alpha",
      "Beta edited",
    ]);

    await React.act(async () =>
      container
        .querySelector<HTMLButtonElement>("[data-decision-save]")!
        .click(),
    );

    expect(api.submitReviewDecisions.mock.calls[0]?.[3].changes).toMatchObject([
      {
        record_key: "a",
        picked_candidate: "beta-id",
        picked_candidate_source: "group",
        field_overrides: { name: "Beta edited" },
      },
    ]);
  });

  it.each([
    { row: 0, selection: "selected" },
    { row: 1, selection: "unselected" },
  ])(
    "loads a truncated cell on the $selection row when the queue lacks the field",
    async ({ row }) => {
      mockReviewColumn("text", undefined, "short…", true);
      const request = Promise.withResolvers<unknown>();
      api.getArtifactTableCell.mockReturnValue(request.promise);
      const { container } = mount();
      await React.act(async () => {});

      await startCell(container, "detail", row);

      expect(api.getArtifactTableCell).toHaveBeenCalledWith(
        "ws",
        "items-1",
        row,
        "detail",
      );
      const cell = tableRows(container)[row]!.querySelector(
        'td[data-column-id="detail"]',
      )!;
      expect(cell.querySelector("input")).toBeNull();

      await React.act(async () =>
        request.resolve({
          row_index: row,
          column_id: "detail",
          value: "short and complete",
          encoding: "native",
        }),
      );

      expect(cell.querySelector("input")?.value).toBe("short and complete");
    },
  );

  it.each([
    { type: "number", value: 12, invalid: "-", error: "Number expected" },
    {
      type: "boolean",
      value: true,
      invalid: "yes",
      error: "Use true or false",
    },
    {
      type: "integer",
      value: 42,
      invalid: "9007199254740993",
      error: "safe range",
    },
  ] as const)(
    "keeps invalid $type input through navigation, blur and Save until Escape",
    async ({ type, value, invalid, error }) => {
      mockReviewColumn(type, value, String(value));
      const { container } = mount();
      await settle(() => tableRows(container).length === 2);
      await press(window, { key: "x" });
      await settle(() => tableRows(container).length === 1);
      const input = await startCell(container);
      await typeCell(input, invalid);

      await press(input, { key: "Tab" });
      await press(input, { key: "Enter" });
      await React.act(async () => input.blur());
      await press(document.body, { key: "s", metaKey: true });
      await React.act(async () =>
        container
          .querySelector<HTMLButtonElement>("[data-decision-save]")!
          .click(),
      );

      expect(input.isConnected).toBe(true);
      expect(input.value).toBe(invalid);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      const errorId = input.getAttribute("aria-describedby")!;
      expect(document.getElementById(errorId)?.textContent).toContain(error);
      expect(api.submitReviewDecisions).not.toHaveBeenCalled();

      await press(input, { key: "Escape" });

      expect(input.isConnected).toBe(false);
      expect(
        container.querySelector("[data-decision-unsaved]")?.textContent,
      ).toBe("1");
    },
  );

  it.each(["x", "a", "r"])(
    "applies a held %s only to the initial record",
    async (key) => {
      mockArtifacts();
      const { container } = mount({ useMode: key === "a" });
      await settle(() => tableRows(container).length === 2);
      const stage = container.querySelector("[data-stage-host]")!;

      await press(stage, { key });
      await settle(() => tableRows(container).length === 1);
      await press(stage, { key, repeat: true });
      await press(stage, { key, repeat: true });

      expect(
        tableRows(container).map((row) => row.getAttribute("data-review-key")),
      ).toEqual(["b"]);
      expect(
        container.querySelector("[data-decision-unsaved]")?.textContent,
      ).toBe("1");
    },
  );

  it("saves after approval removes the focused row", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);
    const row = container.querySelector<HTMLElement>("tr[data-review-key]")!;
    React.act(() => row.focus());
    expect(document.activeElement).toBe(row);

    await press(row, { key: "x" });

    expect(row.isConnected).toBe(false);
    expect(document.activeElement).toBe(document.body);

    await press(document.body, { key: "s", metaKey: true });

    expect(api.submitReviewDecisions).toHaveBeenCalledOnce();
    expect(api.submitReviewDecisions.mock.calls[0]?.[3].changes).toMatchObject([
      { record_key: "a" },
    ]);
  });

  it.each(["dialog", "menu"])("leaves Cmd+S to an open %s", async (role) => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);
    await press(window, { key: "x" });
    await settle(() => tableRows(container).length === 1);
    const overlay = document.createElement("div");
    overlay.setAttribute("role", role);
    const field = document.createElement("input");
    overlay.append(field);
    document.body.append(overlay);
    field.focus();
    const save = new KeyboardEvent("keydown", {
      key: "s",
      metaKey: true,
      cancelable: true,
      bubbles: true,
    });

    await React.act(async () => {
      field.dispatchEvent(save);
    });

    expect(save.defaultPrevented).toBe(false);
    expect(api.submitReviewDecisions).not.toHaveBeenCalled();
  });

  it("ignores keyboard commands while composing", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);
    const input = await startCell(container, "name");
    await typeCell(input, "編集中");

    for (const key of ["Enter", "Tab", "Escape", "s"]) {
      await press(input, { key, ctrlKey: key === "s", isComposing: true });
    }

    expect(input.isConnected).toBe(true);
    expect(input.value).toBe("編集中");
    expect(api.submitReviewDecisions).not.toHaveBeenCalled();
  });

  it("submits through the review endpoint in Use without mounting a saved lookup or running a graph", async () => {
    mockLookup();
    const onProvisionPlaceLookupGraph = vi.fn();
    const { container, onBack, onSaved, onSetPaneColumns } = mount({
      useMode: true,
      canAutoUpdateDownstream: true,
      stageView: pinnedView(),
      paneData: pinnedPaneData(),
      liveGraph,
      companionMapSource: { kind: "card", cardId: "map" },
      placeLookup: { canEditProject: true, onProvisionPlaceLookupGraph },
    });
    await settle(() => tableRows(container).length === 2);
    expect(
      container.querySelector(
        "[data-decision-open-map], [data-place-lookup-trigger], [data-live-tool-status], [role=separator][aria-valuenow]",
      ),
    ).toBeNull();
    await press(window, { key: "Escape" });
    expect(onBack).not.toHaveBeenCalled();
    const based = hashA;
    api.submitReviewDecisions.mockResolvedValueOnce({
      decisions_artifact_id: "accepted",
      room_epoch: "room",
      collaboration_sequence: 1,
      content_hash: "server",
      decisions: [
        {
          record_key: "a",
          decision_status: "approved",
          based_on_hash: based,
          decided_at: "2026-12-10T00:00:00Z",
          decided_by: "Viktoria",
          needs_review: false,
        },
      ],
    });
    await press(window, { key: "a" });
    expect(
      container.querySelector("[data-decision-save-label]")?.textContent,
    ).toBe("Save");
    await click(container, "Save 1 unsaved decision");
    await settle(
      () => container.querySelector("[data-decision-save]") === null,
    );
    expect(api.submitReviewDecisions).toHaveBeenCalledWith(
      "ws",
      "project",
      "step-1",
      expect.objectContaining({
        changes: [
          expect.objectContaining({ record_key: "a", based_on_hash: based }),
        ],
      }),
    );
    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(api.callGraphTool).not.toHaveBeenCalled();
    expect(api.callNodeTool).not.toHaveBeenCalled();

    expect(onProvisionPlaceLookupGraph).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(onSetPaneColumns).not.toHaveBeenCalled();
  });

  it("keeps a viewer's navigation but removes decision controls and keyboard mutations in Use", async () => {
    mockArtifacts();
    const { container } = mount({
      useMode: true,
      canEdit: false,
    });
    await settle(() => tableRows(container).length === 2);
    expect(text(container)).toContain("View only");
    expect(
      container.querySelector(
        "[data-decision-approve], [data-decision-reject], [data-decision-note-trigger]",
      ),
    ).toBeNull();
    await press(window, { key: "j" });
    expect(positionLabel(container)).toBe("2 / 2");
    for (const key of ["x", "a", "r", "p"]) await press(window, { key });
    await press(document.body, { key: "s", metaKey: true });
    expect(container.querySelector("[data-decision-save]")).toBeNull();
    expect(
      container
        .querySelector("[data-decision-tool]")
        ?.getAttribute("data-decision-tool"),
    ).toBe("select");
    expect(api.submitReviewDecisions).not.toHaveBeenCalled();
  });

  it.each([{ itemsArtifactRef: null }, { nodeConfig: {} }])(
    "keeps incomplete reviews free of configuration controls in Use",
    async (missing) => {
      mockArtifacts();
      const { container } = mount({ ...missing, useMode: true });
      await settle(
        () => container.querySelector("[data-decision-unconfigured]") !== null,
      );
      expect(text(container)).toContain("This review is not ready yet.");
      expect(text(container)).not.toContain("Open step settings");
      expect(text(container)).not.toContain("Choose a row identifier");
      expect(text(container)).not.toContain("Run it");
    },
  );

  it("renders the standard table with the inline review bar and no separate form pane", async () => {
    mockArtifacts();
    const { container, onPublishLineageSelection } = mount();
    await settle(() => tableRows(container).length === 2);

    expect(
      container.querySelector("[data-review-table='true']"),
    ).not.toBeNull();
    expect(container.querySelector("[data-table-review-bar]")).not.toBeNull();
    expect(
      container.querySelector("[data-decision-queue-pane]"),
    ).not.toBeNull();
    expect(text(container)).toContain("Review seats");
    expect(positionLabel(container)).toBe("1 / 2");
    expect(onPublishLineageSelection).toHaveBeenCalledWith("p0", {
      artifactId: "items-1",
      items: [{ kind: "row", index: 0 }],
    });
  });

  it("folds the review bar into a wide pane's header, keys and all", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 1600,
    } as DOMRect);
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);

    const bar = container.querySelector(
      "header [data-pane-slot='header-fold'] [data-table-review-bar]",
    );
    expect(bar?.getAttribute("data-placement")).toBe("header");
    // No second row between the pane header and the column headers.
    expect(container.querySelector("[data-pane-slot='sub-header']")).toBeNull();
    expect(bar?.querySelector("[data-decision-approve]")).not.toBeNull();
    expect(bar?.querySelector("[data-decision-reject]")).not.toBeNull();

    await press(window, { key: "j" });
    expect(positionLabel(container)).toBe("2 / 2");
  });

  it("keeps the review bar on its own row in a narrow pane", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 860,
    } as DOMRect);
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);

    expect(
      container.querySelector("[data-pane-slot='header-fold']"),
    ).toBeNull();
    expect(
      container
        .querySelector("[data-pane-slot='sub-header'] [data-table-review-bar]")
        ?.getAttribute("data-placement"),
    ).toBe("row");
  });

  it("pages rows with J and K and updates published lineage selection", async () => {
    mockArtifacts();
    const { container, onPublishLineageSelection } = mount();
    await settle(() => tableRows(container).length === 2);

    expect(positionLabel(container)).toBe("1 / 2");

    await press(window, { key: "j" });
    expect(positionLabel(container)).toBe("2 / 2");
    expect(onPublishLineageSelection).toHaveBeenLastCalledWith("p0", {
      artifactId: "items-1",
      items: [{ kind: "row", index: 1 }],
    });

    await press(window, { key: "k" });
    expect(positionLabel(container)).toBe("1 / 2");
    await press(window, { key: "k" });
    expect(positionLabel(container)).toBe("1 / 2");
  });

  it("selects the row a person clicks in the table", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);

    const second = tableRows(container)[1];
    await React.act(async () => {
      second?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(positionLabel(container)).toBe("2 / 2");
    expect(second?.getAttribute("aria-selected")).toBe("true");
  });

  it("follows an incoming Record Lineage row selection from a sibling pane", async () => {
    mockArtifacts();
    const { container, rerender } = mount();
    await settle(() => tableRows(container).length === 2);
    expect(positionLabel(container)).toBe("1 / 2");

    rerender({
      incomingLineageRowIndex: 1,
      incomingLineageKey: "map-pane\u00001",
    });
    await flush();
    expect(positionLabel(container)).toBe("2 / 2");
  });

  it("refreshes a following lookup when an inline edit is accepted, before Save", async () => {
    mockLookup();
    const view = pinnedView();
    const { container } = mount({
      liveGraph,
      paneData: pinnedPaneData(),
      stageView: {
        ...view,
        panes: {
          ...view.panes,
          p1: {
            id: "p1",
            source: {
              kind: "live-tool",
              nodeId: "step-lookup",
              queryNameColumn: "name",
            },
          },
        },
      },
    });
    await settle(
      () =>
        tableRows(container).length === 2 &&
        api.callNodeTool.mock.calls.length === 1,
    );

    const firstRow = tableRows(container)[0]!;
    const nameCell = [...firstRow.querySelectorAll("td")].find(
      (td) => td.textContent === "Alpha",
    );
    expect(nameCell).not.toBeUndefined();

    await React.act(async () => {
      nameCell?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const input = nameCell?.querySelector("input");
    expect(input).toBeInstanceOf(HTMLInputElement);

    await React.act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(input, "Adamówka");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(api.callNodeTool).toHaveBeenCalledOnce();
    await press(input!, { key: "Enter" });
    await settle(() => api.callNodeTool.mock.calls.length === 2);
    expect(
      api.callNodeTool.mock.calls[1]?.[3].arguments[0].inline.payload,
    ).toEqual({ value: "Adamówka" });

    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("1");
    expect(
      container.querySelector("[data-decision-save-label]")?.textContent,
    ).toBe("Save");
  });

  it("reports unsaved decisions to the frame without cleanup-0 noise, and clears on unmount", async () => {
    mockArtifacts();
    const { container, onUnsavedCountChange, unmount } = mount();
    await settle(() => tableRows(container).length === 2);
    expect(onUnsavedCountChange).toHaveBeenLastCalledWith(0, "live");

    onUnsavedCountChange.mockClear();
    await press(window, { key: "x" });
    await settle(() => tableRows(container).length === 1);
    expect(onUnsavedCountChange).toHaveBeenCalledWith(1, "live");
    expect(onUnsavedCountChange).not.toHaveBeenCalledWith(0, "live");
    expect(onUnsavedCountChange).not.toHaveBeenCalledWith(0, "cleanup");

    unmount();
    roots.splice(roots.length - 1, 1);
    expect(onUnsavedCountChange).toHaveBeenLastCalledWith(0, "cleanup");
  });

  it("shows fresh values as pending until Keep decision saves the new evidence", async () => {
    mockArtifacts();
    const { container } = mount({
      decisions: [
        {
          record_key: "a",
          decision_status: "approved",
          decision_lon: 30.25,
          decision_lat: 54.1,
          decision_note: "Sheet 336",
          field_overrides: { name: "Old name" },
          based_on_hash: "d".repeat(64),
          decided_by: "Viktoria",
          decided_at: "2026-12-01T00:00:00.000Z",
        },
      ],
      decisionsOrigin: { id: "o-dec", artifactRef: artifact("dec-1") },
    });
    await settle(
      () => container.textContent?.includes("Keep decision") === true,
    );
    const first = tableRows(container)[0]!;
    expect(
      first
        .querySelector('[data-review-status="pending"]')
        ?.getAttribute("title"),
    ).toContain("Sheet 336");
    expect(first.querySelector('[data-review-status="verified"]')).toBeNull();
    expect(first.textContent).toContain("Alpha");
    expect(first.textContent).not.toContain("Old name");
    expect(api.createArtifact).not.toHaveBeenCalled();
    await click(container, "Keep decision");
    await settle(() => tableRows(container).length === 1);
    await press(document.body, { key: "s", metaKey: true });
    await settle(() => api.submitReviewDecisions.mock.calls.length > 0);
    expect(
      api.submitReviewDecisions.mock.calls[0]?.[3].changes[0],
    ).toMatchObject({
      record_key: "a",
      decision_status: "approved",
      based_on_hash: hashA,
      decision_note: "Sheet 336",
      field_overrides: { name: "Old name" },
    });
  });

  it("approves the row in hand with X and moves to the next", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);

    await press(window, { key: "x" });
    await settle(() => tableRows(container).length === 1);

    expect(positionLabel(container)).toBe("1 / 1");
    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("1");
    expect(
      container.querySelector("[data-decision-save-label]")?.textContent,
    ).toBe("Save");
  });

  it("rejects the row in hand with R, and leaves R typed into a field alone", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);

    const field = document.createElement("input");
    document.body.append(field);
    await press(field, { key: "r" });
    expect(tableRows(container)).toHaveLength(2);
    expect(container.querySelector("[data-decision-save]")).toBeNull();

    await press(window, { key: "r" });
    await settle(() => tableRows(container).length === 1);
    expect(positionLabel(container)).toBe("1 / 1");
    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("1");
  });

  it("keeps auto-advance as a checked setting in the pane menu", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);

    const openMenu = async () => {
      const trigger =
        container.querySelector<HTMLButtonElement>("[data-pane-menu]");
      await React.act(async () => trigger?.click());
      return document.querySelector<HTMLElement>(
        "[data-pane-menu-item='review-auto-advance']",
      );
    };
    // One menu: the setting sits with Split and Close, not in a second ⋯.
    expect(container.querySelectorAll("[data-pane-menu]")).toHaveLength(1);
    const item = await openMenu();
    expect(item?.textContent).toBe("Advance to next row after decision");
    expect(
      document.querySelector("[data-pane-menu-item='close']"),
    ).not.toBeNull();
    expect(item?.getAttribute("role")).toBe("menuitemcheckbox");
    expect(item?.getAttribute("aria-checked")).toBe("true");

    await React.act(async () => item?.click());
    await settle(
      () =>
        document
          .querySelector("[data-pane-menu-item='review-auto-advance']")
          ?.getAttribute("aria-checked") === "false",
    );
  });

  it("saves every unsaved decision on ⌘S and notifies onSaved", async () => {
    mockArtifacts();
    const { container, onSaved } = mount({
      canAutoUpdateDownstream: true,
    });
    await settle(() => tableRows(container).length === 2);

    await press(window, { key: "x" });
    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("1");
    expect(
      container.querySelector("[data-decision-save-label]")?.textContent,
    ).toBe("Save & update");

    await press(document.body, { key: "s", metaKey: true });
    await settle(() => api.submitReviewDecisions.mock.calls.length > 0);

    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(api.submitReviewDecisions.mock.calls[0]?.[3]).toMatchObject({
      expected_decisions_artifact_id: null,
      changes: [{ record_key: "a", based_on_hash: hashA }],
    });
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({
        collaboration_sequence: 123,
        room_epoch: "epoch",
      }),
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("offers evidence, handback, and reopen-inspection for an agent proposal", async () => {
    mockArtifacts();
    const evidence = {
      summary: "GeoNames match for the OCR reading",
      confidence: 0.86,
      sources: [{ kind: "candidate", label: "GeoNames 12345" }],
    } as const;
    const context = {
      graph_id: "graph-1",
      view_id: "view-1",
      view_title: "Agent view",
      active_pane_id: "p0",
      panes: [
        {
          pane_id: "p0",
          candidates: null,
          filters: [],
          selection: null,
          viewport: null,
        },
      ],
    };
    const onReopenInspection = vi.fn();
    const { container } = mount({
      decisions: [
        {
          record_key: "a",
          decision_status: "proposed",
          decision_note: "agent note",
          based_on_hash: hashA,
          evidence,
          inspection_context: context,
        },
      ],
      decisionsOrigin: { id: "origin-1", artifactRef: artifact("dec-1") },
      onReopenInspection,
    });
    await settle(() => tableRows(container).length === 1);

    // Move to the Proposed filter so the proposal is the record in hand.
    await React.act(async () => {
      container
        .querySelector<HTMLElement>("[data-decision-filter-menu]")
        ?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await React.act(async () => {
      document.body
        .querySelector<HTMLElement>("[data-decision-filter='proposed']")
        ?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle(
      () => container.querySelector("[data-proposal-evidence]") !== null,
    );

    expect(
      container.querySelector("[data-decision-approve]")?.textContent,
    ).toContain("Accept");
    expect(container.querySelector("[data-decision-handback]")).not.toBeNull();
    expect(
      container.querySelector("[data-reopen-inspection]")?.textContent,
    ).toContain("Inspect agent view");

    await React.act(async () => {
      container.querySelector<HTMLElement>("[data-reopen-inspection]")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onReopenInspection).toHaveBeenCalledTimes(1);
    expect(onReopenInspection).toHaveBeenCalledWith(context);
  });

  it("submits against the existing decisions artifact", async () => {
    mockArtifacts();
    const { container } = mount({
      decisionsOrigin: { id: "origin-1", artifactRef: artifact("dec-1") },
    });
    await settle(() => tableRows(container).length === 2);

    await press(window, { key: "x" });
    await press(document.body, { key: "s", metaKey: true });
    await settle(() => api.submitReviewDecisions.mock.calls.length > 0);

    expect(api.submitReviewDecisions.mock.calls[0]?.[3]).toMatchObject({
      expected_decisions_artifact_id: "dec-1",
    });
  });

  it("leaves ⌘S alone when nothing is unsaved", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);

    await press(document.body, { key: "s", metaKey: true });
    await flush();
    await flush();
    expect(api.createArtifact).not.toHaveBeenCalled();
  });

  it("hands V, M and P to the map's tools", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);

    const tool = () =>
      container
        .querySelector("[data-decision-queue-pane]")
        ?.getAttribute("data-decision-tool");
    expect(tool()).toBe("select");

    await press(window, { key: "p" });
    expect(tool()).toBe("drop-pin");
    await press(window, { key: "m" });
    expect(tool()).toBe("move-pin");
    await press(window, { key: "v" });
    expect(tool()).toBe("select");
  });

  it("says what is missing when the step has no table", async () => {
    mockArtifacts();
    const { container, onOpenNodeSettings } = mount({
      itemsArtifactRef: null,
    });
    await settle(() => text(container).includes("no table to review"));

    expect(
      container.querySelector("[data-decision-unconfigured]"),
    ).not.toBeNull();
    expect(tableRows(container)).toHaveLength(0);

    await click(container, "Open step settings");
    expect(onOpenNodeSettings).toHaveBeenCalledTimes(1);
  });

  it("offers an inline row-identifier picker when key_column is unset", async () => {
    mockArtifacts();
    const { container, onPickKeyColumn } = mount({ nodeConfig: {} });
    await settle(() => text(container).includes("Choose a row identifier"));

    const confirmBtn = container.querySelector<HTMLButtonElement>(
      "[data-pick-key-column-confirm]",
    );
    expect(confirmBtn).not.toBeNull();
    await React.act(async () => {
      confirmBtn?.click();
    });
    expect(onPickKeyColumn).toHaveBeenCalledWith("seat_id");
  });

  it("offers Open map beside when a companion map exists and no map pane is open", async () => {
    mockArtifacts();
    const companionMapSource = {
      kind: "output" as const,
      nodeId: "compose-map",
      port: "map",
    };
    const { container, onSplitPane } = mount({
      companionMapSource,
      hasOpenMapPane: false,
    });
    await settle(() => tableRows(container).length === 2);

    const button = container.querySelector("[data-decision-open-map]");
    expect(button).not.toBeNull();
    await click(container, "Open map beside");
    expect(onSplitPane).toHaveBeenCalledWith("p0", "row", companionMapSource);
  });

  it("hides Open map beside while a map pane is already open", async () => {
    mockArtifacts();
    const { container } = mount({
      companionMapSource: { kind: "card", cardId: "map-card" },
      hasOpenMapPane: true,
    });
    await settle(() => tableRows(container).length === 2);
    expect(container.querySelector("[data-decision-open-map]")).toBeNull();
  });
});

// --- a place-name lookup run on the record in hand ---------------------------

const lookupStep = {
  id: "step-lookup",
  position: { x: 0, y: 0 },
  data: createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: "gis.geonames.lookup",
      has_http_egress: false,
      title: "Place-name lookup",
      config_schema: {
        type: "object",
        properties: { radius_km: { type: "number" } },
      },
      inputs: [
        artifactPortFixture({
          name: "query",
          direction: "input",
          required: true,
          artifact_type: { id: "scalar.text", schema_version: 1 },
        }),
        artifactPortFixture({
          name: "near",
          direction: "input",
          required: false,
          artifact_type: { id: "geo.point", schema_version: 1 },
        }),
      ],
      outputs: [
        artifactPortFixture({
          name: "matches",
          direction: "output",
          required: false,
          artifact_type: { id: "table.data", schema_version: 1 },
        }),
      ],
    }),
  ),
};

const liveGraph: PaneLiveToolGraph = {
  projectId: "project",
  canvas: canvasOf([lookupStep], [], []),
  nodes: [lookupStep],
  edges: [],
  registry: {
    areas: [],
    artifact_conversions: [],
    artifact_types: [],
    nodes: [],
    packs: [],
    plugins: [],
    tasks: [],
  },
  canStartRun: true,
};

/** A lookup's answer as the table page the pane reads. */
function lookupPage(
  source: string,
  places: readonly Record<string, string | number | null>[],
): TablePage {
  const columns = ["id", "label", "lon", "lat", "distance_km", "source"];
  return {
    ...makeTablePage(),
    columns: columns.map((id) => ({ id, title: id, value_type: "text" })),
    rows: places.map((place) =>
      Object.fromEntries(
        Object.entries({ ...place, source }).map(([id, value]) => [
          id,
          { display: value, truncated: false, original_length: null },
        ]),
      ),
    ),
    row_indices: places.map((_, index) => index),
    total_rows: places.length,
    total_columns: columns.length,
  };
}

const geonamesPage = lookupPage("GeoNames", [
  { id: "g1", label: "Mahilow", lon: 30.33, lat: 53.9, distance_km: 12 },
  { id: "g3", label: "Babruysk", lon: 29.68, lat: 53.14, distance_km: null },
]);

function mockLookup() {
  mockArtifacts();
  api.getArtifactTablePage.mockImplementation(
    async (_workspace: string, id: string) =>
      id === "lookup-1" ? geonamesPage : makeTablePage(),
  );
  api.callNodeTool.mockResolvedValue({
    fingerprint: "fp-lookup",
    outputs: { matches: artifact("lookup-1") },
  });
}

/** Searches the record once with the tool Look up places starts from. */
async function runLookup(container: ParentNode): Promise<void> {
  await openPlaceLookup(container);
  const once = document.body.querySelector<HTMLElement>(
    "[data-place-lookup-search-once]",
  );
  if (!once) throw new Error("Look up places offers no Search once");
  await React.act(async () => {
    once.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("DecisionQueueBridge lookup", () => {
  it("offers no lookup when the active filter has no record in hand", async () => {
    mockLookup();
    const { container } = mount({ liveGraph });
    await settle(() => tableRows(container).length === 2);

    // One way into a place lookup: no second runner beside Look up places.
    expect(container.querySelector("[data-live-tool-menu]")).toBeNull();
    await openPlaceLookup(container);
    const once = document.body.querySelector("[data-place-lookup-search-once]");
    // The lookup names the record it runs on.
    expect(once?.getAttribute("title")).toContain(
      "Place-name lookup for Alpha",
    );
    await React.act(async () => {
      document.body
        .querySelector<HTMLElement>("[data-place-lookup-trigger]")
        ?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await React.act(async () => {
      container
        .querySelector<HTMLElement>("[data-decision-filter-menu]")
        ?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await React.act(async () => {
      document.body
        .querySelector<HTMLElement>("[data-decision-filter='verified']")
        ?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await openPlaceLookup(container);
    expect(
      document.body.querySelector("[data-place-lookup-search-once]"),
    ).toBeNull();
  });

  it("saves a name-only choice on the pane it opens", async () => {
    mockLookup();
    const { container, onSplitPane } = mount({ liveGraph });
    await settle(() => tableRows(container).length === 2);
    await openPlaceLookup(container);
    await pickSetupOption("Near", "None (name only)");

    await submitPlaceLookup();

    expect(onSplitPane.mock.calls[0]?.[2]).toMatchObject({
      queryIgnoreCoordinates: true,
      queryLonColumn: null,
      queryLatColumn: null,
    });
  });

  it("sends no point for a saved name-only pane", async () => {
    mockLookup();
    const view = pinnedView();
    const { container } = mount({
      liveGraph,
      paneData: pinnedPaneData(),
      stageView: {
        ...view,
        panes: {
          ...view.panes,
          p1: {
            id: "p1",
            source: {
              kind: "live-tool",
              nodeId: "step-lookup",
              queryIgnoreCoordinates: true,
            },
          },
        },
      },
    });

    await settle(
      () => !!container.querySelector("[data-live-tool-pane='ready']"),
    );

    expect(api.callNodeTool.mock.calls[0]?.[3].arguments).toEqual([
      expect.objectContaining({ to_port: "query" }),
    ]);
  });

  it("runs Search once without a point when None is chosen", async () => {
    mockLookup();
    const { container } = mount({ liveGraph });
    await settle(() => tableRows(container).length === 2);
    await openPlaceLookup(container);
    await pickSetupOption("Near", "None (name only)");
    const button = document.body.querySelector<HTMLElement>(
      "[data-place-lookup-search-once]",
    )!;

    await React.act(async () => button.click());

    expect(api.callNodeTool.mock.calls[0]?.[3].arguments).toEqual([
      expect.objectContaining({ to_port: "query" }),
    ]);
  });

  it("runs Search once with the column shown in setup", async () => {
    mockLookup();
    const { container } = mount({ liveGraph });
    await settle(() => tableRows(container).length === 2);
    await openPlaceLookup(container);
    await pickSetupOption("Place name", "Seat");
    const button = document.body.querySelector<HTMLElement>(
      "[data-place-lookup-search-once]",
    )!;
    expect(button.title).toContain("for a once");
    await React.act(async () => button.click());
    expect(
      api.callNodeTool.mock.calls[0]?.[3].arguments[0].inline.payload,
    ).toEqual({ value: "a" });
  });

  it("sends the record's name and pin as typed inputs, with no config", async () => {
    mockLookup();
    const { container } = mount({ liveGraph });
    await settle(() => tableRows(container).length === 2);

    await runLookup(container);

    expect(api.callNodeTool).toHaveBeenCalledOnce();
    expect(api.createArtifact).not.toHaveBeenCalled();
    const written = api.callNodeTool.mock.calls[0]?.[3].arguments.map(
      (arg: { inline: unknown }) => arg.inline,
    );
    expect(written).toEqual([
      expect.objectContaining({
        artifact_type: "scalar.text",
        payload: { value: "Alpha" },
      }),
      expect.objectContaining({
        artifact_type: "geo.point",
        payload: { lon: 1, lat: 2 },
      }),
    ]);
    const [, , , body] = api.callNodeTool.mock.calls[0] ?? [];
    expect(body).toMatchObject({
      arguments: [{ to_port: "query" }, { to_port: "near" }],
    });
  });

  it("shows what it found and picks the first match as a candidate", async () => {
    mockLookup();
    const { container } = mount({ liveGraph });
    await settle(() => tableRows(container).length === 2);
    await runLookup(container);

    await settle(() =>
      Boolean(container.querySelector("[data-live-tool-bar='preview']")),
    );
    const bar = container.querySelector("[data-live-tool-bar='preview']");
    expect(bar?.textContent).toContain("Found 2 lookup candidates");

    await click(container, "Use first match");
    expect(bridge.pickFoundCandidate).toHaveBeenCalledExactlyOnceWith({
      id: "g1",
      label: "Mahilow",
      source: "GeoNames",
      lon: 30.33,
      lat: 53.9,
      distanceKm: 12,
    });
    expect(bridge.moveOrDropPin).not.toHaveBeenCalled();
    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("1");
    expect(
      container.querySelector("[data-decision-save-label]")?.textContent,
    ).toBe("Save");
    expect(container.querySelector("[data-live-tool-bar]")).toBeNull();
  });

  it("picks a lookup's map pin as a candidate", async () => {
    mockLookup();
    const { container } = mount({ liveGraph, mapPaneIds: ["p0"] });
    await settle(() => tableRows(container).length === 2);
    await runLookup(container);
    await settle(() =>
      Boolean(container.querySelector("[data-live-tool-bar='preview']")),
    );

    const overlay = bridge.mapEditOverlay as GeoMapEditOverlay;
    await React.act(async () => {
      overlay.onPickCandidate?.("live:g3");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(bridge.pickFoundCandidate).toHaveBeenCalledExactlyOnceWith({
      id: "g3",
      label: "Babruysk",
      source: "GeoNames",
      lon: 29.68,
      lat: 53.14,
      distanceKm: null,
    });
    expect(bridge.moveOrDropPin).not.toHaveBeenCalled();
    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("1");
    expect(container.querySelector("[data-live-tool-bar]")).toBeNull();
  });

  it("opens the lookup's own artifact in a pane beside", async () => {
    mockLookup();
    const { container, onSplitPane } = mount({ liveGraph });
    await settle(() => tableRows(container).length === 2);
    await runLookup(container);
    await settle(() =>
      Boolean(container.querySelector("[data-live-tool-bar='preview']")),
    );

    await click(container, "Open beside");
    expect(onSplitPane).toHaveBeenCalledWith(
      "p0",
      "row",
      expect.objectContaining({
        kind: "artifact",
        ref: expect.objectContaining({ artifact_id: "lookup-1" }),
      }),
    );
  });
});

// --- a lookup pinned to a pane, following the record in hand ----------------

function pinnedView(): StageView {
  return {
    id: "stage",
    root: {
      kind: "split",
      id: "s0",
      axis: "col",
      ratio: 0.6,
      first: { kind: "leaf", paneId: "p0" },
      second: { kind: "leaf", paneId: "p1" },
    },
    panes: {
      p0: { id: "p0", source: { kind: "decision-queue", nodeId: "step-1" } },
      p1: { id: "p1", source: { kind: "live-tool", nodeId: "step-lookup" } },
    },
    activePaneId: "p0",
    maximizedPaneId: null,
    coordinator: { kind: "decision-queue", nodeId: "step-1" },
  };
}

function pinnedPaneData(): StagePaneData {
  return {
    workspaceId: "ws",
    projectId: "project",
    canvas: liveGraph.canvas,
    refreshToken: 0,
    artifactTypes: [],
    registry: liveGraph.registry,
    cards: [],
    cardEdges: [],
    nodes: [lookupStep],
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
  };
}

function liveToolStatus(container: ParentNode): string {
  return (
    container.querySelector("[data-live-tool-status]")?.textContent?.trim() ??
    ""
  );
}

async function openPlaceLookup(container: ParentNode): Promise<void> {
  const trigger = container.querySelector<HTMLElement>(
    "[data-place-lookup-trigger]",
  );
  if (!trigger) throw new Error("the header offers no Look up places");
  await React.act(async () => {
    trigger.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await settle(
    () => !!document.body.querySelector("[data-place-lookup-setup]"),
  );
}

async function submitPlaceLookup(): Promise<void> {
  const enable = document.body.querySelector<HTMLButtonElement>(
    "[data-place-lookup-enable]",
  );
  if (!enable) throw new Error("the setup has no Enable");
  expect(enable.disabled).toBe(false);
  await React.act(async () => {
    enable.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await flush();
}

/** The control the setup labels `label`, by the span that names it. */
function setupControl(label: string): HTMLElement {
  const setup = document.body.querySelector("[data-place-lookup-setup]");
  const span = [...(setup?.querySelectorAll("span") ?? [])].find(
    (element) => element.textContent === label,
  );
  const control = span?.id
    ? setup?.querySelector<HTMLElement>(`[aria-labelledby="${span.id}"]`)
    : null;
  if (!control) throw new Error(`the setup has no ${label}`);
  return control;
}

/** Picks from the list this trigger opens; closed lists stay in the page. */
async function pickSetupOption(label: string, option: string): Promise<void> {
  const trigger = setupControl(label);
  await React.act(async () => {
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  const list = document.getElementById(
    trigger.getAttribute("aria-controls") ?? "",
  );
  const item = [
    ...(list?.querySelectorAll<HTMLElement>("[role='option']") ?? []),
  ].find((entry) => entry.textContent?.trim() === option);
  if (!item) throw new Error(`${label} offers no ${option}`);
  await React.act(async () => {
    item.dispatchEvent(
      new PointerEvent("pointerdown", { pointerId: 1, bubbles: true }),
    );
    item.dispatchEvent(
      new PointerEvent("pointerup", { pointerId: 1, bubbles: true }),
    );
    item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function clickFollowToggle(
  container: ParentNode,
  state: "follow" | "pause",
): Promise<void> {
  const label = state === "follow" ? "Follow records" : "On request";
  const toggle = [
    ...container.querySelectorAll<HTMLElement>(
      "[data-live-tool-mode] [role='radio']",
    ),
  ].find((radio) => radio.textContent === label);
  if (!toggle) throw new Error(`the pane offers no ${label}`);
  await React.act(async () => {
    toggle.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("DecisionQueueBridge pinned live tool", () => {
  function compareView(targetMapPaneIds: readonly string[] | null) {
    let view = pinnedView();
    const split = (id: string, source: import("./stage-types").PaneSource) => {
      view = reduceStage(
        { view, lastView: null },
        {
          kind: "split_pane",
          axis: "row",
          targetPaneId: "p0",
          newPaneId: id,
          newSource: source,
          splitId: `split-${id}`,
        },
        () => {},
      ).view!;
    };
    split("other", {
      kind: "live-tool",
      graphId: "archive",
      nodeId: null,
      targetMapPaneIds,
      queryNameColumn: "seat_id",
      queryLonColumn: "latitude",
      queryLatColumn: "longitude",
    });
    split("reference", { kind: "card", cardId: "reference" });
    split("companion", { kind: "card", cardId: "companion" });
    return view;
  }

  it.each([
    { targets: [], pins: 2 },
    { targets: ["companion"], pins: 3 },
    { targets: null, pins: 3 },
  ])(
    "isolates two gazetteers, map callbacks and framing with targets $targets",
    async ({ targets, pins }) => {
      mockLookup();
      const projectGraphs = [lookupGraph("archive")];
      const registry = {
        ...liveGraph.registry!,
        nodes: [lookupStep.data.spec],
      };
      const nodes = [lookupStep, ...graphSteps(projectGraphs, registry.nodes)];
      const canvas = canvasOf([lookupStep], [], projectGraphs);
      const graph = { ...liveGraph, nodes, canvas, registry };
      api.callGraphTool.mockResolvedValue({
        fingerprint: "fp-archive",
        outputs: {
          matches: artifact("archive-result"),
        },
      });
      api.getArtifactTablePage.mockImplementation(
        async (_workspace: string, id: string) => {
          if (id === "archive-result")
            return lookupPage("Archive", [
              { id: "g1", label: "Historic", lon: 12, lat: 34 },
            ]);
          return id === "lookup-1" ? geonamesPage : makeTablePage();
        },
      );
      const { container } = mount({
        liveGraph: graph,
        paneData: { ...pinnedPaneData(), nodes, registry, canvas },
        stageView: compareView(targets),
        mapPaneIds: ["reference", "companion"],
        companionMapSource: { kind: "card", cardId: "companion" },
      });
      await settle(
        () =>
          container.querySelectorAll("[data-live-tool-pane='ready']").length ===
          2,
      );
      const tables = [...container.querySelectorAll("[data-live-tool-table]")];
      expect(
        tables.some(
          (t) =>
            t.textContent?.includes("Historic") &&
            !t.textContent?.includes("Mahilow"),
        ),
      ).toBe(true);
      expect(
        tables.some(
          (t) =>
            t.textContent?.includes("Mahilow") &&
            !t.textContent?.includes("Historic"),
        ),
      ).toBe(true);
      expect(api.callGraphTool).toHaveBeenCalledOnce();
      expect(api.callNodeTool).toHaveBeenCalledOnce();
      expect(api.callGraphTool.mock.calls[0]?.[3]).toMatchObject({
        arguments: [
          { to_port: "query", inline: { payload: { value: "a" } } },
          { to_port: "near", inline: { payload: { lon: 2, lat: 1 } } },
        ],
      });
      const reference = bridge.overlays.get("reference")!;
      expect(reference.lookupPins).toBeUndefined();
      expect(reference.onPickLookupPin).toBeUndefined();
      expect(reference.onHoverLookupPin).toBeUndefined();
      expect(reference.lookupSourceLabel).toBeUndefined();
      expect(editOverlayFocusKey(reference)).toBeNull();
      expect(reference.onMoveOrDropPin).toBeDefined();
      const companion = bridge.overlays.get("companion")!;
      expect(companion.lookupPins).toHaveLength(pins);
      expect(new Set(companion.lookupPins?.map((p) => p.id)).size).toBe(pins);
      expect(editOverlayFocusKey(companion)).not.toBeNull();
      const historic = companion.lookupPins?.find(
        (p) => p.label === "Historic",
      );
      if (pins === 3) {
        React.act(() => companion.onPickLookupPin?.(historic!.id));
        expect(bridge.pickFoundCandidate).toHaveBeenCalledWith(
          expect.objectContaining({ id: "g1", label: "Historic" }),
        );
      } else expect(historic).toBeUndefined();
    },
  );

  it("does not substitute a row key when an explicit name column is missing", async () => {
    mockLookup();
    const view = pinnedView();
    const { container } = mount({
      liveGraph,
      paneData: pinnedPaneData(),
      stageView: {
        ...view,
        panes: {
          ...view.panes,
          p1: {
            id: "p1",
            source: {
              kind: "live-tool",
              nodeId: "step-lookup",
              queryNameColumn: "missing",
            },
          },
        },
      },
    });
    await settle(() => liveToolStatus(container).includes("has no name"));
    expect(api.callNodeTool).not.toHaveBeenCalled();
  });

  it("keeps a paused setup searchable by hand", async () => {
    mockLookup();
    const view = pinnedView();
    const { container } = mount({
      liveGraph,
      paneData: pinnedPaneData(),
      stageView: {
        ...view,
        panes: {
          ...view.panes,
          p1: {
            id: "p1",
            source: { kind: "live-tool", nodeId: "step-lookup", paused: true },
          },
        },
      },
    });
    await settle(() => liveToolStatus(container).includes("paused"));
    expect(api.callNodeTool).not.toHaveBeenCalled();
    await click(container, "Search");
    await settle(
      () => !!container.querySelector("[data-live-tool-pane='ready']"),
    );
    expect(api.callNodeTool).toHaveBeenCalledOnce();
  });

  it("searches the record in hand without a click and lists numbered rows", async () => {
    mockLookup();
    const { container } = mount({
      liveGraph,
      stageView: pinnedView(),
      paneData: pinnedPaneData(),
    });
    await settle(() =>
      Boolean(container.querySelector("[data-live-tool-pane='ready']")),
    );
    expect(api.callNodeTool).toHaveBeenCalledOnce();
    expect(liveToolStatus(container)).toBe(
      "Place-name lookup found 2 candidates for Alpha",
    );
    const rows = [...container.querySelectorAll("[data-candidate-row]")];
    expect(
      rows.map((row) => row.getAttribute("data-candidate-number")),
    ).toEqual(["1", "2"]);
    expect(rows[1]?.textContent).toContain("Babruysk");
  });

  it("chooses a candidate into the record's draft without searching again", async () => {
    mockLookup();
    const { container } = mount({
      liveGraph,
      stageView: pinnedView(),
      paneData: pinnedPaneData(),
    });
    await settle(() =>
      Boolean(container.querySelector("[data-candidate-choose='g1']")),
    );
    const choose = container.querySelector<HTMLButtonElement>(
      "[data-candidate-choose='g1']",
    );
    await React.act(async () => {
      choose?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("1");
    expect(
      container
        .querySelector("[data-candidate-row='g1']")
        ?.getAttribute("data-chosen"),
    ).toBe("true");
    // The pin moved to the candidate, but the search keeps the source pin.
    expect(api.callNodeTool).toHaveBeenCalledOnce();
  });

  it("follows the next record and names it while searching", async () => {
    mockLookup();
    const { container } = mount({
      liveGraph,
      stageView: pinnedView(),
      paneData: pinnedPaneData(),
    });
    await settle(() =>
      Boolean(container.querySelector("[data-live-tool-pane='ready']")),
    );
    let answer: (value: unknown) => void = () => undefined;
    api.callNodeTool.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    await press(document.body, { key: "j" });
    await settle(() =>
      Boolean(container.querySelector("[data-live-tool-pane='loading']")),
    );
    expect(liveToolStatus(container)).toBe(
      "Searching Place-name lookup for Beta…",
    );
    expect(api.callNodeTool).toHaveBeenCalledTimes(2);
    await React.act(async () => {
      answer({
        fingerprint: "fp-beta",
        outputs: {
          matches: artifact("lookup-1"),
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle(() =>
      liveToolStatus(container).endsWith("candidates for Beta"),
    );
  });

  it("offers Look up places for an existing step, which splits the queue with a live-tool pane", async () => {
    mockLookup();
    const { container, onSplitPane } = mount({ liveGraph });
    await settle(() => tableRows(container).length === 2);
    // The setup takes the place of the header's Follow in pane.
    expect(container.querySelector("[data-live-tool-follow]")).toBeNull();
    await openPlaceLookup(container);
    expect(text(document.body)).toContain("Place-name lookup");
    expect(text(document.body)).not.toContain("GeoNames (new tool Graph)");
    await submitPlaceLookup();
    expect(onSplitPane).toHaveBeenCalledWith(
      "p0",
      "col",
      expect.objectContaining({
        kind: "live-tool",
        nodeId: "step-lookup",
        graphId: null,
        queryNameColumn: "name",
        queryLonColumn: null,
        queryLatColumn: null,
        targetMapPaneIds: null,
        paused: false,
      }),
      0.38,
    );
    // Nothing is searched until the pane exists.
    expect(api.callNodeTool).not.toHaveBeenCalled();
  });

  it("creates a sibling GeoNames Graph and opens it as a direct Graph call", async () => {
    mockLookup();
    const onProvisionPlaceLookupGraph = vi.fn(async () => ({
      graphId: "tool-graph",
      nodeId: "geonames-lookup",
    }));
    const { container, onSplitPane } = mount({
      liveGraph,
      placeLookup: {
        geonamesSpec: lookupStep.data.spec,
        canEditProject: true,
        workspaceCredentials: [
          {
            id: "cred-1",
            label: "Team GeoNames",
            provider_kind: "geonames",
            usable: true,
          },
        ],
        onProvisionPlaceLookupGraph,
      },
    });
    await settle(() => tableRows(container).length === 2);
    await openPlaceLookup(container);
    expect(text(document.body)).toContain("GeoNames (new tool Graph)");
    expect(text(document.body)).toContain("Team GeoNames");
    await submitPlaceLookup();
    expect(onProvisionPlaceLookupGraph).toHaveBeenCalledWith({
      radiusKm: 10,
      credentialId: "cred-1",
    });
    expect(onSplitPane).toHaveBeenCalledWith(
      "p0",
      "col",
      expect.objectContaining({
        kind: "live-tool",
        graphId: "tool-graph",
        nodeId: null,
        paused: false,
      }),
      0.38,
    );
    // The Graph under review gets no command at all.
  });

  it("creates a sibling SGKP Graph with no GeoNames API key at all", async () => {
    mockLookup();
    const onProvisionPlaceLookupGraph = vi.fn(async () => ({
      graphId: "sgkp-graph",
      nodeId: "sgkp-lookup",
    }));
    const { container, onSplitPane } = mount({
      liveGraph,
      placeLookup: {
        geonamesSpec: lookupStep.data.spec,
        sgkpSpec: {
          ...lookupStep.data.spec,
          operator_id: "gis.sgkp.lookup",
          operator_version: 1,
          title: "SGKP lookup",
        },
        canEditProject: true,
        workspaceCredentials: [],
        onProvisionPlaceLookupGraph,
      },
    });
    await settle(() => tableRows(container).length === 2);
    await openPlaceLookup(container);
    await pickSetupOption("Search with", "SGKP (new tool Graph)");
    const setup = document.body.querySelector("[data-place-lookup-setup]");
    expect(setup?.textContent).not.toContain("API key");
    await pickSetupOption("Scope", "Everywhere");
    await submitPlaceLookup();
    expect(onProvisionPlaceLookupGraph).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        provider: "sgkp",
        scope: "everywhere",
        matchMode: "contains",
        radiusKm: null,
      }),
    );
    expect(onSplitPane).toHaveBeenCalledWith(
      "p0",
      "col",
      expect.objectContaining({
        kind: "live-tool",
        graphId: "sgkp-graph",
        nodeId: null,
        paused: false,
        outputLabelColumn: null,
      }),
      0.38,
    );
    // The Graph under review gets no command at all.
  });

  it("sends a person without a GeoNames account to Settings instead of failing", async () => {
    mockLookup();
    const onOpenCredentialSettings = vi.fn();
    const onProvisionPlaceLookupGraph = vi.fn();
    const { container } = mount({
      liveGraph,
      placeLookup: {
        geonamesSpec: lookupStep.data.spec,
        canEditProject: true,
        workspaceCredentials: [],
        onProvisionPlaceLookupGraph,
        onOpenCredentialSettings,
      },
    });
    await settle(() => tableRows(container).length === 2);
    await openPlaceLookup(container);
    const enable = document.body.querySelector<HTMLButtonElement>(
      "[data-place-lookup-enable]",
    );
    expect(enable?.disabled).toBe(true);
    await React.act(async () => {
      document.body
        .querySelector<HTMLButtonElement>("[data-place-lookup-settings]")
        ?.click();
    });
    expect(onOpenCredentialSettings).toHaveBeenCalledOnce();
    expect(onProvisionPlaceLookupGraph).not.toHaveBeenCalled();
  });

  describe("a networked lookup", () => {
    const networkedStep = {
      ...lookupStep,
      data: {
        ...lookupStep.data,
        spec: { ...lookupStep.data.spec, has_http_egress: true },
      },
    };
    const networkedGraph = { ...liveGraph, nodes: [networkedStep] };
    const networkedPaneData = () => ({
      ...pinnedPaneData(),
      nodes: [networkedStep],
    });

    it("does not search on opening a saved View until Follow, and Pause stops it", async () => {
      mockLookup();
      const { container, onUpdateLiveToolSource } = mount({
        liveGraph: networkedGraph,
        paneData: networkedPaneData(),
        stageView: pinnedView(),
      });
      await settle(() => liveToolStatus(container).includes("on request"));
      await flush();
      expect(api.callNodeTool).not.toHaveBeenCalled();

      await clickFollowToggle(container, "follow");
      expect(onUpdateLiveToolSource).toHaveBeenCalledWith("p1", {
        paused: false,
      });
      await settle(
        () => !!container.querySelector("[data-live-tool-pane='ready']"),
      );
      expect(api.callNodeTool).toHaveBeenCalledOnce();

      api.callNodeTool.mockImplementation(() => new Promise(() => {}));
      await press(window, { key: "j" });
      await settle(() => api.callNodeTool.mock.calls.length === 2);
      const signal = api.callNodeTool.mock.calls[1]?.[4] as AbortSignal;
      await clickFollowToggle(container, "pause");
      expect(onUpdateLiveToolSource).toHaveBeenLastCalledWith("p1", {
        paused: true,
      });
      expect(signal.aborted).toBe(true);
      await press(window, { key: "k" });
      await flush();
      expect(api.callNodeTool).toHaveBeenCalledTimes(2);
    });

    it("follows records in a pane enabled with Follow record", async () => {
      mockLookup();
      const { container, onSplitPane, rerender } = mount({
        liveGraph: networkedGraph,
        paneData: networkedPaneData(),
      });
      await settle(() => tableRows(container).length === 2);
      await openPlaceLookup(container);
      await submitPlaceLookup();
      const source = onSplitPane.mock.calls[0]?.[2];
      expect(source).toMatchObject({ nodeId: "step-lookup", paused: false });
      const view = pinnedView();
      rerender({
        stageView: {
          ...view,
          panes: { ...view.panes, p1: { id: "p1", source } },
        },
      });
      await settle(
        () => !!container.querySelector("[data-live-tool-pane='ready']"),
      );
      expect(api.callNodeTool).toHaveBeenCalledOnce();
    });
  });

  it("opens the companion map on the left at full height when onSplitRoot is wired", async () => {
    mockArtifacts();
    const onSplitRoot = vi.fn();
    const mapSource = { kind: "card" as const, cardId: "map-1" };
    const { container } = mount({
      companionMapSource: mapSource,
      hasOpenMapPane: false,
      onSplitRoot,
    });
    await settle(() => tableRows(container).length === 2);

    const openMap = container.querySelector<HTMLButtonElement>(
      "[data-decision-open-map]",
    );
    await React.act(async () => {
      openMap?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onSplitRoot).toHaveBeenCalledWith("left", mapSource, 0.46);
  });

  it("uses compare-first review columns, hides coordinates beside a map, and distinguishes Your decision from Match", async () => {
    const comparePayload = {
      columns: [
        { id: "match_id", title: "Match ID", value_type: "text" as const },
        { id: "status", title: "Status", value_type: "text" as const },
        { id: "score", title: "Score", value_type: "number" as const },
        { id: "ocr_text", title: "OCR text", value_type: "text" as const },
        { id: "settlement", title: "Settlement", value_type: "text" as const },
        { id: "lon", title: "Longitude", value_type: "number" as const },
        { id: "lat", title: "Latitude", value_type: "number" as const },
      ],
      rows: [
        {
          match_id: "m-1",
          status: "matched",
          score: 0.91,
          ocr_text: "Городище",
          settlement: "Horodyshche",
          lon: 30.1,
          lat: 53.2,
        },
      ],
    };
    api.fetchArtifactJsonPayload.mockImplementation(
      async (_workspace: string, id: string) =>
        id === "items-1" ? comparePayload : { columns: [], rows: [] },
    );
    api.getArtifactTableSchema.mockResolvedValue({
      columns: comparePayload.columns,
      total_rows: 1,
    });
    const buildComparePage = (columnIds?: readonly string[]) => {
      const cols = columnIds?.length
        ? columnIds
            .map((cid) => comparePayload.columns.find((c) => c.id === cid))
            .filter((c): c is (typeof comparePayload.columns)[number] =>
              Boolean(c),
            )
        : comparePayload.columns;
      return {
        columns: cols,
        rows: comparePayload.rows.map((row) =>
          Object.fromEntries(
            cols.map((col) => [
              col.id,
              {
                display: row[col.id as keyof typeof row],
                truncated: false,
                original_length: null,
              },
            ]),
          ),
        ),
        row_indices: [0],
        offset: 0,
        limit: 50,
        total_rows: 1,
        column_offset: 0,
        column_limit: cols.length,
        total_columns: comparePayload.columns.length,
      };
    };
    api.getArtifactTablePage.mockImplementation(
      async (
        _workspace: string,
        _id: string,
        _offset: number,
        _limit: number,
        columnIds?: readonly string[],
      ) => buildComparePage(columnIds),
    );
    api.queryArtifactTablePage.mockImplementation(
      async (_workspace: string, _id: string, query: TableQueryInput) =>
        buildComparePage(query.column_ids ?? undefined),
    );

    const { container, onSetPaneColumns } = mount({
      nodeConfig: {
        key_column: "match_id",
        label_column: "settlement",
        lon_column: "lon",
        lat_column: "lat",
        auto_status_column: "status",
      },
      hasOpenMapPane: true,
    });
    await settle(() => tableRows(container).length === 1);

    const headers = [...container.querySelectorAll("thead th")].map((th) =>
      th.textContent?.trim(),
    );
    // Sticky `#`, sticky `Your decision`, then compare-first data columns
    // (`Settlement`, `OCR text`, plain-text `Match`, `Score`, `Match ID`),
    // with `Longitude` and `Latitude` hidden beside the linked map.
    expect(headers).toEqual([
      "#",
      "Your decision",
      "Settlement",
      "OCR text",
      "Match",
      "Score",
      "Match ID",
    ]);
    expect(
      container.querySelector('td[data-review-match-status="true"]')
        ?.textContent,
    ).toBe("matched");

    // Dragging `OCR text` onto `Settlement` persists the new column order on the pane.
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
    expect(onSetPaneColumns).toHaveBeenCalledWith("p0", [
      "ocr_text",
      "settlement",
      "status",
      "score",
      "match_id",
    ]);
  });

  it("offers no Follow in pane once the lookup is pinned", async () => {
    mockLookup();
    const { container } = mount({
      liveGraph,
      stageView: pinnedView(),
      paneData: pinnedPaneData(),
    });
    await settle(() => tableRows(container).length === 2);
    expect(container.querySelector("[data-live-tool-follow]")).toBeNull();
  });
});

describe("DecisionQueueBridge table lookups", () => {
  const tableStep = {
    ...lookupStep,
    data: createWorkflowNodeData({
      ...lookupStep.data.spec,
      outputs: [
        artifactPortFixture({
          name: "candidates",
          direction: "output",
          required: false,
          artifact_type: { id: "table.data", schema_version: 1 },
        }),
      ],
    }),
  };

  /** A table page whose first place has no point, as an SGKP entry may. */
  function placePage(
    prefix: string,
    source: string,
    lonColumn = "lon",
    latColumn = "lat",
  ): TablePage {
    const columns = ["id", "label", lonColumn, latColumn, "source"];
    const rows = [
      [`${prefix}-unplaced`, `${source} unplaced`, null, null],
      [`${prefix}-first`, `${source} first`, 30.33, 53.9],
      [`${prefix}-second`, `${source} second`, 29.68, 53.14],
    ].map((values) =>
      Object.fromEntries(
        [...values, source].map((value, index) => [
          columns[index],
          { display: value, truncated: false, original_length: null },
        ]),
      ),
    );
    return {
      ...makeTablePage(),
      columns: columns.map((id) => ({ id, title: id, value_type: "text" })),
      rows,
      total_rows: rows.length,
      total_columns: columns.length,
    };
  }

  function mockTableLookups(pages: Readonly<Record<string, TablePage>>) {
    mockArtifacts();
    api.getArtifactTablePage.mockImplementation(
      async (_workspace: string, id: string) => pages[id] ?? makeTablePage(),
    );
    api.callNodeTool.mockResolvedValue({
      fingerprint: "fp-geonames",
      outputs: { candidates: artifact("geonames-result") },
    });
  }

  const registry = {
    ...liveGraph.registry!,
    nodes: [tableStep.data.spec],
  };
  const tableGraph = { ...liveGraph, nodes: [tableStep], registry };

  function rowNumbers(container: ParentNode): string[] {
    return [...container.querySelectorAll("[data-candidate-row]")].map(
      (row) => row.querySelector("td")?.textContent ?? "",
    );
  }

  it("lands pin 1 on the first place with a point, beside a second gazetteer", async () => {
    mockTableLookups({
      "geonames-result": placePage("geonames", "GeoNames"),
      "sgkp-result": placePage("sgkp", "SGKP", "x_wgs", "y_wgs"),
    });
    api.callGraphTool.mockResolvedValue({
      fingerprint: "fp-sgkp",
      outputs: { matches: artifact("sgkp-result") },
    });
    const projectGraphs = [lookupGraph("sgkp", "gis.sgkp.lookup")];
    const siblingRegistry = {
      ...registry,
      nodes: [...registry.nodes, lookupSpec({ operatorId: "gis.sgkp.lookup" })],
    };
    let view = pinnedView();
    view = reduceStage(
      { view, lastView: null },
      {
        kind: "split_pane",
        axis: "row",
        targetPaneId: "p0",
        newPaneId: "p2",
        newSource: {
          kind: "live-tool",
          graphId: "sgkp",
          nodeId: null,
          outputLonColumn: "x_wgs",
          outputLatColumn: "y_wgs",
        },
        splitId: "s-sgkp",
      },
      () => {},
    ).view!;
    const nodes = [
      tableStep,
      ...graphSteps(projectGraphs, siblingRegistry.nodes),
    ];
    const canvas = canvasOf([tableStep], [], projectGraphs);
    const { container } = mount({
      liveGraph: { ...tableGraph, nodes, registry: siblingRegistry, canvas },
      paneData: {
        ...pinnedPaneData(),
        registry: siblingRegistry,
        nodes,
        canvas,
      },
      stageView: view,
      mapPaneIds: ["p0"],
    });
    await settle(
      () =>
        container.querySelectorAll("[data-live-tool-pane='ready']").length ===
        2,
    );
    for (const id of ["geonames-result", "sgkp-result"]) {
      expect(api.getArtifactTablePage).toHaveBeenCalledWith(
        "ws",
        id,
        0,
        100,
        [],
        512,
        expect.any(AbortSignal),
      );
    }
    expect(rowNumbers(container).sort()).toEqual([
      "1",
      "1",
      "2",
      "2",
      "—",
      "—",
    ]);
    const overlay = () => bridge.overlays.get("p0")!;
    expect(
      overlay()
        .lookupPins?.map((pin) => pin.label)
        .sort(),
    ).toEqual([
      "GeoNames first",
      "GeoNames second",
      "SGKP first",
      "SGKP second",
    ]);
    const pin = overlay().lookupPins?.find((p) => p.label === "SGKP first");
    expect(pin?.number).toBe("1");

    React.act(() => overlay().onHoverLookupPin?.(pin!.id));
    expect(
      [...container.querySelectorAll("[data-hovered='true']")].map((row) =>
        row.getAttribute("data-candidate-row"),
      ),
    ).toEqual(["sgkp-first"]);

    React.act(() => overlay().onPickLookupPin?.(pin!.id));
    expect(bridge.pickFoundCandidate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: "sgkp-first",
        source: "SGKP",
        lon: 30.33,
        lat: 53.9,
      }),
    );
  });

  it("reads an open pane's answer under the output columns its setup names", async () => {
    const columns = ["id", "label", "lon", "lat", "lon_wig", "lat_wig"];
    const cell = (display: unknown) => ({
      display,
      truncated: false,
      original_length: null,
    });
    const page: TablePage = {
      ...makeTablePage(),
      columns: columns.map((id) => ({ id, title: id, value_type: "text" })),
      rows: [
        ["g-1", "Bircza", null, null, 22.4, 49.6],
        ["g-2", "Bóbrka", 24.2, 49.7, null, null],
      ].map((values) =>
        Object.fromEntries(
          values.map((value, index) => [columns[index], cell(value)]),
        ),
      ),
      total_rows: 2,
      total_columns: columns.length,
    };
    mockTableLookups({ "geonames-result": page });
    const { container, onUpdateLiveToolSource } = mount({
      liveGraph: tableGraph,
      paneData: { ...pinnedPaneData(), registry, nodes: [tableStep] },
      stageView: pinnedView(),
    });
    await settle(
      () => !!container.querySelector("[data-live-tool-pane='ready']"),
    );
    expect(rowNumbers(container)).toEqual(["—", "1"]);

    const setupItem = container.querySelector<HTMLElement>(
      "[data-live-tool-settings]",
    );
    if (!setupItem) throw new Error("the pane offers no Lookup settings");
    await React.act(async () => {
      setupItem?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle(
      () => !!document.body.querySelector("[data-place-lookup-output-toggle]"),
    );
    await React.act(async () => {
      document.body
        .querySelector<HTMLElement>("[data-place-lookup-output-toggle]")
        ?.click();
    });
    expect(setupControl("Longitude").textContent).toContain("Auto (lon)");
    await pickSetupOption("Longitude", "lon_wig");
    await pickSetupOption("Latitude", "lat_wig");
    await submitPlaceLookup();
    expect(onUpdateLiveToolSource).toHaveBeenCalledWith(
      "p1",
      expect.objectContaining({
        nodeId: "step-lookup",
        outputIdColumn: null,
        outputLabelColumn: null,
        outputLonColumn: "lon_wig",
        outputLatColumn: "lat_wig",
      }),
    );
  });

  it("reads a one-off lookup's table and uses its first place with a point", async () => {
    mockTableLookups({
      "geonames-result": placePage("geonames", "GeoNames"),
    });
    const { container } = mount({ liveGraph: tableGraph });
    await settle(() => tableRows(container).length === 2);
    await runLookup(container);
    await settle(() =>
      Boolean(
        container
          .querySelector("[data-live-tool-bar='preview']")
          ?.textContent?.includes("Found 3 lookup candidates"),
      ),
    );
    expect(api.getArtifactTablePage).toHaveBeenCalledWith(
      "ws",
      "geonames-result",
      0,
      100,
      [],
      512,
      expect.any(AbortSignal),
    );

    await click(container, "Use first match");
    expect(bridge.pickFoundCandidate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "geonames-first", source: "GeoNames" }),
    );
  });
});

describe("pinned live tool helpers", () => {
  it("searches a record by its name and source pin, not the moved one", () => {
    const record = pinnedToolRecordFor({
      key: "a",
      title: " Alpha ",
      originalPin: { lon: 1, lat: 2 },
    });
    expect(record).toEqual({
      key: "a",
      label: "Alpha",
      selection: { kind: "geo-query", name: "Alpha", near: { lon: 1, lat: 2 } },
      signature: "Alpha\u00001,2",
    });
    expect(
      pinnedToolRecordFor({ key: "b", title: "Beta", originalPin: null })
        ?.selection,
    ).toEqual({ kind: "geo-query", name: "Beta", near: null });
    expect(
      pinnedToolRecordFor({ key: "c", title: "  ", originalPin: null }),
    ).toBeNull();
    expect(pinnedToolRecordFor(null)).toBeNull();
  });

  it("searches by name alone when the pane ignores coordinates", () => {
    const item = {
      key: "a",
      title: "Alpha",
      originalPin: { lon: 1, lat: 2 },
      baseRow: { x: 3, y: 4 },
    };

    const record = pinnedToolRecordFor(item, {
      kind: "live-tool",
      queryIgnoreCoordinates: true,
      queryLonColumn: "x",
      queryLatColumn: "y",
    });

    expect(record?.selection).toEqual({
      kind: "geo-query",
      name: "Alpha",
      near: null,
    });
  });

  it("skips a synthetic title and parses finite mapped coordinates from the original row", () => {
    const item = {
      key: "synthetic",
      title: "synthetic",
      queryLabel: null,
      originalPin: { lon: 1, lat: 2 },
      baseRow: {
        label: " Name ",
        x: " 0 ",
        y: "12.5",
        blank: " ",
        bad: "Infinity",
      },
    };
    const source = {
      kind: "live-tool",
      queryNameColumn: "label",
      queryLonColumn: "x",
      queryLatColumn: "y",
    } as const;
    expect(pinnedToolRecordFor(item)).toBeNull();
    expect(
      pinnedToolRecordFor(item, { ...source, queryNameColumn: "blank" }),
    ).toBeNull();
    expect(pinnedToolRecordFor(item, source)?.selection).toEqual({
      kind: "geo-query",
      name: "Name",
      near: { lon: 0, lat: 12.5 },
    });
    expect(
      pinnedToolRecordFor(item, { ...source, queryLonColumn: "bad" })
        ?.selection,
    ).toMatchObject({ near: null });
  });

  it("refreshes mapped lookup inputs on a same-record edit without following a picked pin", () => {
    const item = {
      key: "a",
      title: "Original",
      originalPin: { lon: 1, lat: 2 },
      baseRow: { alias: "Original", x: 1, y: 2 },
      decision: {
        key: "a",
        status: "edited" as const,
        dirty: true,
        note: null,
        pickedCandidate: null,
        pickedCandidateSource: null,
        basedOnHash: "hash",
        lon: 5,
        lat: 6,
        fieldOverrides: { alias: "Adamówka", x: "3" },
      },
    };
    const source = {
      kind: "live-tool",
      queryNameColumn: "alias",
      queryLonColumn: "x",
      queryLatColumn: "y",
    } as const;
    const record = pinnedToolRecordFor(item, source);
    expect(record?.selection).toEqual({
      kind: "geo-query",
      name: "Adamówka",
      near: { lon: 3, lat: 2 },
    });
    expect(record?.signature).not.toBe(
      pinnedToolRecordFor({ ...item, decision: null }, source)?.signature,
    );
    expect(
      pinnedToolRecordFor(
        {
          ...item,
          decision: { ...item.decision, fieldOverrides: { alias: " " } },
        },
        source,
      ),
    ).toBeNull();
  });

  it("numbers pins like the rows and marks the chosen and hovered one", () => {
    const rows = [1, 2].map((index) => ({
      index,
      id: `g${index}`,
      label: `Place ${index}`,
      source: "GeoNames",
      lon: index,
      lat: index,
      pinIndex: index,
      distanceKm: null,
      matchedBy: null,
      detail: null,
      attributes: {},
    }));
    expect(
      lookupPinsFor(rows, "g2", "g1").map((pin) => ({
        id: pin.id,
        number: pin.number,
        selected: pin.selected,
        hovered: pin.hovered,
      })),
    ).toEqual([
      { id: "g1", number: "1", selected: false, hovered: true },
      { id: "g2", number: "2", selected: true, hovered: false },
    ]);
  });

  it("follows only tools that answer with place candidates", () => {
    const tool = (nodeId: string, primaryOutputTypeKey: string | null) => ({
      nodeId,
      title: nodeId,
      operatorId: nodeId,
      engineLabel: null,
      binding: {
        artifactArgs: [],
        ephemeralArtifacts: [],
        primaryOutputPort: "out",
        primaryOutputTypeKey,
      },
    });
    expect(
      followableLookupTools([
        tool("gazetteer", "table.data@1"),
        tool("ocr", "scalar.text@1"),
        tool("bare", null),
      ]).map((match) => match.nodeId),
    ).toEqual(["gazetteer"]);
  });
});

describe("follow consent", () => {
  const panes = pinnedView().panes;
  const key = JSON.stringify([null, "step-lookup"]);

  it("moves a pending consent onto the pane the Stage opened for it", () => {
    const opened = resolveFollowConsent(
      { paneIds: new Set(), pendingKeys: new Set([key]), panes: {} },
      panes,
    );
    expect([...opened.paneIds]).toEqual(["p1"]);
    expect(opened.pendingKeys.size).toBe(0);
  });

  it("forgets a closed pane and keeps a pane's consent per pane", () => {
    const approved = withPaneConsent(
      { paneIds: new Set(), pendingKeys: new Set(), panes },
      "p1",
      true,
    );
    expect(withPaneConsent(approved, "p1", true)).toBe(approved);
    expect(withPaneConsent(approved, "p1", false).paneIds.size).toBe(0);
    const closed = resolveFollowConsent(approved, { p0: panes.p0! });
    expect(closed.paneIds.size).toBe(0);
  });
});

describe("withLiveLookupPins", () => {
  const overlay = (overrides: Partial<GeoMapEditOverlay> = {}) =>
    ({
      activeKey: "a",
      toolMode: "select" as const,
      onToolModeChange: () => undefined,
      activePin: null,
      originalPin: null,
      candidates: [{ id: "c1", label: "One", source: "table", lon: 1, lat: 1 }],
      radiusKm: null,
      onMoveOrDropPin: () => undefined,
      ...overrides,
    }) as GeoMapEditOverlay;

  const pin: GeoMapCandidatePin = {
    id: "live:g1",
    label: "Mahilow",
    source: "Place-name lookup",
    lon: 30.33,
    lat: 53.9,
  };

  it("adds temporary pins without touching the table's own", () => {
    const picked: string[] = [];
    const next = withLiveLookupPins(
      overlay({ onPickCandidate: (id) => picked.push(`table:${id}`) }),
      [pin],
      () => undefined,
    );
    expect(next.candidates.map((entry) => entry.id)).toEqual(["c1", "live:g1"]);
    next.onPickCandidate?.("c1");
    expect(picked).toEqual(["table:c1"]);
  });

  it("hands a live pin to its own handler, not to the table's", () => {
    const taken: number[] = [];
    const picked: string[] = [];
    const next = withLiveLookupPins(
      overlay({ onPickCandidate: (id) => picked.push(id) }),
      [pin],
      (entry) => taken.push(entry.lon, entry.lat),
    );
    next.onPickCandidate?.("live:g1");
    expect(taken).toEqual([30.33, 53.9]);
    expect(picked).toEqual([]);
  });

  it("hands back the same overlay while the lookup found nothing", () => {
    const base = overlay();
    expect(withLiveLookupPins(base, [], () => undefined)).toBe(base);
  });
});

describe("DecisionQueueBridge related candidates", () => {
  const candidatesPayload = {
    columns: [
      { id: "seat_id", title: "Seat", value_type: "text" },
      { id: "candidate_id", title: "Candidate", value_type: "text" },
      { id: "candidate_rank", title: "Rank", value_type: "integer" },
      { id: "match_score", title: "Score", value_type: "number" },
      { id: "match_status", title: "Status", value_type: "text" },
      { id: "name", title: "Name", value_type: "text" },
      { id: "longitude", title: "Longitude", value_type: "number" },
      { id: "latitude", title: "Latitude", value_type: "number" },
    ],
    rows: [
      {
        seat_id: "a",
        candidate_id: "c1",
        candidate_rank: 1,
        match_score: 0.9,
        match_status: "ambiguous",
        name: "Alpha Prime",
        longitude: 5,
        latitude: 6,
      },
      {
        seat_id: "a",
        candidate_id: "c2",
        candidate_rank: 2,
        match_score: 0.4,
        match_status: "ambiguous",
        name: "Alpha Minor",
        longitude: null,
        latitude: null,
      },
      {
        seat_id: "a",
        candidate_id: "",
        candidate_rank: 3,
        match_score: 0.1,
        match_status: "ambiguous",
        name: "Alpha Nameless",
        longitude: 7,
        latitude: 8,
      },
      {
        seat_id: "b",
        candidate_id: "c1",
        candidate_rank: 1,
        match_score: 0.8,
        match_status: "unique",
        name: "Beta Prime",
        longitude: 9,
        latitude: 9,
      },
    ],
  };

  function mockWithCandidates(
    payload: unknown = candidatesPayload,
    columns: TablePage["columns"] = itemsPayload.columns,
  ) {
    mockArtifacts(columns);
    const items = api.fetchArtifactJsonPayload.getMockImplementation();
    api.fetchArtifactJsonPayload.mockImplementation(
      async (workspace: string, id: string) =>
        id === "cands-1" ? payload : items?.(workspace, id),
    );
  }

  function section(container: ParentNode): HTMLElement {
    const found = container.querySelector<HTMLElement>(
      "[data-related-candidates]",
    );
    if (!found) throw new Error("no related candidates section");
    return found;
  }

  function candidateRows(container: ParentNode): string[] {
    return [
      ...section(container).querySelectorAll("tr[data-candidate-row]"),
    ].map((row) => row.getAttribute("data-candidate-row") ?? "");
  }

  it("moves the same candidates into a Stage pane and keeps the pending choice when it closes", async () => {
    mockWithCandidates();
    const { container, onSplitPane, rerender } = mount({
      candidatesArtifactRef: artifact("cands-1"),
      mapPaneIds: ["p0"],
    });
    await settle(() => candidateRows(container).length === 3);
    const table = tableRows(container)[0]!;
    const reads = api.fetchArtifactJsonPayload.mock.calls.length;

    await click(section(container), "Open match candidates in a separate pane");

    const candidates = {
      kind: "decision-queue",
      nodeId: "step-1",
      role: "candidates",
    } as const;
    expect(onSplitPane).toHaveBeenCalledWith("p0", "col", candidates, 0.6);
    const split = reduceStage(
      { view: queueView(), lastView: null },
      {
        kind: "split_pane",
        targetPaneId: "p0",
        newPaneId: "matches",
        newSource: candidates,
        splitId: "s0",
        axis: "col",
      },
      () => {},
    );

    rerender({ stageView: split.view! });
    await settle(() => candidateRows(container).length === 3);

    expect(section(container).getAttribute("data-pane-id")).toBe("matches");
    expect(section(container).closest("[data-decision-queue-pane]")).toBeNull();
    expect(
      section(container).querySelector("[data-live-tool-embedded]"),
    ).toBeNull();
    expect(
      container.querySelectorAll("[data-related-candidates]"),
    ).toHaveLength(1);
    expect(tableRows(container)[0]).toBe(table);
    expect(api.fetchArtifactJsonPayload.mock.calls.length).toBe(reads);

    await click(section(container), "Choose Alpha Prime");
    rerender({ stageView: queueView() });

    expect(
      section(container).querySelector("[data-live-tool-embedded=collapsed]"),
    ).not.toBeNull();
    expect(text(tableRows(container)[0]!)).toContain("Alpha Prime");
    expect(api.submitReviewDecisions).not.toHaveBeenCalled();

    await click(section(container), "Match candidates");

    expect(
      section(container).querySelector(
        "[data-candidate-row=c1][data-chosen=true]",
      ),
    ).not.toBeNull();
    expect(bridge.overlays.get("p0")?.activePin).toMatchObject({
      lon: 5,
      lat: 6,
    });
  });

  function savedCandidatesView() {
    const queue = queueView();
    const saved = stageViewToPresentation(
      {
        ...queue,
        root: {
          kind: "split",
          id: "split",
          axis: "row",
          ratio: 0.4,
          first: { kind: "leaf", paneId: "matches" },
          second: queue.root,
        },
        panes: {
          matches: {
            id: "matches",
            source: {
              kind: "decision-queue",
              nodeId: "step-1",
              role: "candidates",
            },
            visibleColumns: ["name"],
          },
          ...queue.panes,
        },
      },
      "Review",
    )!;

    return presentationToStageView(saved).view;
  }

  it.each([
    ["idle", "Not run yet", "Run"],
    ["queued", "Queued", null],
    ["running", "Running…", null],
    ["failed", "No matches file", "Retry"],
  ] as const)(
    "shows the %s input in both saved panes and resumes when candidates arrive",
    async (state, label, action) => {
      mockWithCandidates();
      const paneData = pinnedPaneData();
      const options: MountOptions = {
        stageView: savedCandidatesView(),
        pendingInput: {
          nodeId: lookupStep.id,
          state: "waiting",
        },
        paneData: {
          ...paneData,
          instanceStates:
            state === "idle"
              ? {}
              : {
                  [lookupStep.id]: {
                    project_id: "project",
                    call_path: [],
                    node_id: lookupStep.id,
                    map_index: null,
                    state,
                    fingerprint: "fp",
                    last_result_fingerprint: null,
                    error: null,
                    error_code: "step_reported",
                    error_detail: { message: "No matches file" },
                  },
                },
        },
      };

      const { container, rerender } = mount(options);

      const notices = [...container.querySelectorAll("[data-pane-notice]")];
      expect(notices).toHaveLength(2);
      for (const notice of notices) {
        expect(text(notice)).toContain("Place-name lookup");
        expect(text(notice)).toContain(label);
        if (action) {
          await click(notice, action);
          expect(paneData.onRunNode).toHaveBeenCalledWith(lookupStep.id);
        } else {
          expect(notice.querySelector("button")).toBeNull();
        }
      }
      expect(positionLabel(container)).toBe("");
      expect(text(container)).not.toContain("All rows have been reviewed");
      expect(container.querySelector("[role=alert]")).toBeNull();

      rerender({ useMode: true });

      expect(
        text(container).split(
          state === "failed" ? "Data is not ready yet." : "Waiting for data…",
        ),
      ).toHaveLength(3);
      expect(text(container)).not.toMatch(
        /Place-name lookup|No matches file|contact the project author|Retry|Run/,
      );

      rerender({
        pendingInput: null,
        candidatesArtifactRef: artifact("cands-1"),
      });
      await settle(() => candidateRows(container).length === 3);

      expect(text(section(container))).toContain("Match candidates · Alpha");
      expect(tableRows(container)).toHaveLength(2);
    },
  );

  it("confirms completion only after a non-empty queue has been reviewed", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => tableRows(container).length === 2);

    await press(window, { key: "x" });
    await press(window, { key: "x" });
    await settle(() => !!container.querySelector("[data-decision-complete]"));

    expect(text(container)).toContain("All rows have been reviewed.");
  });

  it("shows a real queue read failure without completion or a zero counter", async () => {
    mockArtifacts();
    api.listReviewDecisions.mockRejectedValueOnce(
      new Error("Cannot read the current candidates table"),
    );

    const { container } = mount();
    await settle(() => !!container.querySelector("[data-decision-load-error]"));

    expect(text(container)).toContain(
      "Cannot read the current candidates table",
    );
    expect(text(container)).not.toContain("All rows have been reviewed");
    expect(positionLabel(container)).toBe("");
  });

  it("distinguishes an empty table from a completed review", async () => {
    mockArtifacts();
    api.fetchArtifactJsonPayload.mockResolvedValue({
      ...itemsPayload,
      rows: [],
    });
    api.getArtifactTableSchema.mockResolvedValue({
      columns: itemsPayload.columns,
      total_rows: 0,
    });
    api.getArtifactTablePage.mockResolvedValue(makeTablePage([]));

    const { container } = mount({ itemKeys: [] });
    await settle(() => text(container).includes("This table has no rows."));

    expect(text(container)).not.toContain("All rows have been reviewed");
    expect(text(container)).not.toContain("Show all rows");
  });

  it("keeps a saved candidates-first layout attached to the items selection", async () => {
    mockWithCandidates();
    const { container, onPublishLineageSelection } = mount({
      stageView: savedCandidatesView(),
      candidatesArtifactRef: artifact("cands-1"),
      mapPaneIds: ["p0"],
    });
    await settle(() => candidateRows(container).length === 3);

    expect(text(section(container))).toContain("Match candidates · Alpha");
    expect(
      section(container).querySelector("[data-candidate-column='match_score']"),
    ).toBeNull();
    expect(bridge.overlays.get("p0")?.reviewPaneId).toBe("p0");

    await press(document.body, { key: "j" });
    await settle(() => candidateRows(container).length === 1);

    expect(text(section(container))).toContain("Match candidates · Beta");
    expect(text(section(container))).toContain("Beta Prime");
    expect(onPublishLineageSelection).toHaveBeenLastCalledWith("p0", {
      artifactId: "items-1",
      items: [{ kind: "row", index: 1 }],
    });
  });

  it("follows the record in hand without asking for more", async () => {
    mockWithCandidates();
    const { container } = mount({
      candidatesArtifactRef: artifact("cands-1"),
    });
    await settle(() => candidateRows(container).length === 3);
    const strip = section(container);
    // The label is the name, then rank and score; the status stays hidden.
    const headers = [
      ...strip.querySelectorAll("th[data-candidate-column]"),
    ].map((header) => header.getAttribute("data-candidate-column"));
    expect(headers).toEqual([
      ":number",
      "name",
      "candidate_rank",
      "match_score",
    ]);
    expect(text(strip)).toContain("Alpha Prime");
    // A candidate without a point can be chosen; one without an id cannot.
    expect(strip.querySelector("[data-candidate-choose='c2']")).not.toBeNull();
    expect(strip.querySelector("[data-candidate-unchoosable]")).not.toBeNull();
    const reads = api.fetchArtifactJsonPayload.mock.calls.length;

    await press(document.body, { key: "j" });
    await settle(() => candidateRows(container).length === 1);
    expect(text(section(container))).toContain("Beta Prime");
    expect(api.fetchArtifactJsonPayload.mock.calls.length).toBe(reads);
  });

  it.each([
    {
      column: "longitude",
      type: "number",
      correction: "5.0",
      cells: { longitude: 5, latitude: 6 },
    },
    {
      column: "latitude",
      type: "number",
      correction: "6.0",
      cells: { longitude: 5, latitude: 6 },
    },
    {
      column: "longitude",
      type: "integer",
      correction: "05",
      cells: { longitude: 5, latitude: 6 },
    },
    {
      column: "latitude",
      type: "integer",
      correction: "06",
      cells: { longitude: 5, latitude: 6 },
    },
    {
      column: "longitude",
      type: "decimal",
      correction: "5.00",
      cells: { longitude: "5.00", latitude: 6 },
    },
  ] as const)(
    "saves both cells and no point when a related candidate’s $type $column is corrected back to $correction (#600)",
    async ({ column, type, correction, cells }) => {
      const columns = itemsPayload.columns.map((entry) =>
        entry.id === column ? { ...entry, value_type: type } : entry,
      );
      mockWithCandidates(candidatesPayload, columns);
      const { container } = mount({
        candidatesArtifactRef: artifact("cands-1"),
      });
      await settle(() => candidateRows(container).length === 3);
      await click(section(container), "Choose Alpha Prime");
      const input = await startCell(container, column);
      await typeCell(input, "250");
      await press(input, { key: "Enter" });

      const reopened = await startCell(container, column);
      await typeCell(reopened, correction);
      await press(reopened, { key: "s", ctrlKey: true });

      const changes = api.submitReviewDecisions.mock.calls[0]?.[3].changes;
      expect(changes).toEqual([
        expect.objectContaining({
          picked_candidate: "c1",
          picked_candidate_source: "related",
          decision_lon: null,
          decision_lat: null,
          field_overrides: cells,
        }),
      ]);
    },
  );

  it("saves no point and shows no latitude for a related candidate with only a longitude (#600)", async () => {
    mockWithCandidates({
      columns: candidatesPayload.columns.filter(
        (column) => column.id !== "latitude",
      ),
      rows: [
        { seat_id: "a", candidate_id: "c1", name: "Alpha Prime", longitude: 5 },
      ],
    });
    const { container, onSaved } = mount({
      candidatesArtifactRef: artifact("cands-1"),
      mapPaneIds: ["p0"],
    });
    await React.act(async () => {});

    await click(section(container), "Choose Alpha Prime");

    const row = tableRows(container)[0]!;
    expect(
      row.querySelector('td[data-column-id="longitude"]')?.textContent,
    ).toBe("5");
    expect(
      row.querySelector('td[data-column-id="latitude"]')?.textContent,
    ).toBe("—");
    expect(bridge.overlays.get("p0")?.activePin).toBeNull();

    await press(document.body, { key: "s", metaKey: true });

    const changes = api.submitReviewDecisions.mock.calls[0]?.[3].changes;
    expect(changes).toEqual([
      expect.objectContaining({
        picked_candidate: "c1",
        picked_candidate_source: "related",
        decision_lon: null,
        decision_lat: null,
        field_overrides: {},
      }),
    ]);
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("keeps the related source separate, shows the choice and saves the server hash", async () => {
    mockWithCandidates();
    const { container } = mount({
      mapPaneIds: ["p0"],
      candidatesArtifactRef: artifact("cands-1"),
    });
    await settle(() => candidateRows(container).length === 3);

    await click(section(container), "Choose Alpha Prime");
    await settle(() => text(tableRows(container)[0]!).includes("Alpha Prime"));
    expect(
      section(container)
        .querySelector("[data-candidate-row='c1']")
        ?.getAttribute("data-chosen"),
    ).toBe("true");

    // Changing the choice to one with no point drops the old point.
    await click(section(container), "Choose Alpha Minor");
    await settle(() => text(tableRows(container)[0]!).includes("Alpha Minor"));
    expect(bridge.overlays.get("p0")?.activePin).toBeNull();

    await press(document.body, { key: "s", metaKey: true });
    await settle(() => api.submitReviewDecisions.mock.calls.length === 1);
    expect(api.submitReviewDecisions.mock.calls[0]?.[3].changes).toEqual([
      expect.objectContaining({
        record_key: "a",
        decision_status: "picked",
        picked_candidate: "c2",
        picked_candidate_source: "related",
        based_on_hash: "d".repeat(64),
        decision_lon: null,
        decision_lat: null,
      }),
    ]);
  });

  it("previews a numbered candidate and returns to the extent without choosing", async () => {
    mockWithCandidates();
    const { container } = mount({
      candidatesArtifactRef: artifact("cands-1"),
      mapPaneIds: ["p0"],
    });
    await settle(() => candidateRows(container).length === 3);
    expect(bridge.overlays.get("p0")).toMatchObject({
      reviewPaneId: "p0",
      preferNearbyCandidates: true,
      showAllCandidates: false,
    });

    await click(section(container), "Preview Alpha Prime on map");
    const overlay = bridge.overlays.get("p0");
    expect(overlay?.previewLookupPinId).toBe(overlay?.lookupPins?.[0]?.id);
    expect(section(container).querySelector("[data-chosen='true']")).toBeNull();
    await click(section(container), "Show all candidates");
    expect(bridge.overlays.get("p0")?.previewLookupPinId).toBeUndefined();
    expect(bridge.overlays.get("p0")?.showAllCandidates).toBe(true);
    expect(api.createArtifact).not.toHaveBeenCalled();

    await press(document.body, { key: "j" });
    await settle(() => candidateRows(container).length === 1);

    expect(bridge.overlays.get("p0")?.showAllCandidates).toBe(false);
  });

  it("puts the candidates on the map, numbered, and chooses from a pin", async () => {
    mockWithCandidates();
    const { container } = mount({
      candidatesArtifactRef: artifact("cands-1"),
      mapPaneIds: ["p0"],
    });
    await settle(() => candidateRows(container).length === 3);
    const overlay = bridge.overlays.get("p0");
    const pins = overlay?.lookupPins ?? [];
    expect(pins.map((pin) => pin.label)).toEqual([
      "Alpha Prime",
      "Alpha Nameless",
    ]);
    await React.act(async () => {
      overlay?.onPickLookupPin?.(pins[1]!.id);
    });
    // A pin of a row with no id of its own chooses nothing.
    expect(section(container).querySelector("[data-chosen='true']")).toBeNull();
    await React.act(async () => {
      bridge.overlays.get("p0")?.onPickLookupPin?.(pins[0]!.id);
    });
    await settle(
      () => section(container).querySelector("[data-chosen='true']") !== null,
    );
  });

  it("folds to its bar and says when a choice has gone stale", async () => {
    mockWithCandidates();
    const { container } = mount({
      decisions: [
        {
          record_key: "a",
          decision_status: "picked",
          picked_candidate: "gone",
          picked_candidate_source: "related",
          based_on_hash: "f".repeat(64),
        },
      ],
      candidatesArtifactRef: artifact("cands-1"),
      decisionsOrigin: { id: "o-dec", artifactRef: artifact("dec-1") },
    });
    await settle(
      () => container.querySelector("[data-related-stale]") !== null,
    );
    // An unavailable choice stays in the pending queue until it is replaced.
    expect(
      container
        .querySelector("[data-decision-approve]")
        ?.hasAttribute("disabled"),
    ).toBe(true);
    expect(container.textContent).not.toContain("Keep decision");
    await click(section(container), "Match candidates");
    expect(
      section(container)
        .querySelector("[data-live-tool-embedded]")
        ?.getAttribute("data-live-tool-embedded"),
    ).toBe("collapsed");
    expect(candidateRows(container)).toEqual([]);
  });

  it("says when the candidates table cannot be read", async () => {
    mockArtifacts();
    const items = api.fetchArtifactJsonPayload.getMockImplementation();
    api.fetchArtifactJsonPayload.mockImplementation(
      async (workspace: string, id: string) => {
        if (id === "cands-1") throw new Error("Candidates are gone.");
        return items?.(workspace, id);
      },
    );
    const { container } = mount({
      candidatesArtifactRef: artifact("cands-1"),
    });
    await settle(
      () =>
        container.querySelector("[data-live-tool-detail]")?.textContent ===
        "Candidates are gone.",
    );
    expect(
      section(container).querySelector("[data-live-tool-retry]"),
    ).not.toBeNull();
  });
});
