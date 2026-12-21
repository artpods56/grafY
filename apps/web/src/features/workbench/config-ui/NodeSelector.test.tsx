// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";
import { pickSelectOption } from "@/components/ui/select.test-helpers";
import {
  artifactPortFixture,
  nodeSpecFixture,
  packFixture,
  taskFixture,
  servicePortFixture,
} from "../test-fixtures";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

import { NodeSelector, type NodeSelectorProps } from "./NodeSelector";

const roots = new Map<Root, HTMLElement>();

function port<Direction extends Port["direction"]>(
  name: string,
  direction: Direction,
  artifactTypeId: string,
): Port & { readonly direction: Direction } {
  return artifactPortFixture({
    name,
    title: name[0]?.toUpperCase() + name.slice(1),
    description: `${name} port`,
    direction,
    artifact_type: { id: artifactTypeId, schema_version: 1 },
  });
}

function node(
  operatorId: string,
  title: string,
  pluginSlug: string,
  inputs: readonly Port[],
  outputs: readonly Port[],
  overrides: Partial<NodeSpec> = {},
): NodeSpec {
  return nodeSpecFixture({
    operator_id: operatorId,
    plugin_slug: pluginSlug,
    pack_slugs: pluginSlug === "builtin" ? ["essentials"] : ["document_ocr"],
    task_slugs: pluginSlug === "builtin" ? ["everyday"] : ["read_document"],
    title,
    description: `${title} description`,
    inputs,
    outputs,
    ...overrides,
  });
}

function registry(): NodeRegistry {
  const textOutput = port("text", "output", "scalar.text");
  const textInput = port("text", "input", "scalar.text");
  const tableOutput = port("table", "output", "table.data");
  const tableInput = port("table", "input", "table.data");
  const layerInput = port("layers", "input", "geo.map_layer");
  const mapOutput = port("map", "output", "geo.map_document");

  return {
    areas: [
      { slug: "documents", title: "Documents" },
      { slug: "tables", title: "Tables" },
    ],
    tasks: [
      taskFixture({
        slug: "read_document",
        title: "Read text from a document",
        pack_slugs: ["document_ocr"],
      }),
      taskFixture({
        slug: "everyday",
        title: "Everyday steps",
        area: "tables",
      }),
    ],
    packs: [
      packFixture(),
      packFixture({
        slug: "document_ocr",
        title: "Document OCR",
        always_on: false,
      }),
    ],
    plugins: [
      {
        slug: "builtin",
        title: "Built-in",
        origin: "builtin",
        entry_kind: "plugin",
      },
      {
        slug: "external.mistral",
        title: "Mistral OCR",
        origin: "builtin",
        entry_kind: "plugin",
      },
    ],
    artifact_types: [
      "scalar.text",
      "table.data",
      "geo.map_layer",
      "geo.map_document",
    ].map((id) => ({
      key: { id, schema_version: 1 },
      title: id,
      preview_kind:
        id === "table.data" ? "table" : id.startsWith("geo.") ? "map" : "text",
      bundle: { format: "inline-json" as const, version: 1 },
      payload_schema: {},
      field_projections: [],
    })),
    artifact_conversions: [],
    nodes: [
      node("text.input", "Enter text", "builtin", [], [textOutput], {
        config_schema: {
          type: "object",
          properties: {
            text: {
              type: "string",
              title: "Text",
              description: "Text emitted by the node",
            },
          },
        },
      }),
      node(
        "text.transform",
        "Transform text",
        "builtin",
        [textInput],
        [textOutput],
        {
          config_schema: {
            type: "object",
            properties: {
              replacement: {
                type: "string",
                title: "Replacement",
                description: "Replacement text",
              },
            },
          },
        },
      ),
      node(
        "table.fuzzy_match",
        "Fuzzy match tables",
        "builtin",
        [tableInput],
        [tableOutput],
      ),
      node(
        "gis.map.compose",
        "Compose map",
        "builtin",
        [layerInput],
        [mapOutput],
      ),
      node(
        "mistral.ocr.provider",
        "Mistral OCR",
        "external.mistral",
        [],
        [
          servicePortFixture({
            name: "engine",
            direction: "output",
            service_contracts: [{ id: "ocr.document", version: 1 }],
            service_features: [
              {
                contract: { id: "ocr.document", version: 1 },
                features: ["blocks", "regions"],
              },
            ],
          }),
        ],
        { role: "provider" },
      ),
    ],
  };
}

async function renderSelector(overrides: Partial<NodeSelectorProps> = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.set(root, container);
  let props: NodeSelectorProps = {
    open: true,
    registry: registry(),
    activeGraphId: null,
    onOpenChange: vi.fn(),
    onAddNode: vi.fn(),
    ...overrides,
  };
  const render = async (next: Partial<NodeSelectorProps> = {}) => {
    props = { ...props, ...next };
    await React.act(async () => {
      root.render(<NodeSelector {...props} />);
      await Promise.resolve();
    });
  };
  await render();
  return {
    container,
    root,
    render,
    get props() {
      return props;
    },
  };
}

function dialog(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('[role="dialog"]');
  if (!element) throw new Error("Node selector dialog was not rendered");
  return element;
}

function searchInput(): HTMLInputElement {
  const input = dialog().querySelector<HTMLInputElement>(
    '[aria-label="Search steps"]',
  );
  if (!input) throw new Error("Node search was not rendered");
  return input;
}

function options(): HTMLButtonElement[] {
  return [...dialog().querySelectorAll<HTMLButtonElement>('[role="option"]')];
}

function buttonNamed(name: string): HTMLButtonElement {
  const button = [
    ...dialog().querySelectorAll<HTMLButtonElement>("button"),
  ].find(
    (candidate) =>
      candidate.textContent?.trim() === name ||
      candidate.getAttribute("aria-label") === name,
  );
  if (!button) throw new Error(`Button ${name} was not rendered`);
  return button;
}

async function enterSearch(value: string) {
  const input = searchInput();
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  await React.act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Opens the Filters menu; Base UI renders it in a portal on the body. */
async function openFilters() {
  const trigger = dialog().querySelector<HTMLElement>(
    'button[aria-label^="Filters"]',
  );
  if (!trigger) throw new Error("No Filters button");
  await React.act(async () => trigger.click());
}

function menuItem(role: string, text: string): HTMLElement {
  const item = [
    ...document.body.querySelectorAll<HTMLElement>(`[role="${role}"]`),
  ].find((candidate) => candidate.textContent?.trim() === text);
  if (!item) throw new Error(`No ${role} ${text}`);
  return item;
}

async function openDetails() {
  const toggle = [
    ...dialog().querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
  ].find((button) => button.textContent?.startsWith("Technical details"));
  if (!toggle) throw new Error("No Technical details toggle");
  await React.act(async () => toggle.click());
}

async function press(element: Element, key: string) {
  await React.act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

afterEach(async () => {
  for (const [root, container] of roots) {
    await React.act(async () => root.unmount());
    container.remove();
  }
  roots.clear();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("NodeSelector", () => {
  it("scopes the list by area, with type and input-node filters", async () => {
    await renderSelector();

    expect(
      dialog()
        .querySelector('[role="toolbar"]')
        ?.getAttribute("aria-orientation"),
    ).toBe("horizontal");
    const filters = [
      ...dialog().querySelectorAll<HTMLButtonElement>(
        '[role="toolbar"] button',
      ),
    ];
    expect(filters.map((filter) => filter.getAttribute("aria-label"))).toEqual([
      "All, 5 nodes",
      "Documents, 1 node",
      "Tables, 4 nodes",
    ]);

    // The area tab scopes the list to its Tasks' members.
    await React.act(async () => buttonNamed("Tables, 4 nodes").click());
    expect(
      dialog().querySelector('section[aria-label="Tables nodes"]'),
    ).not.toBeNull();
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining("Compose map"),
      expect.stringContaining("Enter text"),
      expect.stringContaining("Fuzzy match tables"),
      expect.stringContaining("Transform text"),
    ]);

    // The artifact type refines within the active source.
    await openFilters();
    await React.act(async () =>
      menuItem("menuitemradio", "scalar.text").click(),
    );
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining("Enter text"),
      expect.stringContaining("Transform text"),
    ]);

    expect(
      dialog()
        .querySelector('button[aria-label^="Filters"]')
        ?.getAttribute("aria-label"),
    ).toBe("Filters, 1 on");

    // Nodes that take no inputs because they are inputs themselves.
    await openFilters();
    const startsWorkflow = menuItem("menuitemcheckbox", "Starts a workflow");
    await React.act(async () => startsWorkflow.click());
    expect(startsWorkflow.getAttribute("aria-checked")).toBe("true");
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining("Enter text"),
    ]);
  });

  it("lists a Task's steps before its searchable engines and links to Settings for owners", async () => {
    const base = registry();
    const ocr = node("ocr.read_document", "Read document", "builtin", [], [], {
      pack_slugs: ["document_ocr"],
      task_slugs: ["read_document"],
    });
    const onManagePacks = vi.fn();
    await renderSelector({
      registry: { ...base, nodes: [...base.nodes, ocr] },
      onManagePacks,
    });
    // A same-tab button, not a link: the shell opens Settings over the canvas.
    expect(
      [...dialog().querySelectorAll("a")].some(
        (link) => link.textContent === "Manage tool packs",
      ),
    ).toBe(false);
    await React.act(async () => buttonNamed("Manage tool packs").click());
    expect(onManagePacks).toHaveBeenCalledTimes(1);
    await React.act(async () => buttonNamed("Documents, 2 nodes").click());
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining("Read document"),
      expect.stringContaining("Mistral OCR"),
    ]);
    expect(
      [...dialog().querySelectorAll('[role="listbox"] [role="group"]')].map(
        (group) => group.textContent,
      ),
    ).toEqual([
      expect.stringMatching(/^Read text from a document/),
      expect.stringContaining("Engines"),
    ]);
    await enterSearch("Mistral");
    expect(options()).toHaveLength(1);
    expect(options()[0]?.textContent).toContain("Mistral OCR");
  });

  it("searches the full registry and inspects a result without inserting it", async () => {
    const onAddNode = vi.fn();
    await renderSelector({ onAddNode });

    expect(searchInput().hasAttribute("autofocus")).toBe(false);
    await vi.waitFor(() => expect(document.activeElement).toBe(dialog()));
    await enterSearch("OCR");

    expect(options()).toHaveLength(1);
    expect(options()[0]?.textContent).toContain("Mistral OCR");
    await React.act(async () => options()[0]?.click());
    expect(dialog().querySelector("aside")?.textContent).toContain(
      "Mistral OCR description",
    );
    expect(onAddNode).not.toHaveBeenCalled();
  });

  it("shows capability badges for providers with service_features", async () => {
    const base = registry();
    const extractor = node(
      "llm.structured_extractor.provider",
      "LLM Structured Extractor",
      "external.llm",
      [],
      [
        servicePortFixture({
          name: "extractor",
          direction: "output",
          service_contracts: [{ id: "extract.structured", version: 1 }],
          service_features: [
            {
              contract: { id: "extract.structured", version: 1 },
              features: ["text", "image", "multimodal"],
            },
          ],
        }),
      ],
      {
        role: "provider",
        pack_slugs: ["essentials"],
        task_slugs: [],
        description: "Extracts structured JSON from text or images.",
      },
    );
    await renderSelector({
      registry: {
        ...base,
        plugins: [
          ...base.plugins,
          {
            slug: "external.llm",
            title: "Language model",
            origin: "builtin",
            entry_kind: "plugin",
          },
        ],
        nodes: [...base.nodes, extractor],
      },
    });

    await enterSearch("Mistral OCR");
    expect(options()).toHaveLength(1);
    expect(options()[0]?.textContent).toContain("Blocks");
    expect(options()[0]?.textContent).toContain("Regions");
    expect(
      options()[0]?.querySelector('[aria-label="Supports"]'),
    ).not.toBeNull();

    await React.act(async () => options()[0]?.click());
    expect(dialog().querySelector("aside")?.textContent).toContain("Supports");
    expect(dialog().querySelector("aside")?.textContent).toContain("Blocks");
    expect(dialog().querySelector("aside")?.textContent).toContain("Regions");

    await enterSearch("LLM Structured Extractor");
    expect(options()).toHaveLength(1);
    expect(options()[0]?.textContent).toContain("Text");
    expect(options()[0]?.textContent).toContain("Images");
    expect(options()[0]?.textContent).not.toContain("Multimodal");

    await React.act(async () => options()[0]?.click());
    const inspector = dialog().querySelector("aside")?.textContent ?? "";
    expect(inspector).toContain("Supports");
    expect(inspector).toContain("Text");
    expect(inspector).toContain("Images");
    expect(inspector).not.toContain("Multimodal");
  });

  it("focuses search when a fine pointer opens the controlled dialog", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(
        (query: string): MediaQueryList =>
          ({
            matches: query === "(pointer: fine)",
            media: query,
            onchange: null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
          }) satisfies MediaQueryList,
      ),
    );

    await renderSelector();

    await vi.waitFor(() => expect(document.activeElement).toBe(searchInput()));
  });

  it("keeps the sources in one sideways row at every width", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(
        (query: string): MediaQueryList =>
          ({
            matches: query === "(max-width: 720px)",
            media: query,
            onchange: null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
          }) satisfies MediaQueryList,
      ),
    );

    await renderSelector();

    const toolbar = dialog().querySelector('[role="toolbar"]');
    expect(toolbar?.getAttribute("aria-orientation")).toBe("horizontal");
    const chips = [...(toolbar?.querySelectorAll("button") ?? [])];
    chips[0]?.focus();
    await press(chips[0]!, "ArrowRight");
    expect(document.activeElement).toBe(chips[1]);
  });

  it("renders the selected node in the inspector with its ports and settings", async () => {
    await renderSelector();

    await enterSearch("Enter text");
    const enterPreview = dialog().querySelector(
      '[aria-label="Enter text: 0 inputs, 1 output"]',
    );
    expect(enterPreview).not.toBeNull();
    expect(enterPreview?.textContent).toContain("Start");
    expect(enterPreview?.textContent).toContain("Text");
    expect(enterPreview?.textContent).not.toContain("string");
    expect(dialog().querySelector("aside")?.textContent).toContain(
      "Nothing. This step starts the work.",
    );

    await enterSearch("Fuzzy match tables");
    const fuzzyPreview = dialog().querySelector(
      '[aria-label="Fuzzy match tables: 1 input, 1 output"]',
    );
    expect(fuzzyPreview).not.toBeNull();
    expect(fuzzyPreview?.textContent).toContain("Table");
    expect(fuzzyPreview?.textContent).not.toContain("string");

    await enterSearch("Transform text");
    const transformPreview = dialog().querySelector(
      '[aria-label="Transform text: 1 input, 1 output"]',
    );
    expect(transformPreview).not.toBeNull();
    expect(transformPreview?.textContent).toContain("Replacement");
    expect(transformPreview?.textContent).not.toContain("string");
  });

  it("inserts only through the explicit action", async () => {
    const onAddNode = vi.fn();
    await renderSelector({ onAddNode });

    await enterSearch("Transform text");
    await React.act(async () => options()[0]?.click());
    expect(onAddNode).not.toHaveBeenCalled();
    expect(
      [...dialog().querySelectorAll("button")].filter((button) =>
        button.getAttribute("aria-label")?.startsWith("Add "),
      ),
    ).toHaveLength(0);
    await React.act(async () => buttonNamed("Add to canvas").click());

    expect(onAddNode).toHaveBeenCalledOnce();
    expect(onAddNode.mock.calls[0]?.[0].operator_id).toBe("text.transform");
  });

  it("scopes Works with to one port and inspects a suggested node", async () => {
    await renderSelector();

    await enterSearch("Transform text");
    await React.act(async () => options()[0]?.click());
    // What a node works with is a detail, folded away until asked for.
    expect(dialog().querySelector("aside")?.textContent).not.toContain(
      "Works with:",
    );
    await openDetails();

    expect(dialog().querySelector("aside")?.textContent).toContain("string");
    expect(dialog().querySelector("aside")?.textContent).toContain(
      "Works with:",
    );
    const portSelect = dialog().querySelector<HTMLElement>(
      'button[aria-label="Works with port"]',
    );
    if (!portSelect) throw new Error("No Works with port picker");
    expect(portSelect?.textContent).toBe("Text input");
    expect(dialog().querySelector("aside")?.textContent).toContain(
      "Enter text",
    );

    await pickSelectOption(portSelect, "Text output");
    expect(portSelect?.textContent).toBe("Text output");
    expect(dialog().querySelector("aside")?.textContent).toContain(
      "Transform text",
    );

    // Back to the input, where the suggestion comes from another node.
    await pickSelectOption(portSelect, "Text input");
    await React.act(async () => buttonNamed("Inspect Enter text").click());
    expect(dialog().querySelector("aside")?.textContent).toContain(
      "Enter text description",
    );
    expect(
      options().find(
        (option) => option.getAttribute("aria-selected") === "true",
      )?.textContent,
    ).toContain("Enter text");
  });

  it.each(["Enter", "Escape"])(
    "keeps the step search open on IME %s",
    async (key) => {
      const onAddNode = vi.fn();
      const onOpenChange = vi.fn();
      await renderSelector({ onAddNode, onOpenChange });
      await enterSearch("text");
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });

      await React.act(async () => {
        searchInput().dispatchEvent(event);
      });

      expect(event.defaultPrevented).toBe(false);
      expect(searchInput().value).toBe("text");
      expect(onAddNode).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
    },
  );

  it("moves through results from the search field and inserts with Enter", async () => {
    const onAddNode = vi.fn();
    await renderSelector({ onAddNode });
    searchInput().focus();

    await enterSearch("text");
    const titles = () =>
      options().map((option) => option.textContent?.split("→")[0]);
    // Named for the query first, then nodes that merely mention it.
    expect(titles()[0]).toContain("Enter text");
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");

    await press(searchInput(), "ArrowDown");
    // Focus stays in the search; the highlight moves and is announced.
    expect(document.activeElement).toBe(searchInput());
    expect(options()[1]?.getAttribute("aria-selected")).toBe("true");
    expect(searchInput().getAttribute("aria-activedescendant")).toBe(
      options()[1]?.id,
    );
    await press(searchInput(), "ArrowUp");
    await press(searchInput(), "ArrowUp");
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");

    await press(searchInput(), "Enter");
    expect(onAddNode).toHaveBeenCalledOnce();
    expect(onAddNode.mock.calls[0]?.[0].operator_id).toBe("text.input");
  });

  it("clears the search on the first Escape and keeps the dialog open", async () => {
    const onOpenChange = vi.fn();
    await renderSelector({ onOpenChange });

    await enterSearch("OCR");
    await press(searchInput(), "Escape");

    expect(searchInput().value).toBe("");
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("adds a node on a double-click", async () => {
    const onAddNode = vi.fn();
    await renderSelector({ onAddNode });

    await enterSearch("Transform text");
    await React.act(async () => {
      options()[0]?.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true }),
      );
    });

    expect(onAddNode).toHaveBeenCalledOnce();
    expect(onAddNode.mock.calls[0]?.[0].operator_id).toBe("text.transform");
  });

  it("groups everything by Task until a search asks for relevance", async () => {
    await renderSelector();

    const headings = () =>
      [...dialog().querySelectorAll('[role="listbox"] [role="group"]')].map(
        (group) => group.getAttribute("aria-labelledby"),
      );
    expect(headings()).toEqual([
      "node-selector-group-task:read_document-engines",
      "node-selector-group-task:everyday",
    ]);

    await enterSearch("text");
    expect(headings()).toEqual([]);
  });

  it("filters results through a typed contextual port contract", async () => {
    const contextPort = port("source text", "output", "scalar.text");
    await renderSelector({
      compatibility: { direction: "downstream", port: contextPort },
    });

    // Grouped by source: the built-in node that takes this artifact.
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining("Transform text"),
    ]);
    expect(dialog().textContent).toContain(
      "Showing nodes that can connect from Source text.",
    );
  });

  it("renders a no-result state and resets to All nodes", async () => {
    await renderSelector();

    await enterSearch("not a real node");
    expect(options()).toHaveLength(0);
    expect(dialog().querySelector('[role="status"]')?.textContent).toBe(
      "No steps found.",
    );
    expect(dialog().textContent).toContain("No steps match this search.");
    await React.act(async () => buttonNamed("Reset search and filter").click());

    expect(searchInput().value).toBe("");
    expect(options().length).toBeGreaterThan(0);
    expect(buttonNamed("All, 5 nodes").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("announces counts, loading, errors, and recovery atomically", async () => {
    const onRetry = vi.fn();
    const rendered = await renderSelector();

    const status = dialog().querySelector('[role="status"]');
    expect(dialog().getAttribute("aria-labelledby")).toBe(
      "node-selector-title",
    );
    expect(dialog().getAttribute("aria-describedby")).toBe(
      "node-selector-description",
    );
    expect(searchInput().getAttribute("aria-controls")).toBe(
      "node-selector-results",
    );
    // Nothing is preselected until the person types or moves.
    expect(
      dialog()
        .querySelector('[role="listbox"]')
        ?.getAttribute("aria-activedescendant"),
    ).toBeNull();
    expect(options()[0]?.getAttribute("aria-selected")).not.toBe("true");
    await enterSearch("map");
    expect(
      dialog()
        .querySelector('[role="listbox"]')
        ?.getAttribute("aria-activedescendant"),
    ).toBe(options()[0]?.id);
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
    await enterSearch("");
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.getAttribute("aria-atomic")).toBe("true");
    expect(status?.textContent).toBe("5 nodes.");

    await rendered.render({ loading: true });
    expect(dialog().querySelector('[role="status"]')?.textContent).toBe(
      "Loading nodes…",
    );
    expect(
      dialog().querySelector('[role="listbox"]')?.getAttribute("aria-busy"),
    ).toBe("true");

    await rendered.render({
      loading: false,
      errorMessage: "Registry request timed out.",
      onRetry,
    });
    const alert = dialog().querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(dialog().textContent).toContain(
      "Nodes couldn’t be loaded. Registry request timed out.",
    );
    await React.act(async () => buttonNamed("Try again").click());
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("uses one roving filter stop and exposes permission-disabled insertion", async () => {
    await renderSelector({
      canInsert: false,
      insertDisabledReason:
        "Viewers can inspect nodes but cannot edit this graph.",
    });

    const filters = [
      ...dialog().querySelectorAll<HTMLButtonElement>(
        '[role="toolbar"] button',
      ),
    ];
    expect(filters.filter((button) => button.tabIndex === 0)).toHaveLength(1);
    filters[0]?.focus();
    await press(filters[0]!, "ArrowDown");
    expect(document.activeElement).toBe(filters[1]);
    expect(filters[1]?.getAttribute("aria-pressed")).toBe("true");
    await React.act(async () => filters[0]?.click());

    await enterSearch("Enter text");
    const insert = buttonNamed("Add to canvas");
    expect(insert.disabled).toBe(true);
    expect(insert.getAttribute("title")).toBe(
      "Viewers can inspect nodes but cannot edit this graph.",
    );
    expect(dialog().textContent).toContain(
      "Viewers can inspect nodes but cannot edit this graph.",
    );
  });

  it("shows a saved operator that left the registry but prevents insertion", async () => {
    const catalog = registry();
    const onAddNode = vi.fn();
    await renderSelector({
      registry: {
        ...catalog,
        plugins: [
          ...catalog.plugins,
          {
            slug: "unavailable",
            title: "Unavailable",
            origin: "builtin",
            entry_kind: "plugin",
          },
        ],
        nodes: [
          ...catalog.nodes,
          node(
            "notes.summary.render",
            "Render summary",
            "unavailable",
            [],
            [],
            {
              runnable: false,
              description:
                "Saved operator notes.summary.render@1 is not available in the live registry.",
            },
          ),
        ],
      },
      onAddNode,
    });

    await enterSearch("Render summary");
    const add = buttonNamed("Add to canvas");
    expect(dialog().textContent).toContain("Catalog preview only.");
    expect(dialog().textContent).toContain(
      "is not available in the live registry.",
    );
    expect(add.disabled).toBe(true);
    expect(add.title).toBe(
      "This saved operator is not in the live registry, so it cannot be inserted.",
    );
    await React.act(async () => add.click());
    expect(onAddNode).not.toHaveBeenCalled();
  });

  it("closes on Escape and lets the dialog primitive restore opener focus", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.set(root, container);
    const onOpenChange = vi.fn();

    function ControlledSelector() {
      const [open, setOpen] = React.useState(false);
      const openerRef = React.useRef<HTMLButtonElement>(null);
      return (
        <>
          <button ref={openerRef} type="button" onClick={() => setOpen(true)}>
            Open Add step
          </button>
          <NodeSelector
            open={open}
            registry={registry()}
            activeGraphId={null}
            returnFocusRef={openerRef}
            onOpenChange={(nextOpen) => {
              onOpenChange(nextOpen);
              setOpen(nextOpen);
            }}
            onAddNode={() => undefined}
          />
        </>
      );
    }

    await React.act(async () => root.render(<ControlledSelector />));
    const opener = container.querySelector<HTMLButtonElement>("button");
    opener?.focus();
    await React.act(async () => opener?.click());

    await press(dialog(), "Escape");
    expect(onOpenChange.mock.calls[0]?.[0]).toBe(false);
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  });
});
