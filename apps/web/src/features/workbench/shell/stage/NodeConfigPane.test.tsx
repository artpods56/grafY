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

// --- Object-list fields (table.filter@1, table.aggregate@1) -------------------

const FILTER_OPERATOR_LABELS: Record<string, string> = {
  eq: "Equals",
  neq: "Does not equal",
  in: "Is in list",
  not_in: "Is not in list",
  contains: "Contains",
  not_contains: "Does not contain",
  starts_with: "Starts with",
  ends_with: "Ends with",
  is_empty: "Is empty",
  is_not_empty: "Is not empty",
  gt: "Greater than",
  gte: "Greater or equal",
  lt: "Less than",
  lte: "Less or equal",
};

const SINGLE_VALUE_OPERATORS = [
  "eq",
  "neq",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
  "gt",
  "gte",
  "lt",
  "lte",
];
const LIST_VALUE_OPERATORS = ["in", "not_in"];
const CASE_INSENSITIVE_OPERATORS = [
  "eq",
  "neq",
  "in",
  "not_in",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
];

/** The `table.filter@1` config schema, as the Python model emits it. */
const filterSpec: NodeSpec = {
  ...spec,
  operator_id: "table.filter",
  title: "Filter rows",
  inputs: [
    port({
      name: "table",
      title: "Table",
      required: true,
      artifact_type: { id: "table.data", schema_version: 1 },
    }),
  ],
  outputs: [],
  config_input_ports: [],
  config_schema: {
    type: "object",
    properties: {
      match: {
        type: "string",
        title: "Match mode",
        enum: ["all", "any"],
        default: "all",
        "x-grafy-widget": "segmented",
        "x-grafy-enum-labels": {
          all: "All conditions (AND)",
          any: "Any condition (OR)",
        },
      },
      conditions: {
        type: "array",
        title: "Conditions",
        minItems: 1,
        maxItems: 64,
        items: {
          type: "object",
          title: "Condition",
          properties: {
            column: {
              type: "string",
              title: "Column",
              "x-grafy-column-from-port": { port: "table" },
            },
            operator: {
              type: "string",
              title: "Operator",
              enum: Object.keys(FILTER_OPERATOR_LABELS),
              "x-grafy-enum-labels": FILTER_OPERATOR_LABELS,
            },
            value: {
              anyOf: [{ type: "string" }, { type: "null" }],
              title: "Value",
              default: null,
              "x-grafy-visible-when": {
                field: "operator",
                in: SINGLE_VALUE_OPERATORS,
              },
            },
            values: {
              type: "array",
              title: "Values",
              items: { type: "string" },
              default: [],
              maxItems: 500,
              "x-grafy-visible-when": {
                field: "operator",
                in: LIST_VALUE_OPERATORS,
              },
            },
            case_insensitive: {
              type: "boolean",
              title: "Case insensitive",
              default: false,
              "x-grafy-widget": "switch",
              "x-grafy-visible-when": {
                field: "operator",
                in: CASE_INSENSITIVE_OPERATORS,
              },
            },
            strict_text: {
              type: "boolean",
              title: "Strict text matching",
              default: false,
              "x-grafy-widget": "switch",
              "x-grafy-visible-when": {
                field: "operator",
                in: ["eq", "neq", "in", "not_in"],
              },
            },
          },
          required: ["column", "operator"],
        },
      },
    },
  },
};

const AGGREGATION_OPERATION_LABELS: Record<string, string> = {
  count: "Count rows",
  count_non_empty: "Count non-empty",
  distinct_count: "Distinct count",
  sum: "Sum",
  mean: "Mean",
  min: "Minimum",
  max: "Maximum",
  first: "First value",
};

/** The `table.aggregate@1` config schema, as the Python model emits it. */
const aggregateSpec: NodeSpec = {
  ...spec,
  operator_id: "table.aggregate",
  title: "Group and aggregate",
  inputs: [
    port({
      name: "table",
      title: "Table",
      required: true,
      artifact_type: { id: "table.data", schema_version: 1 },
    }),
  ],
  outputs: [],
  config_input_ports: [],
  config_schema: {
    type: "object",
    properties: {
      group_by: {
        type: "array",
        title: "Group by columns",
        items: { type: "string" },
        default: [],
        maxItems: 32,
        "x-grafy-column-from-port": { port: "table" },
      },
      aggregations: {
        type: "array",
        title: "Aggregations",
        minItems: 1,
        maxItems: 64,
        items: {
          type: "object",
          title: "Aggregation",
          properties: {
            operation: {
              type: "string",
              title: "Operation",
              enum: Object.keys(AGGREGATION_OPERATION_LABELS),
              "x-grafy-enum-labels": AGGREGATION_OPERATION_LABELS,
            },
            column: {
              anyOf: [{ type: "string" }, { type: "null" }],
              title: "Column",
              default: null,
              "x-grafy-column-from-port": { port: "table" },
              "x-grafy-visible-when": {
                field: "operation",
                neq: "count",
              },
            },
            output_column: {
              type: "string",
              title: "Output column ID",
            },
            output_title: {
              anyOf: [{ type: "string" }, { type: "null" }],
              title: "Output column title",
              default: null,
            },
          },
          required: ["operation", "output_column"],
        },
      },
    },
  },
};

/** The expanded `table.join@1` config schema, including composite keys. */
const joinSpec: NodeSpec = {
  ...spec,
  operator_id: "table.join",
  title: "Join tables",
  inputs: [
    port({
      name: "left",
      title: "Left table",
      required: true,
      artifact_type: { id: "table.data", schema_version: 1 },
    }),
    port({
      name: "right",
      title: "Right table",
      required: false,
      artifact_type: { id: "table.data", schema_version: 1 },
    }),
    port({
      name: "scans",
      title: "Scans",
      required: false,
      shape: "many",
      accepted_shapes: ["many"],
      artifact_type: { id: "image.page", schema_version: 1 },
    }),
  ],
  outputs: [],
  config_input_ports: [],
  config_schema: {
    type: "object",
    properties: {
      how: {
        type: "string",
        title: "Join type",
        enum: ["left", "attach_lineage", "links_only"],
        default: "left",
        "x-grafy-enum-labels": {
          left: "Left",
          attach_lineage: "Attach lineage",
          links_only: "Links only",
        },
      },
      keys: {
        type: "array",
        title: "Key pairs",
        default: [],
        maxItems: 16,
        items: {
          type: "object",
          title: "Key pair",
          properties: {
            left: {
              type: "string",
              title: "Left key column",
              "x-grafy-column-from-port": { port: "left" },
            },
            right: {
              type: "string",
              title: "Right key column",
              "x-grafy-column-from-port": {
                port: "right",
                alternate: {
                  port: "scans",
                  columns: [
                    {
                      id: "position",
                      title: "Position",
                      value_type: "integer",
                    },
                    {
                      id: "filename",
                      title: "Filename",
                      value_type: "text",
                    },
                  ],
                },
              },
            },
          },
          required: ["left", "right"],
        },
      },
    },
  },
};

function filterPaneProps(
  overrides: Partial<NodeConfigPaneProps> = {},
): NodeConfigPaneProps {
  return paneProps({
    spec: filterSpec,
    title: "Filter rows",
    config: {
      match: "all",
      conditions: [
        {
          column: "seat_name",
          operator: "eq",
          value: "Alice",
          values: [],
          case_insensitive: false,
        },
      ],
    },
    inputSources: { table: { kind: "step", title: "Match places" } },
    outputStates: {},
    ...overrides,
  });
}

describe("NodeConfigPane object-list: table.filter@1 conditions", () => {
  it("renders each condition as a card with nested native controls, never JsonControl", () => {
    const html = renderToStaticMarkup(
      <NodeConfigPane {...filterPaneProps()} />,
    );
    // The object-list field and its item card are drawn.
    expect(html).toContain('data-config-field="conditions"');
    expect(html).toContain('data-config-item="conditions.0"');
    expect(html).toContain("Condition 1");
    // Nested fields carry path-based markers.
    expect(html).toContain('data-config-field="conditions.0.column"');
    expect(html).toContain('data-config-field="conditions.0.operator"');
    // The column picker is a combobox, not a raw JSON textarea.
    expect(html).toContain('role="combobox"');
    // No JsonControl fallback: no mono JSON textarea for the conditions field.
    const conditionsField = html.slice(
      html.indexOf('data-config-field="conditions"'),
    );
    expect(conditionsField).not.toContain("Not valid JSON");
  });

  it("evaluates sibling visibleWhen: value shown for eq, values hidden", () => {
    const container = mount(<NodeConfigPane {...filterPaneProps()} />);
    const item = container.querySelector('[data-config-item="conditions.0"]')!;
    // operator=eq: value is visible, values is hidden, case_insensitive shown.
    expect(
      item.querySelector('[data-config-field="conditions.0.value"]'),
    ).not.toBeNull();
    expect(
      item.querySelector('[data-config-field="conditions.0.values"]'),
    ).toBeNull();
    expect(
      item.querySelector('[data-config-field="conditions.0.case_insensitive"]'),
    ).not.toBeNull();
  });

  it("toggles value/values/case_insensitive when the operator changes", () => {
    // Switch operator to "in": value hides, values shows.
    const nextConditions = [
      {
        column: "seat_name",
        operator: "in",
        value: null,
        values: ["Alice"],
        case_insensitive: true,
      },
    ];
    const withIn = mount(
      <NodeConfigPane
        {...filterPaneProps({
          config: { match: "all", conditions: nextConditions },
        })}
      />,
    );
    const item = withIn.querySelector('[data-config-item="conditions.0"]')!;
    expect(
      item.querySelector('[data-config-field="conditions.0.value"]'),
    ).toBeNull();
    expect(
      item.querySelector('[data-config-field="conditions.0.values"]'),
    ).not.toBeNull();
    expect(
      item.querySelector('[data-config-field="conditions.0.case_insensitive"]'),
    ).not.toBeNull();

    // Switch operator to "is_empty": both value and values and case_insensitive hide.
    const withEmpty = mount(
      <NodeConfigPane
        {...filterPaneProps({
          config: {
            match: "all",
            conditions: [
              {
                column: "seat_name",
                operator: "is_empty",
                value: null,
                values: [],
                case_insensitive: false,
              },
            ],
          },
        })}
      />,
    );
    const emptyItem = withEmpty.querySelector(
      '[data-config-item="conditions.0"]',
    )!;
    expect(
      emptyItem.querySelector('[data-config-field="conditions.0.value"]'),
    ).toBeNull();
    expect(
      emptyItem.querySelector('[data-config-field="conditions.0.values"]'),
    ).toBeNull();
    expect(
      emptyItem.querySelector(
        '[data-config-field="conditions.0.case_insensitive"]',
      ),
    ).toBeNull();
  });

  it("adds a new condition item with defaults, respecting maxItems", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane {...filterPaneProps({ onConfigChange })} />,
    );
    const addButton = buttonNamed(container, "Add condition");
    expect(addButton.disabled).toBe(false);
    click(addButton);
    expect(onConfigChange).toHaveBeenCalledWith("conditions", [
      {
        column: "seat_name",
        operator: "eq",
        value: "Alice",
        values: [],
        case_insensitive: false,
      },
      expect.objectContaining({
        column: expect.any(String),
        operator: expect.any(String),
      }),
    ]);
  });

  it("removes a condition item, respecting minItems", () => {
    const onConfigChange = vi.fn();
    // Two items: removal allowed.
    const twoItems = mount(
      <NodeConfigPane
        {...filterPaneProps({
          onConfigChange,
          config: {
            match: "all",
            conditions: [
              {
                column: "a",
                operator: "eq",
                value: "1",
                values: [],
                case_insensitive: false,
              },
              {
                column: "b",
                operator: "neq",
                value: "2",
                values: [],
                case_insensitive: false,
              },
            ],
          },
        })}
      />,
    );
    const removeButtons = [
      ...twoItems.querySelectorAll<HTMLButtonElement>(
        '[data-config-item] button[aria-label^="Remove condition"]',
      ),
    ];
    expect(removeButtons.length).toBe(2);
    expect(removeButtons[0]!.disabled).toBe(false);
    click(removeButtons[1]!);
    expect(onConfigChange).toHaveBeenCalledWith("conditions", [
      {
        column: "a",
        operator: "eq",
        value: "1",
        values: [],
        case_insensitive: false,
      },
    ]);

    // One item (minItems=1): removal disabled.
    const oneItem = mount(<NodeConfigPane {...filterPaneProps()} />);
    const removeButton = oneItem.querySelector<HTMLButtonElement>(
      '[data-config-item] button[aria-label^="Remove condition"]',
    )!;
    expect(removeButton.disabled).toBe(true);
  });

  it("edits a nested text field and commits through onConfigChange", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane {...filterPaneProps({ onConfigChange })} />,
    );
    const valueInput = container.querySelector<HTMLInputElement>(
      '[data-config-field="conditions.0.value"] input',
    )!;
    expect(valueInput.value).toBe("Alice");
    type(valueInput, "Bob");
    // CommitOnBlur holds text drafts until blur; blur commits.
    React.act(() => {
      valueInput.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    });
    expect(onConfigChange).toHaveBeenCalledWith("conditions", [
      {
        column: "seat_name",
        operator: "eq",
        value: "Bob",
        values: [],
        case_insensitive: false,
      },
    ]);
  });

  it("can match text codes strictly in a single filter condition", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane {...filterPaneProps({ onConfigChange })} />,
    );
    const toggle = container.querySelector(
      '[data-config-field="conditions.0.strict_text"] [role="switch"]',
    )!;

    click(toggle);

    expect(onConfigChange).toHaveBeenCalledWith("conditions", [
      expect.objectContaining({ operator: "eq", strict_text: true }),
    ]);
  });

  it("toggles the case_insensitive switch inside an item", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane {...filterPaneProps({ onConfigChange })} />,
    );
    const switchEl = container.querySelector(
      '[data-config-field="conditions.0.case_insensitive"] [role="switch"]',
    )!;
    click(switchEl);
    expect(onConfigChange).toHaveBeenCalledWith("conditions", [
      {
        column: "seat_name",
        operator: "eq",
        value: "Alice",
        values: [],
        case_insensitive: true,
      },
    ]);
  });

  it("is fully read-only when canEdit is false", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane
        {...filterPaneProps({ canEdit: false, onConfigChange })}
      />,
    );
    // Add button disabled.
    const addButton = buttonNamed(container, "Add condition");
    expect(addButton.disabled).toBe(true);
    // Remove button disabled.
    const removeButton = container.querySelector<HTMLButtonElement>(
      '[data-config-item] button[aria-label^="Remove condition"]',
    )!;
    expect(removeButton.disabled).toBe(true);
    // Nested text input read-only.
    const valueInput = container.querySelector<HTMLInputElement>(
      '[data-config-field="conditions.0.value"] input',
    )!;
    expect(valueInput.readOnly).toBe(true);
    // Clicking the switch does nothing.
    const switchEl = container.querySelector(
      '[data-config-field="conditions.0.case_insensitive"] [role="switch"]',
    )!;
    click(switchEl);
    expect(onConfigChange).not.toHaveBeenCalled();
  });

  it("renders the column picker with upstream table columns", async () => {
    const schema: TableSchema = {
      columns: [
        { id: "seat_id", title: "Seat ID", value_type: "text" },
        { id: "seat_name", title: "Seat name", value_type: "text" },
      ],
      total_rows: 145,
    };
    tableApi.getArtifactTableSchema.mockResolvedValue(schema);
    const container = mount(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <NodeConfigPane
          {...filterPaneProps({
            portTableSources: {
              table: {
                kind: "origin",
                artifactId: "tbl-1",
                sourceLabel: "Matched places",
              },
            },
            tableColumnScope: {
              workspaceId: "ws-1",
              projectId: "proj-1",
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
    const columnField = container.querySelector(
      '[data-config-field="conditions.0.column"]',
    )!;
    expect(columnField.querySelector('[role="combobox"]')).not.toBeNull();
  });
});

describe("NodeConfigPane object-list: table.aggregate@1 aggregations", () => {
  function aggregatePaneProps(
    overrides: Partial<NodeConfigPaneProps> = {},
  ): NodeConfigPaneProps {
    return paneProps({
      spec: aggregateSpec,
      title: "Group and aggregate",
      config: {
        group_by: [],
        aggregations: [
          {
            operation: "sum",
            column: "amount",
            output_column: "total_amount",
            output_title: "Total amount",
          },
        ],
      },
      inputSources: { table: { kind: "step", title: "Match places" } },
      outputStates: {},
      ...overrides,
    });
  }

  it("renders each aggregation as a card with nested native controls", () => {
    const html = renderToStaticMarkup(
      <NodeConfigPane {...aggregatePaneProps()} />,
    );
    expect(html).toContain('data-config-field="aggregations"');
    expect(html).toContain('data-config-item="aggregations.0"');
    expect(html).toContain("Aggregation 1");
    expect(html).toContain('data-config-field="aggregations.0.operation"');
    expect(html).toContain('data-config-field="aggregations.0.output_column"');
    expect(html).toContain('data-config-field="aggregations.0.output_title"');
  });

  it("hides the column picker when operation is count (sibling visibleWhen)", () => {
    const withSum = mount(<NodeConfigPane {...aggregatePaneProps()} />);
    const sumItem = withSum.querySelector(
      '[data-config-item="aggregations.0"]',
    )!;
    // operation=sum: column is visible.
    expect(
      sumItem.querySelector('[data-config-field="aggregations.0.column"]'),
    ).not.toBeNull();

    const withCount = mount(
      <NodeConfigPane
        {...aggregatePaneProps({
          config: {
            group_by: [],
            aggregations: [
              {
                operation: "count",
                column: null,
                output_column: "row_count",
                output_title: null,
              },
            ],
          },
        })}
      />,
    );
    const countItem = withCount.querySelector(
      '[data-config-item="aggregations.0"]',
    )!;
    // operation=count: column is hidden.
    expect(
      countItem.querySelector('[data-config-field="aggregations.0.column"]'),
    ).toBeNull();
    // output_column and output_title are still visible.
    expect(
      countItem.querySelector(
        '[data-config-field="aggregations.0.output_column"]',
      ),
    ).not.toBeNull();
    expect(
      countItem.querySelector(
        '[data-config-field="aggregations.0.output_title"]',
      ),
    ).not.toBeNull();
  });

  it("adds and removes aggregation items respecting minItems/maxItems", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane {...aggregatePaneProps({ onConfigChange })} />,
    );
    // Add: minItems=1, currently 1 item, maxItems=64 → can add.
    const addButton = buttonNamed(container, "Add aggregation");
    expect(addButton.disabled).toBe(false);
    click(addButton);
    expect(onConfigChange).toHaveBeenCalledWith(
      "aggregations",
      expect.arrayContaining([
        expect.objectContaining({ output_column: "total_amount" }),
        expect.any(Object),
      ]),
    );
    // Remove: at minItems=1 with one item → disabled.
    const removeButton = container.querySelector<HTMLButtonElement>(
      '[data-config-item] button[aria-label^="Remove aggregation"]',
    )!;
    expect(removeButton.disabled).toBe(true);
  });

  it("edits output_column text field inside an item", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane {...aggregatePaneProps({ onConfigChange })} />,
    );
    const input = container.querySelector<HTMLInputElement>(
      '[data-config-field="aggregations.0.output_column"] input',
    )!;
    expect(input.value).toBe("total_amount");
    type(input, "grand_total");
    React.act(() => {
      input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    });
    expect(onConfigChange).toHaveBeenCalledWith("aggregations", [
      {
        operation: "sum",
        column: "amount",
        output_column: "grand_total",
        output_title: "Total amount",
      },
    ]);
  });

  it("is read-only when canEdit is false", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane
        {...aggregatePaneProps({ canEdit: false, onConfigChange })}
      />,
    );
    expect(buttonNamed(container, "Add aggregation").disabled).toBe(true);
    const input = container.querySelector<HTMLInputElement>(
      '[data-config-field="aggregations.0.output_column"] input',
    )!;
    expect(input.readOnly).toBe(true);
  });
});

describe("NodeConfigPane object-list: table.join@1 composite keys", () => {
  function joinPaneProps(
    overrides: Partial<NodeConfigPaneProps> = {},
  ): NodeConfigPaneProps {
    return paneProps({
      spec: joinSpec,
      title: "Join tables",
      config: {
        how: "attach_lineage",
        keys: [
          { left: "name", right: "label" },
          { left: "district", right: "admin_district" },
        ],
      },
      inputSources: {
        left: { kind: "step", title: "Historical places" },
        right: { kind: "step", title: "Gazetteer" },
      },
      outputStates: {},
      ...overrides,
    });
  }

  it("draws every key as a pair of port-scoped column pickers", () => {
    const html = renderToStaticMarkup(<NodeConfigPane {...joinPaneProps()} />);

    expect(html).toContain("Attach lineage");
    expect(html).toContain('data-config-field="keys"');
    for (const index of [0, 1]) {
      expect(html).toContain(`data-config-item="keys.${index}"`);
      expect(html).toContain(`data-config-field="keys.${index}.left"`);
      expect(html).toContain(`data-config-field="keys.${index}.right"`);
    }
    const pairs = html.slice(html.indexOf('data-config-item="keys.0"'));
    expect(pairs.match(/role="combobox"/g)).toHaveLength(4);
  });

  it("offers the declared scan fields from a connected alternate input", () => {
    const container = mount(
      <NodeConfigPane
        {...joinPaneProps({
          config: {
            how: "attach_lineage",
            keys: [{ left: "scan_number", right: "position" }],
          },
          inputSources: {
            left: { kind: "step", title: "Historical places" },
            scans: { kind: "card", title: "Volost scans" },
          },
          portTableSources: {
            left: { kind: "unconnected", portLabel: "Left table" },
            right: {
              kind: "declared",
              sourceLabel: "Volost scans",
              columns: [
                { id: "position", title: "Position", value_type: "integer" },
                { id: "filename", title: "Filename", value_type: "text" },
              ],
            },
          },
        })}
      />,
    );

    click(buttonNamed(container, "Choose Right key column"));

    const listbox = document.body.querySelector('[role="listbox"]');
    expect(listbox?.textContent).toContain("Position");
    expect(listbox?.textContent).toContain("Filename");
    expect(document.body.textContent).toContain("from Volost scans");
  });

  it("adds and removes key pairs without falling back to JSON editing", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane {...joinPaneProps({ onConfigChange })} />,
    );

    click(buttonNamed(container, "Add key pair"));
    expect(onConfigChange).toHaveBeenCalledWith("keys", [
      { left: "name", right: "label" },
      { left: "district", right: "admin_district" },
      { left: "", right: "" },
    ]);

    click(buttonNamed(container, "Remove key pair 1"));
    expect(onConfigChange).toHaveBeenCalledWith("keys", [
      { left: "district", right: "admin_district" },
    ]);
    expect(
      container.querySelector('[data-config-field="keys"] textarea'),
    ).toBeNull();
  });
});

// --- Primitive-list nested field: blur/Enter commit guards --------------------

/** A spec whose object-list item carries a `primitive-list` field. */
const primitiveListSpec: NodeSpec = {
  ...spec,
  operator_id: "test.primitive_list",
  title: "Primitive list test",
  inputs: [],
  outputs: [],
  config_input_ports: [],
  config_schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        title: "Items",
        items: {
          type: "object",
          title: "Item",
          properties: {
            name: { type: "string", title: "Name" },
            tags: {
              type: "array",
              title: "Tags",
              items: {
                anyOf: [
                  { type: "string" },
                  { type: "integer" },
                  { type: "number" },
                  { type: "boolean" },
                ],
              },
            },
          },
          required: ["name"],
        },
      },
    },
  },
};

function primitiveListPaneProps(
  overrides: Partial<NodeConfigPaneProps> = {},
): NodeConfigPaneProps {
  return paneProps({
    spec: primitiveListSpec,
    title: "Primitive list test",
    config: {
      items: [{ name: "first", tags: ["a, b", 1, true] }],
    },
    inputSources: {},
    outputStates: {},
    ...overrides,
  });
}

function tagsInput(container: ParentNode): HTMLInputElement {
  const found = container.querySelector<HTMLInputElement>(
    '[data-config-field="items.0.tags"] input[aria-label="Tags"]',
  );
  if (!found) throw new Error("No tags input");
  return found;
}

/**
 * Focus, press Enter, then leave — the two commit triggers. Real
 * `focus()`/`blur()` are used because React delegates `onBlur` through the
 * native `focusout` event, which a dispatched `blur` event never reaches.
 */
function focusEnterAndBlur(input: HTMLInputElement) {
  React.act(() => {
    input.focus();
  });
  React.act(() => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  React.act(() => {
    input.blur();
  });
}

describe("NodeConfigPane PrimitiveListControl commit guards", () => {
  it("does not commit on blur or Enter while read-only", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane
        {...primitiveListPaneProps({ canEdit: false, onConfigChange })}
      />,
    );
    const input = tagsInput(container);
    expect(input.readOnly).toBe(true);
    focusEnterAndBlur(input);
    expect(onConfigChange).not.toHaveBeenCalled();
    expect(input.value).toBe("a, b, 1, true");
  });

  it("does not rewrite untouched mixed-type or comma-containing values on blur or Enter", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane {...primitiveListPaneProps({ onConfigChange })} />,
    );
    const input = tagsInput(container);
    // The draft joins values that would not round-trip through a re-parse:
    // "a, b" would split at its comma and 1/true would become strings.
    expect(input.value).toBe("a, b, 1, true");
    focusEnterAndBlur(input);
    expect(onConfigChange).not.toHaveBeenCalled();
    expect(input.value).toBe("a, b, 1, true");
  });

  it("commits an actual edit on blur", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane {...primitiveListPaneProps({ onConfigChange })} />,
    );
    const input = tagsInput(container);
    React.act(() => {
      input.focus();
    });
    type(input, "x, y");
    React.act(() => {
      input.blur();
    });
    expect(onConfigChange).toHaveBeenCalledWith("items", [
      { name: "first", tags: ["x", "y"] },
    ]);
  });

  it("commits an actual edit on Enter", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      <NodeConfigPane {...primitiveListPaneProps({ onConfigChange })} />,
    );
    const input = tagsInput(container);
    React.act(() => {
      input.focus();
    });
    type(input, "x, y");
    React.act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onConfigChange).toHaveBeenCalledWith("items", [
      { name: "first", tags: ["x", "y"] },
    ]);
  });
});
