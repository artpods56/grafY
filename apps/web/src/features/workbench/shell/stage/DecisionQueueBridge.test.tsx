// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import type { GraphCommand } from "../../authoring/graph-document";
import { createWorkflowNodeData } from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import type {
  GeoMapCandidatePin,
  GeoMapEditOverlay,
} from "../../artifacts/geo-map/edit-overlay";

import { DecisionQueueBridge, withLiveLookupPins } from "./DecisionQueueBridge";
import type { PaneLiveToolGraph } from "../../artifacts/presentation/types";
import type { PaneSourceOption } from "./PaneSourcePicker";
import type { StageView } from "./stage-types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({
  fetchArtifactJsonPayload: vi.fn(),
  createArtifact: vi.fn(),
  callNodeTool: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    fetchArtifactJsonPayload: api.fetchArtifactJsonPayload,
    createArtifact: api.createArtifact,
    callNodeTool: api.callNodeTool,
  };
});

const rowA = { seat_id: "a", name: "Alpha", longitude: 1, latitude: 2 };
const rowB = { seat_id: "b", name: "Beta", longitude: 3, latitude: 4 };

const itemsPayload = {
  columns: [
    { id: "seat_id", title: "Seat", value_type: "text" },
    { id: "name", title: "Name", value_type: "text" },
    { id: "longitude", title: "Longitude", value_type: "number" },
    { id: "latitude", title: "Latitude", value_type: "number" },
  ],
  rows: [rowA, rowB],
};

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

/** The queue alone: one pane and its coordinator, the view `openDecisionQueue` writes. */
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

/** The items table, plus an empty decisions table under any other id. */
function mockArtifacts() {
  api.fetchArtifactJsonPayload.mockImplementation(
    async (_workspace: string, id: string) => {
      if (id === "items-1") return itemsPayload;
      return {
        columns: [
          { id: "record_key", title: "Record", value_type: "text" },
          { id: "status", title: "Status", value_type: "text" },
        ],
        rows: [],
      };
    },
  );
  api.createArtifact.mockImplementation(
    async (_workspace: string, body: Record<string, unknown>) => ({
      artifact_id: "dec-new",
      artifact_type: body.artifact_type,
      schema_version: body.schema_version,
      content_hash: "hashed",
      created_at: "2026-12-09T00:00:00.000Z",
      derived_from_artifact_id: null,
    }),
  );
}

const roots: Root[] = [];

interface MountOptions {
  readonly itemsArtifactRef?: ArtifactRef | null;
  readonly nodeConfig?: Readonly<Record<string, unknown>>;
  readonly decisionsOrigin?: {
    id: string;
    artifactRef: ArtifactRef | null;
  } | null;
  readonly canEdit?: boolean;
  readonly liveGraph?: PaneLiveToolGraph;
  readonly companionMapSource?: import("./stage-types").PaneSource | null;
  readonly hasOpenMapPane?: boolean;
}

function mount(options: MountOptions = {}) {
  const commitCommands = vi.fn(async (_commands: GraphCommand[]) => {});
  const onOpenNodeSettings = vi.fn();
  const onBack = vi.fn();
  const onSplitPane = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => {
    root.render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <DecisionQueueBridge
          stageView={queueView()}
          compact={false}
          workspaceId="ws"
          nodeId="step-1"
          nodeTitle="Review seats"
          nodeConfig={options.nodeConfig ?? CONFIG}
          itemsArtifactRef={
            options.itemsArtifactRef === undefined
              ? artifact("items-1")
              : options.itemsArtifactRef
          }
          decisionsOrigin={options.decisionsOrigin ?? null}
          canEdit
          actorName="Ada"
          commitCommands={commitCommands}
          options={OPTIONS}
          onBack={onBack}
          onOpenNodeSettings={onOpenNodeSettings}
          companionMapSource={options.companionMapSource}
          hasOpenMapPane={options.hasOpenMapPane}
          liveGraph={options.liveGraph}
          onToggleMaximize={() => undefined}
          onActivatePane={() => undefined}
          onResizeSplit={() => undefined}
          onSplitPane={onSplitPane}
          onClosePane={() => undefined}
          onSetSource={() => undefined}
        />
      </SWRConfig>,
    );
  });
  const canEdit = options.canEdit ?? true;
  return {
    container,
    commitCommands,
    onOpenNodeSettings,
    onBack,
    onSplitPane,
    canEdit,
  };
}

async function settle(ready: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (ready()) return;
    await flush();
  }
  throw new Error("the queue never settled");
}

/** One macrotask, with React's effects and the mock's promise chain inside it. */
function flush(): Promise<void> {
  return React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }) as unknown as Promise<void>;
}

function text(container: ParentNode): string {
  return container.textContent ?? "";
}

function pager(container: ParentNode): string {
  return (
    container.querySelector("[data-decision-pager]")?.textContent?.trim() ?? ""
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

/** The queue's list, in order. */
/** The graph commands one Save sent. */
function committed(
  commitCommands: ReturnType<typeof vi.fn>,
): readonly { kind: string; origin_id?: string }[] {
  const call = commitCommands.mock.calls[0];
  if (!call) throw new Error("save sent no commands");
  return call[0] as readonly { kind: string; origin_id?: string }[];
}

function rows(container: ParentNode): Element[] {
  return [...container.querySelectorAll("[data-decision-key]")];
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    React.act(() => root.unmount());
  }
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe("DecisionQueueBridge", () => {
  it("draws the header and the queue over the Stage", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => text(container).includes("Alpha"));

    expect(
      container.querySelector("[data-decision-queue-header]"),
    ).not.toBeNull();
    expect(
      container.querySelector("[data-decision-queue-pane]"),
    ).not.toBeNull();
    // The Stage names the flow. The step names the pane.
    expect(
      container.querySelector('section[aria-label="Review decisions"]'),
    ).not.toBeNull();
    expect(text(container)).toContain("Review seats");
    expect(pager(container)).toBe("1 of 2");
    expect(rows(container)).toHaveLength(2);
  });

  it("pages the queue with J and K", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => text(container).includes("Beta"));

    // Auto-select lands on the first pending item immediately.
    expect(pager(container)).toBe("1 of 2");

    await press(window, { key: "j" });
    expect(pager(container)).toBe("2 of 2");

    // K walks back, and the first item has nowhere further back to go.
    await press(window, { key: "k" });
    expect(pager(container)).toBe("1 of 2");
    await press(window, { key: "k" });
    expect(pager(container)).toBe("1 of 2");
  });

  it("takes the item a person clicks in the list", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => text(container).includes("Beta"));

    const second = rows(container)[1];
    await React.act(async () => {
      second?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(pager(container)).toBe("2 of 2");
    expect(
      container
        .querySelector("[data-decision-detail]")
        ?.getAttribute("data-decision-detail"),
    ).toBe("b");
  });

  it("approves the item in hand with X and moves to the next", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => text(container).includes("Alpha"));

    await press(window, { key: "x" });

    // The approved row leaves the Pending filter; the next one is in hand.
    expect(rows(container)).toHaveLength(1);
    expect(pager(container)).toBe("1 of 1");
    expect(
      container.querySelector("[data-decision-dirty]")?.textContent,
    ).toContain("1 unsaved");
  });

  it("saves every unsaved decision on ⌘S, even from a field", async () => {
    mockArtifacts();
    const { container, commitCommands } = mount();
    await settle(() => text(container).includes("Alpha"));

    await press(window, { key: "x" });
    expect(
      container.querySelector("[data-decision-dirty]")?.textContent,
    ).toContain("1 unsaved");

    // The person is typing the note when they press it.
    const note = container.querySelector("textarea");
    expect(note).toBeInstanceOf(HTMLTextAreaElement);
    await press(note ?? window, { key: "s", metaKey: true });
    // Save writes an artifact, then commits the origin: wait for the commit.
    await settle(() => commitCommands.mock.calls.length > 0);

    expect(api.createArtifact).toHaveBeenCalledTimes(1);
    const body = api.createArtifact.mock.calls[0]?.[1] as {
      artifact_type: string;
      payload: { rows: readonly Record<string, unknown>[] };
    };
    expect(body.artifact_type).toBe("table.data");
    expect(body.payload.rows[0]).toMatchObject({ record_key: "a" });
    const commands = committed(commitCommands);
    expect(commands.map((command) => command.kind)).toEqual(["add_origin"]);
    expect(container.querySelector("[data-decision-dirty]")).toBeNull();
  });

  it("retargets an existing decisions origin instead of adding a second", async () => {
    mockArtifacts();
    const { container, commitCommands } = mount({
      // The step already has a decisions origin, so Save retargets it.
      decisionsOrigin: { id: "origin-1", artifactRef: artifact("dec-1") },
    });
    await settle(() => text(container).includes("Alpha"));

    await press(window, { key: "x" });
    await press(window, { key: "s", metaKey: true });
    await settle(() => commitCommands.mock.calls.length > 0);

    const commands = committed(commitCommands);
    expect(commands.map((command) => command.kind)).toEqual(["update_origin"]);
    expect(commands[0]).toMatchObject({
      kind: "update_origin",
      origin_id: "origin-1",
    });
  });

  it("leaves ⌘S alone when nothing is unsaved", async () => {
    mockArtifacts();
    const { container, commitCommands } = mount();
    await settle(() => text(container).includes("Alpha"));

    await press(window, { key: "s", metaKey: true });
    await flush();
    await flush();
    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(commitCommands).not.toHaveBeenCalled();
  });

  it("hands V, M and P to the map's tools", async () => {
    mockArtifacts();
    const { container } = mount();
    await settle(() => text(container).includes("Alpha"));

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
    // The list is not drawn over the notice.
    expect(container.querySelector("[data-decision-key]")).toBeNull();

    await click(container, "Open step settings");
    expect(onOpenNodeSettings).toHaveBeenCalledTimes(1);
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
    await settle(() => text(container).includes("Alpha"));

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
    await settle(() => text(container).includes("Alpha"));
    expect(container.querySelector("[data-decision-open-map]")).toBeNull();
  });

  it("says what is missing when the key column is unset", async () => {
    mockArtifacts();
    const { container } = mount({ nodeConfig: {} });
    await settle(() => text(container).includes("needs a key column"));
    expect(await click(container, "Open step settings")).toBeUndefined();
  });
});

// --- a place-name lookup run on the record in hand -----------------------------

const lookupStep = {
  id: "step-lookup",
  position: { x: 0, y: 0 },
  data: createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: "geo.names_lookup",
      title: "Place-name lookup",
      config_schema: {
        type: "object",
        properties: {
          lon: { type: "number" },
          lat: { type: "number" },
          radius_km: { type: "number" },
        },
      },
      inputs: [
        artifactPortFixture({
          name: "query",
          direction: "input",
          required: true,
          artifact_type: { id: "scalar.text", schema_version: 1 },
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
  graphId: "graph",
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

/** What the lookup answers with: two places, one of them unusable. */
const lookupPayload = {
  columns: [
    { id: "geoname_id", title: "id", value_type: "text" },
    { id: "name", title: "Name", value_type: "text" },
    { id: "lon", title: "Longitude", value_type: "number" },
    { id: "lat", title: "Latitude", value_type: "number" },
    { id: "distance_km", title: "Distance", value_type: "number" },
  ],
  rows: [
    {
      geoname_id: "g1",
      name: "Mahilow",
      lon: 30.33,
      lat: 53.9,
      distance_km: 12,
    },
    // A row the map cannot place is dropped, not drawn at (0, 0).
    { geoname_id: "g2", name: "Nowhere", lon: null, lat: null },
    { geoname_id: "g3", name: "Babruysk", lon: 29.68, lat: 53.14 },
  ],
};

function mockLookup() {
  mockArtifacts();
  api.fetchArtifactJsonPayload.mockImplementation(
    async (_workspace: string, id: string) => {
      if (id === "items-1") return itemsPayload;
      if (id === "lookup-1") return lookupPayload;
      return { columns: [], rows: [] };
    },
  );
  api.callNodeTool.mockResolvedValue({
    fingerprint: "fp-lookup",
    outputs: { matches: artifact("lookup-1") },
  });
}

/** The one lookup step is a header button named after it, not a menu. */
async function runLookup(container: ParentNode, nodeId: string): Promise<void> {
  const item = container.querySelector<HTMLElement>(
    `[data-live-tool-node='${nodeId}']`,
  );
  if (!item) throw new Error(`the header offers no ${nodeId}`);
  await React.act(async () => {
    item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("DecisionQueueBridge lookup", () => {
  it("offers no lookup when the active filter has no record in hand", async () => {
    mockLookup();
    const { container } = mount({ liveGraph });
    await settle(() => text(container).includes("Alpha"));
    // Auto-select lands on Alpha immediately, so the lookup is ready on
    // arrival, named after its step.
    const offered = container.querySelector("[data-live-tool-menu]");
    expect(offered?.textContent).toContain("Place-name lookup");
    expect(offered?.getAttribute("title")).toContain("Search nearby");

    // Switching to an empty filter clears the selection and hides the lookup.
    const verifiedChip = container.querySelector<HTMLButtonElement>(
      "[data-decision-filter='verified']",
    );
    await React.act(async () => {
      verifiedChip?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.querySelector("[data-live-tool-menu]")).toBeNull();
  });

  it("runs the lookup the record's words allow", async () => {
    mockLookup();
    const { container } = mount({ liveGraph });
    await settle(() => text(container).includes("Alpha"));

    await runLookup(container, "step-lookup");

    expect(api.callNodeTool).toHaveBeenCalledOnce();
    const [workspace, project, graph, nodeId, body] =
      api.callNodeTool.mock.calls[0] ?? [];
    expect([workspace, project, graph, nodeId]).toEqual([
      "ws",
      "project",
      "graph",
      "step-lookup",
    ]);
    // The record's own name goes out as a temporary `scalar.text@1` argument.
    expect(api.createArtifact).toHaveBeenCalledWith(
      "ws",
      expect.objectContaining({
        artifact_type: "scalar.text",
        payload: { value: "Alpha" },
      }),
      expect.any(AbortSignal),
    );
    expect(body).toMatchObject({
      arguments: [{ to_port: "query", value: { artifact_id: "dec-new" } }],
      config_overrides: { lon: 1, lat: 2 },
    });
    // No radius rides along: the queue draws no ring, and the step keeps its
    // own configured distance.
    expect(body?.config_overrides).not.toHaveProperty("radius_km");
  });

  it("shows what it found and uses the first match as the pin", async () => {
    mockLookup();
    const { container } = mount({ liveGraph });
    await settle(() => text(container).includes("Alpha"));
    await runLookup(container, "step-lookup");

    await settle(() =>
      Boolean(container.querySelector("[data-live-tool-bar='preview']")),
    );
    const bar = container.querySelector("[data-live-tool-bar='preview']");
    // The unplaceable row is gone: two candidates, not three.
    expect(bar?.textContent).toContain("Found 2 lookup candidates");

    await click(container, "Use first match");
    // A pin is a decision: the record is now unsaved, and the preview is over.
    expect(
      container.querySelector("[data-decision-dirty]")?.textContent,
    ).toContain("1 unsaved");
    expect(container.querySelector("[data-live-tool-bar]")).toBeNull();
  });

  it("opens the lookup's own artifact in a pane beside", async () => {
    mockLookup();
    const { container, onSplitPane } = mount({ liveGraph });
    await settle(() => text(container).includes("Alpha"));
    await runLookup(container, "step-lookup");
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

  it("takes a live pin as a hand move, not as a picked candidate", () => {
    const moved: number[] = [];
    const picked: string[] = [];
    const next = withLiveLookupPins(
      overlay({ onPickCandidate: (id) => picked.push(id) }),
      [pin],
      (entry) => moved.push(entry.lon, entry.lat),
    );
    next.onPickCandidate?.("live:g1");
    expect(moved).toEqual([30.33, 53.9]);
    expect(picked).toEqual([]);
  });

  it("hands back the same overlay while the lookup found nothing", () => {
    const base = overlay();
    expect(withLiveLookupPins(base, [], () => undefined)).toBe(base);
  });
});
