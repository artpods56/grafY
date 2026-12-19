// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  Credential,
  CredentialVerification,
  NodeSpec,
  Port,
  TableSchema,
} from "@/lib/api";

const tableApi = vi.hoisted(() => ({
  getArtifactTableSchema: vi.fn(),
  getArtifactTablePage: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/artifacts")>();
  return {
    ...actual,
    ...tableApi,
  };
});

import { PaneShell } from "../../artifacts/presentation/PaneShell";
import type { CellSecretInputSpec } from "../../cell-canvas/cell-contracts";
import { NodeConfigPane, type NodeConfigPaneProps } from "./NodeConfigPane";
import {
  formatPaneRunProgress,
  PaneRunStatusControl,
  type PaneRunStatusControlProps,
} from "./PaneRunStatusControl";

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

function buttonNamed(root: ParentNode, name: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find(
    (button) =>
      button.getAttribute("aria-label") === name ||
      button.textContent?.trim() === name,
  );
  if (!found) throw new Error(`No button named ${name}`);
  return found;
}

function click(element: Element) {
  React.act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  React.act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

// --- Fixtures ----------------------------------------------------------------

function port(overrides: Partial<Port> & Pick<Port, "name">): Port {
  return {
    accepted_shapes: ["one"],
    direction: "input",
    instance_plugs: false,
    kind: "artifact",
    required: false,
    shape: "one",
    variadic: false,
    ...overrides,
  };
}

const pages = port({
  name: "pages",
  title: "Pages",
  required: true,
  shape: "many",
  artifact_type: { id: "image.page", schema_version: 1 },
});
const glossary = port({
  name: "glossary",
  title: "Glossary",
  artifact_type: { id: "text.plain", schema_version: 2 },
});
const engine = port({
  name: "engine",
  title: "OCR engine",
  kind: "service",
  required: true,
});
const promptPort = port({
  name: "config.prompt",
  title: "Prompt",
  config_field: "prompt",
  artifact_type: { id: "text.plain", schema_version: 2 },
});
const transcript = port({
  name: "transcript",
  title: "Transcript",
  direction: "output",
  artifact_type: { id: "text.markdown", schema_version: 1 },
});

const spec: NodeSpec = {
  catalog_visible: true,
  config_input_ports: [promptPort],
  config_schema: {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        title: "Prompt",
        description: "What the model is told about the pages.",
      },
      max_pages: {
        type: "integer",
        title: "Max pages",
        minimum: 1,
        maximum: 500,
      },
      detect_layout: {
        type: "boolean",
        title: "Detect layout",
        default: true,
      },
    },
  },
  description: "Reads the text of scanned pages.",
  input_schema: {},
  inputs: [pages, glossary, engine, promptPort],
  operator_id: "ocr.transcribe",
  operator_version: 1,
  origin: "builtin",
  output_schema: {},
  outputs: [transcript],
  pack_slugs: [],
  plugin_slug: "builtin",
  role: "operator",
  runnable: true,
  task_slugs: [],
  title: "Transcribe pages",
};

const registry = {
  artifact_types: [
    { key: { id: "image.page", schema_version: 1 }, title: "Page image" },
    { key: { id: "text.plain", schema_version: 2 }, title: "Text value" },
    { key: { id: "text.markdown", schema_version: 1 }, title: "Markdown" },
  ],
};

const sharedKey: Credential = {
  id: "vault-key",
  provider_kind: "openai_compatible",
  label: "Team gateway",
  key_hint: "••••1234",
  usable: true,
  supports_verification: true,
  verification_status: "valid",
  verification_message: "Verified.",
  verification_hint: null,
  verified_at: "2026-09-01T10:00:00Z",
  created_at: "2026-09-01T10:00:00Z",
  updated_at: "2026-09-01T10:00:00Z",
  base_url: "https://gateway.example/v1",
};

const apiKey: CellSecretInputSpec = {
  name: "api_key",
  title: "API key",
  state: "configured",
  ready: true,
  revision: "graph:1",
  vault: {
    workspaceId: "workspace",
    canEditShared: true,
    canVerify: true,
    canManageShared: false,
    credentials: [sharedKey],
    provider: { kind: "openai_compatible", fields: [] },
    select: async () => {},
    verify: async (): Promise<CredentialVerification> => ({
      status: "valid",
      message: "Verified.",
      account_hint: null,
    }),
    refresh: async () => {},
    status: {
      node_id: "node",
      name: "api_key",
      configured: true,
      provider_kind: "openai_compatible",
      supports_verification: true,
      effective_source: "shared_credential",
      effective_credential_id: sharedKey.id,
      effective_credential_label: sharedKey.label,
      effective_verification_status: "valid",
      shared_binding_mode: "credential",
      shared_credential_id: sharedKey.id,
      shared_credential_label: sharedKey.label,
      shared_credential_missing: false,
      deployment_default_available: false,
    },
  },
};

function paneProps(
  overrides: Partial<NodeConfigPaneProps> = {},
): NodeConfigPaneProps {
  return {
    spec,
    title: "Transcribe pages",
    registry,
    config: { prompt: "Transcribe faithfully.", max_pages: 12 },
    canEdit: true,
    onConfigChange: () => {},
    inputSources: { pages: { kind: "step", title: "Split scan" } },
    outputStates: { transcript: { available: true, summary: "145 pages" } },
    runState: "fresh",
    canStartRun: true,
    canCancelRun: false,
    ...overrides,
  };
}

function inShell(props: NodeConfigPaneProps) {
  return (
    <PaneShell
      ariaLabel="Transcribe pages"
      headerLeading={<strong>Transcribe pages</strong>}
    >
      <NodeConfigPane {...props} />
    </PaneShell>
  );
}

// --- PaneRunStatusControl ----------------------------------------------------

function renderControl(props: Partial<PaneRunStatusControlProps>) {
  return renderToStaticMarkup(
    <PaneRunStatusControl
      state="fresh"
      canStartRun
      canCancelRun
      onRunNode={() => {}}
      onCancelRun={() => {}}
      {...props}
    />,
  );
}

describe("formatPaneRunProgress", () => {
  it("counts a run that reports a count, and words the rest", () => {
    expect(formatPaneRunProgress("running", { current: 12, total: 145 })).toBe(
      "Working 12/145",
    );
    expect(formatPaneRunProgress("running", { current: 3, total: null })).toBe(
      "Working 3",
    );
    expect(formatPaneRunProgress("running", null)).toBe("Running…");
    expect(formatPaneRunProgress("queued", null)).toBe("Queued");
    expect(formatPaneRunProgress("stale")).toBe("Out of date");
  });
});

describe("PaneRunStatusControl", () => {
  it("draws nothing while the result is current or the node never ran", () => {
    expect(renderControl({ state: "fresh" })).toBe("");
    expect(renderControl({ state: "idle" })).toBe("");
  });

  it("shows a live count and Stop while running", () => {
    const html = renderControl({
      state: "running",
      progress: { current: 12, total: 145, latestMessage: "Page 12" },
    });
    expect(html).toContain('data-pane-run-status="running"');
    expect(html).toContain("Working 12/145");
    expect(html).toContain('title="Page 12"');
    expect(html).toContain(">Stop<");
  });

  it("shows Queued, and no Stop when the run cannot be cancelled", () => {
    const html = renderControl({ state: "queued", canCancelRun: false });
    expect(html).toContain('data-pane-run-status="queued"');
    expect(html).toContain("Queued");
    expect(html).not.toContain(">Stop<");
  });

  it("offers Run once out of date, with the caller's label", () => {
    expect(renderControl({ state: "stale" })).toContain(">Run<");
    expect(renderControl({ state: "stale", runLabel: "Run step" })).toContain(
      ">Run step<",
    );
  });

  it("offers Retry after a failure", () => {
    expect(renderControl({ state: "failed" })).toContain(">Retry<");
  });

  it("disables Run when a run cannot start or nobody handles it", () => {
    const container = mount(
      <PaneRunStatusControl state="stale" canStartRun={false} canCancelRun />,
    );
    expect(buttonNamed(container, "Run").disabled).toBe(true);
    const unhandled = mount(
      <PaneRunStatusControl state="failed" canStartRun canCancelRun />,
    );
    expect(buttonNamed(unhandled, "Retry").disabled).toBe(true);
  });

  it("fires Run and Stop", () => {
    const onRunNode = vi.fn();
    const onCancelRun = vi.fn();
    const stale = mount(
      <PaneRunStatusControl
        state="stale"
        canStartRun
        canCancelRun={false}
        onRunNode={onRunNode}
      />,
    );
    click(buttonNamed(stale, "Run"));
    expect(onRunNode).toHaveBeenCalledTimes(1);
    const running = mount(
      <PaneRunStatusControl
        state="running"
        canStartRun
        canCancelRun
        onCancelRun={onCancelRun}
      />,
    );
    click(buttonNamed(running, "Stop"));
    expect(onCancelRun).toHaveBeenCalledTimes(1);
  });
});

// --- NodeConfigPane ----------------------------------------------------------

describe("NodeConfigPane in a PaneShell", () => {
  it("publishes the run control and Show on canvas into the pane header", () => {
    const onRunNode = vi.fn();
    const onShowOnCanvas = vi.fn();
    const container = mount(
      inShell(paneProps({ runState: "stale", onRunNode, onShowOnCanvas })),
    );
    const tools = container.querySelector(
      '[data-pane-slot="header-tools"]',
    ) as HTMLElement;
    expect(tools).not.toBeNull();
    click(buttonNamed(tools, "Run step"));
    click(buttonNamed(tools, "Show on canvas"));
    expect(onRunNode).toHaveBeenCalledTimes(1);
    expect(onShowOnCanvas).toHaveBeenCalledTimes(1);
    // Hosted, the body draws no second title row.
    expect(container.querySelector('[data-pane-slot="body"] h2')).toBeNull();
  });

  it("puts Retry in the header and the failure at the top of the body", () => {
    const container = mount(
      inShell(
        paneProps({
          runState: "failed",
          onRunNode: () => {},
          failureMessage: "The OCR engine refused the key.",
        }),
      ),
    );
    const tools = container.querySelector('[data-pane-slot="header-tools"]')!;
    expect(buttonNamed(tools, "Retry").disabled).toBe(false);
    const body = container.querySelector('[data-pane-slot="body"]')!;
    expect(body.textContent).toContain("The OCR engine refused the key.");
  });

  it("leaves the header quiet while the result is current", () => {
    const container = mount(inShell(paneProps({ runState: "fresh" })));
    expect(
      container.querySelector('[data-pane-slot="header-tools"]'),
    ).toBeNull();
  });
});

describe("NodeConfigPane on a decision step", () => {
  it("offers the queue in the pane header and in a standalone head", () => {
    const onOpenDecisionQueue = vi.fn();
    const hosted = mount(
      inShell(paneProps({ runState: "idle", onOpenDecisionQueue })),
    );
    click(buttonNamed(hosted, "Review decisions"));
    expect(onOpenDecisionQueue).toHaveBeenCalledTimes(1);
    // The pane header carries it, ahead of the run control.
    expect(hosted.querySelector("header")?.textContent).toContain(
      "Review decisions",
    );

    const alone = mount(
      <NodeConfigPane
        {...paneProps({ runState: "idle", onOpenDecisionQueue })}
      />,
    );
    const first = alone.querySelector("[data-node-config-pane] button");
    expect(first?.textContent).toContain("Review decisions");
  });

  it("stays quiet on a step that holds no decisions", () => {
    const container = mount(inShell(paneProps({ runState: "idle" })));
    expect(container.textContent).not.toContain("Review decisions");
  });
});

describe("NodeConfigPane on the decisions input Review manages", () => {
  const records = port({
    name: "records",
    title: "Records",
    required: true,
    artifact_type: { id: "table.data", schema_version: 1 },
  });
  const decisionsPort = port({
    name: "decisions",
    title: "Decisions",
    artifact_type: { id: "table.data", schema_version: 1 },
  });
  const applyDecisions: NodeSpec = {
    ...spec,
    config_input_ports: [],
    config_schema: { type: "object", properties: {} },
    inputs: [records, decisionsPort],
    outputs: [],
    operator_id: "table.apply_decisions",
    title: "Review decisions",
  };

  function decisionsRow(overrides: Partial<NodeConfigPaneProps> = {}) {
    const container = mount(
      <NodeConfigPane
        {...paneProps({
          spec: applyDecisions,
          title: "Review decisions",
          config: {},
          outputStates: {},
          inputSources: { records: { kind: "step", title: "Match places" } },
          ...overrides,
        })}
      />,
    );
    const row = container.querySelector('[data-input-port="decisions"]')!;
    const connection = row.querySelector("[data-input-connection]")!;
    return { row, connection };
  }

  it("says it is optional and created on the first save, never a warning", () => {
    const { row, connection } = decisionsRow();
    expect(row.textContent).toContain("Optional");
    expect(row.textContent).not.toContain("Required");
    expect(connection.getAttribute("data-input-connection")).toBe("none");
    expect(connection.textContent).toBe("Auto-created on first save");
    expect(connection.textContent).not.toContain("Not connected");
  });

  it("says Review manages the attached table, with a count when known", () => {
    const origin = {
      decisions: { kind: "origin", title: "decisions.csv" },
    } as const;
    const plain = decisionsRow({ inputSources: origin }).connection;
    expect(plain.getAttribute("data-input-connection")).toBe("origin");
    expect(plain.textContent).toBe("Auto-managedSaved in Review");
    expect(plain.textContent).not.toContain("Library file");

    const none = decisionsRow({ inputSources: origin, decisionsSavedCount: 0 });
    expect(none.connection.textContent).toBe("Auto-managedSaved in Review");
    const one = decisionsRow({ inputSources: origin, decisionsSavedCount: 1 });
    expect(one.connection.textContent).toBe("Auto-managed1 decision saved");
    const many = decisionsRow({
      inputSources: origin,
      decisionsSavedCount: 12,
    });
    expect(many.connection.textContent).toBe("Auto-managed12 decisions saved");
  });

  it("names a step or card a person wired in by hand", () => {
    const fromStep = decisionsRow({
      inputSources: { decisions: { kind: "step", title: "Gold rows" } },
    });
    expect(fromStep.connection.textContent).toBe("From stepGold rows");
    const fromCard = decisionsRow({
      inputSources: { decisions: { kind: "card", title: "Gold table" } },
    });
    expect(fromCard.connection.textContent).toBe("From cardGold table");
  });

  it("leaves a decisions port on another step as it was", () => {
    const html = renderToStaticMarkup(
      <NodeConfigPane
        {...paneProps({
          spec: { ...applyDecisions, operator_id: "table.concat" },
          inputSources: {},
        })}
      />,
    );
    expect(html).toContain("Not connected");
    expect(html).not.toContain("Auto-created on first save");
    expect(html).not.toContain("Optional");
  });
});

describe("NodeConfigPane outside a pane", () => {
  it("heads the document with the title and the run control", () => {
    const html = renderToStaticMarkup(
      <NodeConfigPane
        {...paneProps({ runState: "stale", onRunNode: () => {} })}
      />,
    );
    expect(html).toContain("<h2");
    expect(html).toContain("Transcribe pages");
    expect(html).toContain(">Run step<");
  });
});

describe("NodeConfigPane sections", () => {
  it("lists inputs with catalog type labels and their sources", () => {
    const html = renderToStaticMarkup(<NodeConfigPane {...paneProps()} />);
    expect(html).toContain('data-config-section="inputs"');
    expect(html).toContain("List of Page image");
    expect(html).toContain("Text value · v2");
    // The full identity stays in the tooltip, never as the caption.
    expect(html).toContain('title="image.page@1"');
    expect(html).toContain("Split scan");
    expect(html).toContain("Not connected");
    // A config port is a setting, not an input row.
    expect(html).not.toContain('data-input-port="config.prompt"');
  });

  it("opens a connected input beside the config", () => {
    const onOpenInputBeside = vi.fn();
    const container = mount(
      <NodeConfigPane {...paneProps({ onOpenInputBeside })} />,
    );
    const row = container.querySelector('[data-input-port="pages"]')!;
    click(buttonNamed(row, "Open beside, Pages"));
    expect(onOpenInputBeside).toHaveBeenCalledWith("pages");
    // An unconnected input has nothing to open.
    const unconnected = container.querySelector(
      '[data-input-port="glossary"]',
    )!;
    expect(unconnected.querySelector("button")).toBeNull();
  });

  it("prompts for an engine on an unconnected service input", () => {
    const onPickServiceEngine = vi.fn();
    const container = mount(
      <NodeConfigPane
        {...paneProps({
          servicePortPrompts: {
            engine: { mode: "pick", label: "Choose engine" },
          },
          onPickServiceEngine,
        })}
      />,
    );
    const row = container.querySelector('[data-input-port="engine"]')!;
    click(buttonNamed(row, "Choose engine"));
    expect(onPickServiceEngine).toHaveBeenCalledWith("engine");
  });

  it("shows Credentials only when the node has a key", () => {
    expect(
      renderToStaticMarkup(<NodeConfigPane {...paneProps()} />),
    ).not.toContain('data-config-section="credentials"');
    const html = renderToStaticMarkup(
      <NodeConfigPane {...paneProps({ vaultCredentials: [apiKey] })} />,
    );
    expect(html).toContain('data-config-section="credentials"');
    expect(html).toContain("Team gateway");
  });

  it("edits settings through onConfigChange", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane {...paneProps({ onConfigChange })} />,
    );
    const prompt = container.querySelector(
      '[data-config-field="prompt"] input',
    ) as HTMLInputElement;
    expect(prompt.value).toBe("Transcribe faithfully.");
    type(prompt, "Keep the line breaks.");
    expect(onConfigChange).toHaveBeenLastCalledWith(
      "prompt",
      "Keep the line breaks.",
    );

    const maxPages = container.querySelector(
      '[data-config-field="max_pages"] input',
    ) as HTMLInputElement;
    type(maxPages, "40");
    expect(onConfigChange).toHaveBeenLastCalledWith("max_pages", 40);
    // A half-typed number stays on screen and commits nothing.
    onConfigChange.mockClear();
    type(maxPages, "4x");
    expect(onConfigChange).not.toHaveBeenCalled();
    expect(maxPages.value).toBe("4x");

    const layout = container.querySelector(
      '[data-config-field="detect_layout"] [role="switch"]',
    )!;
    click(layout);
    expect(onConfigChange).toHaveBeenLastCalledWith("detect_layout", false);
  });

  it("keeps keys typed into a setting away from the workbench", () => {
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    try {
      const container = mount(<NodeConfigPane {...paneProps()} />);
      const prompt = container.querySelector(
        '[data-config-field="prompt"] input',
      )!;
      for (const key of ["Delete", "f", " "]) {
        prompt.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
      }
      expect(onWindowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", onWindowKey);
    }
  });

  it("is read-only without edit rights", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane {...paneProps({ canEdit: false, onConfigChange })} />,
    );
    expect(
      container
        .querySelector("[data-node-config-pane]")
        ?.getAttribute("data-node-config-readonly"),
    ).toBe("true");
    const prompt = container.querySelector(
      '[data-config-field="prompt"] input',
    ) as HTMLInputElement;
    expect(prompt.readOnly).toBe(true);
    const layout = container.querySelector(
      '[data-config-field="detect_layout"] [role="switch"]',
    )!;
    expect(
      layout.getAttribute("aria-disabled") ??
        layout.hasAttribute("data-disabled"),
    ).toBeTruthy();
    click(layout);
    expect(onConfigChange).not.toHaveBeenCalled();
  });

  it("marks a setting its config port drives and locks it", () => {
    const container = mount(
      <NodeConfigPane
        {...paneProps({
          connectedConfigPorts: {
            "config.prompt": {
              connected: true,
              artifactTypeKey: "text.plain@2",
            },
          },
        })}
      />,
    );
    const row = container.querySelector('[data-config-field="prompt"]')!;
    expect(row.textContent).toContain("Driven by input port");
    expect((row.querySelector("input") as HTMLInputElement).readOnly).toBe(
      true,
    );
  });

  it("lists outputs and opens one beside the config", () => {
    const onOpenOutputBeside = vi.fn();
    const container = mount(
      <NodeConfigPane {...paneProps({ onOpenOutputBeside })} />,
    );
    const row = container.querySelector('[data-output-port="transcript"]')!;
    expect(row.textContent).toContain("Markdown");
    expect(row.textContent).toContain("145 pages");
    click(buttonNamed(row, "Open beside, Transcript"));
    expect(onOpenOutputBeside).toHaveBeenCalledWith("transcript");
  });

  it("renders declarative column pickers and 1-click Auto-fill on table.apply_decisions", async () => {
    const schema: TableSchema = {
      columns: [
        { id: "seat_id", title: "Seat ID", value_type: "text" },
        { id: "seat_name", title: "Seat name", value_type: "text" },
        { id: "decided_lon", title: "Longitude", value_type: "number" },
        { id: "decided_lat", title: "Latitude", value_type: "number" },
      ],
      total_rows: 145,
    };
    tableApi.getArtifactTableSchema.mockResolvedValue(schema);
    tableApi.getArtifactTablePage.mockResolvedValue({
      rows: [{ seat_id: { display: "1" } }, { seat_id: { display: "2" } }],
    });
    const onConfigChange = vi.fn();
    const onConfigPatch = vi.fn();
    const decisionSpec: NodeSpec = {
      ...spec,
      operator_id: "table.apply_decisions",
      title: "Review decisions",
      inputs: [
        port({
          name: "items",
          title: "Items",
          required: true,
          artifact_type: { id: "table.data", schema_version: 1 },
        }),
      ],
      outputs: [],
      config_schema: {
        type: "object",
        properties: {
          key_column: {
            type: "string",
            title: "Key column",
            "x-grafy-column-from-port": { port: "items" },
          },
          ignored_item_columns: {
            type: "array",
            title: "Ignored columns",
            items: { type: "string" },
            "x-grafy-column-from-port": { port: "items" },
          },
          label_column: {
            anyOf: [{ type: "string" }, { type: "null" }],
            title: "Label column",
            "x-grafy-column-from-port": { port: "items" },
          },
          lon_column: {
            anyOf: [{ type: "string" }, { type: "null" }],
            title: "Longitude column",
            "x-grafy-column-from-port": {
              port: "items",
              valueTypes: ["number", "integer", "decimal"],
            },
          },
          lat_column: {
            anyOf: [{ type: "string" }, { type: "null" }],
            title: "Latitude column",
            "x-grafy-column-from-port": {
              port: "items",
              valueTypes: ["number", "integer", "decimal"],
            },
          },
        },
      },
    };
    const container = mount(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <NodeConfigPane
          {...paneProps({
            spec: decisionSpec,
            title: "Review decisions",
            config: { key_column: "" },
            onConfigChange,
            onConfigPatch,
            portTableSources: {
              items: {
                kind: "origin",
                artifactId: "tbl-1",
                sourceLabel: "Matched places",
              },
            },
            tableColumnScope: {
              workspaceId: "ws-1",
              projectId: "proj-1",
              graphId: "graph-1",
              refreshToken: 0,
            },
          })}
        />
      </SWRConfig>,
    );

    await React.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(tableApi.getArtifactTableSchema).toHaveBeenCalledWith(
      "ws-1",
      "tbl-1",
    );
    const keyRow = container.querySelector('[data-config-field="key_column"]')!;
    expect(keyRow.querySelector('[role="combobox"]')).not.toBeNull();

    const ignored = container.querySelector(
      '[data-config-field="ignored_item_columns"]',
    )!;
    expect(ignored.querySelector('[role="combobox"]')).not.toBeNull();
    expect(tableApi.getArtifactTablePage).toHaveBeenCalledTimes(1);
    const autoFillButton = container.querySelector<HTMLButtonElement>(
      "[data-decision-auto-fill]",
    );
    expect(autoFillButton).not.toBeNull();
    click(autoFillButton!);
    expect(onConfigPatch).toHaveBeenCalledExactlyOnceWith({
      key_column: "seat_id",
      lon_column: "decided_lon",
      lat_column: "decided_lat",
      label_column: "seat_name",
    });
  });
});
