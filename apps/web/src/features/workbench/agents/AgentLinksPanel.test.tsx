// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  NodeRegistry,
  NodeSpec,
  Port,
  SavedGraphAgent,
  SavedGraphNode,
} from "@/lib/api";
import { artifactPortFixture, nodeSpecFixture } from "../test-fixtures";
import {
  pickSelectOption,
  selectTriggerByLabel,
} from "@/components/ui/select.test-helpers";
import { AgentLinksPanel } from "./AgentLinksPanel";
import {
  cardContext,
  newToolLink,
  nodeOutputContext,
  withContext,
  withTool,
  withUpdatedTool,
} from "./agent-links";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type PanelProps = React.ComponentProps<typeof AgentLinksPanel>;
type PanelDocument = PanelProps["document"];
type ChangeAgent = (next: SavedGraphAgent) => void;

function port(name: string, direction: Port["direction"], type: string): Port {
  return artifactPortFixture({
    name,
    title: name,
    direction,
    artifact_type: { id: type, schema_version: 1 },
  });
}

const spec: NodeSpec = nodeSpecFixture({
  operator_id: "search",
  title: "Search the letters",
  inputs: [
    port("query", "input", "scalar.text"),
    port("limit", "input", "scalar.integer"),
    port("rows", "input", "table.data"),
    { ...port("url", "input", "scalar.text"), agent_default: "hidden" },
  ],
  outputs: [
    port("text", "output", "scalar.text"),
    port("count", "output", "scalar.integer"),
  ],
});

/** A call to a sibling Graph: an Agent can neither call it nor read it. */
const callSpec: NodeSpec = {
  ...spec,
  operator_id: "helper",
  plugin_slug: "project-graphs",
  title: "Helper",
  inputs: [port("value", "input", "scalar.text")],
  outputs: [port("text", "output", "scalar.text")],
};

function artifactType(id: string, json: "string" | "integer" | null) {
  return {
    key: { id, schema_version: 1 },
    title: id,
    payload_schema: {},
    field_projections: [],
    bundle: { format: "inline-json", version: 1 },
    ...(json ? { materialized_json_type: json } : {}),
  };
}

const registry = {
  plugins: [],
  artifact_conversions: [],
  nodes: [spec, callSpec],
  artifact_types: [
    artifactType("scalar.text", "string"),
    artifactType("scalar.integer", "integer"),
    artifactType("table.data", null),
  ],
} as unknown as NodeRegistry;

function node(id = "search"): SavedGraphNode {
  return {
    id,
    kind: "builtin",
    operator_id: "search",
    operator_version: 1,
    config: {},
    input_plugs: [],
    artifact_type_bindings: [],
    position: { x: 0, y: 0 },
  };
}

function graphDocument(nodes: readonly SavedGraphNode[]): PanelDocument {
  return {
    nodes,
    edges: [],
    origins: [],
    presentation: {
      cards: [
        {
          id: "v1",
          artifact_ref: { artifact_type: "scalar.text", schema_version: 1 },
        },
        { id: "v2", artifact_ref: null },
      ],
    },
  };
}

const graph = graphDocument([node("search"), callNode()]);

function callNode(): SavedGraphNode {
  return { ...node("call"), kind: "call", operator_id: "helper" };
}

const plain: SavedGraphAgent = {
  id: "a",
  name: "Agent",
  instructions: "",
  context: [],
  tools: [],
  width: 360,
  height: 480,
};

/** The Agent as the panel itself would have made it: both writable inputs filled. */
function withSearchTool(): SavedGraphAgent {
  return withTool(
    plain,
    newToolLink(plain, node("search"), spec, graph, registry),
  );
}

const TOOL = "Tool search_the_letters";

const mountedRoots = new Set<ReturnType<typeof createRoot>>();

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots) root.unmount();
  });
  mountedRoots.clear();
  document.body.replaceChildren();
});

async function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.add(root);
  await act(async () => root.render(element));
  return { container, root };
}

function panel(
  props: Pick<PanelProps, "agent" | "onChange"> & {
    document?: PanelDocument;
    disabled?: boolean;
  },
): React.ReactElement {
  return (
    <AgentLinksPanel
      document={graph}
      registry={registry}
      {...props}
      disabled={props.disabled ?? false}
    />
  );
}

function named(container: HTMLElement, label: string): Element {
  const found = container.querySelector(`[aria-label="${label}"]`);
  expect(found, label).not.toBeNull();
  return found as Element;
}

function selectNamed(container: HTMLElement, label: string): HTMLElement {
  return selectTriggerByLabel(container, label);
}

/** The open list's own rows: the headings a group draws cannot be picked. */
function listedOptions(): string[] {
  return Array.from(
    document.body.querySelectorAll<HTMLElement>(
      '[role="option"]:not([data-disabled])',
    ),
  ).map((option) => option.textContent?.trim() ?? "");
}

/** The choices a kit select offers, read by opening its list and closing it. */
async function optionTexts(trigger: HTMLElement): Promise<string[]> {
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  const texts = listedOptions();
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  return texts;
}

function boxes(scope: Element): HTMLInputElement[] {
  return Array.from(
    scope.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
  );
}

/** The panel's own port rows, told apart from a <Field>'s label by holding a box. */
function portLabels(scope: Element): Element[] {
  return Array.from(scope.querySelectorAll("label")).filter((label) =>
    label.querySelector('input[type="checkbox"]'),
  );
}

/** The two text controls of a tool: its name, then what it does. */
function textInputs(scope: Element): HTMLInputElement[] {
  return Array.from(
    scope.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])'),
  );
}

/** A kit select commits a pick through its open option list, as a person does. */
async function choose(trigger: HTMLElement, label: string) {
  await pickSelectOption(trigger, label);
}

async function toggle(checkbox: HTMLInputElement) {
  await act(async () => {
    checkbox.click();
  });
}

async function type(input: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!;
  await act(async () => {
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(container: HTMLElement, label: string) {
  const button = named(container, label);
  await act(async () => {
    (button as HTMLButtonElement).click();
  });
}

async function dropOn(section: Element, payload: unknown) {
  const dataTransfer = {
    types: ["application/x-grafy-artifact-groups"],
    getData: (type: string) =>
      type === "application/x-grafy-artifact-groups"
        ? JSON.stringify([payload])
        : "",
  };
  await act(async () => {
    section.dispatchEvent(
      Object.assign(new Event("drop", { bubbles: true, cancelable: true }), {
        dataTransfer,
      }),
    );
  });
}

describe("the tools of an Agent", () => {
  it("draws one row per tool, with its ports and why one cannot be offered", async () => {
    const { container } = await mount(
      panel({ agent: withSearchTool(), onChange: vi.fn() }),
    );
    const tool = named(container, TOOL);

    // query, limit, rows, url, then the text and the count output.
    expect(boxes(tool).map((box) => box.checked)).toEqual([
      true,
      true,
      false,
      false,
      true,
      true,
    ]);
    expect(boxes(tool)[2]?.disabled).toBe(true);
    const rows = portLabels(tool)[2];
    expect(rows?.textContent).toContain(
      "A model can only write text or numbers",
    );
    expect(rows?.getAttribute("title")).toBe(
      "A model can only write text or numbers",
    );
  });

  it("leaves the other inputs in the node's own order when one is unchecked", async () => {
    const onChange = vi.fn<ChangeAgent>();
    const { container } = await mount(
      panel({ agent: withSearchTool(), onChange }),
    );

    await toggle(boxes(named(container, TOOL))[1]!);

    expect(onChange.mock.calls[0]?.[0].tools[0]?.filled_ports).toEqual([
      "query",
    ]);
  });

  it("returns what is left when an output is unchecked, and keeps the last one", async () => {
    const agent = withSearchTool();
    const onChange = vi.fn<ChangeAgent>();
    const { container, root } = await mount(panel({ agent, onChange }));

    await toggle(boxes(named(container, TOOL))[4]!);
    expect(onChange.mock.calls[0]?.[0].tools[0]?.returned_ports).toEqual([
      "count",
    ]);

    const oneLeft = withUpdatedTool(agent, agent.tools[0]!.id, {
      returned_ports: ["count"],
    });
    await act(async () => {
      root.render(panel({ agent: oneLeft, onChange: vi.fn() }));
    });
    const outputs = boxes(named(container, TOOL)).slice(4);
    expect(outputs.map((box) => box.checked)).toEqual([false, true]);
    expect(outputs[1]?.disabled).toBe(true);
  });

  it("names no output once every output is returned again", async () => {
    const agent = withSearchTool();
    const oneReturned = withUpdatedTool(agent, agent.tools[0]!.id, {
      returned_ports: ["count"],
    });
    const onChange = vi.fn<ChangeAgent>();
    const { container } = await mount(panel({ agent: oneReturned, onChange }));

    await toggle(boxes(named(container, TOOL))[4]!);

    expect(onChange.mock.calls[0]?.[0].tools[0]?.returned_ports).toEqual([]);
  });

  it("offers an unlinked node once and never a call to a sibling Graph", async () => {
    const onChange = vi.fn<ChangeAgent>();
    const { container, root } = await mount(panel({ agent: plain, onChange }));

    expect(
      await optionTexts(selectNamed(container, "Add a node as a tool")),
    ).toEqual(["Add a tool…", "Search the letters"]);
    await choose(
      selectNamed(container, "Add a node as a tool"),
      "Search the letters",
    );
    expect(onChange.mock.calls[0]?.[0].tools[0]).toMatchObject({
      node_id: "search",
      filled_ports: ["query", "limit"],
    });

    await act(async () => {
      root.render(panel({ agent: withSearchTool(), onChange: vi.fn() }));
    });
    expect(
      await optionTexts(selectNamed(container, "Add a node as a tool")),
    ).toEqual(["Add a tool…"]);

    const twin = graphDocument([node("search"), node("again"), callNode()]);
    await act(async () => {
      root.render(panel({ agent: plain, onChange: vi.fn(), document: twin }));
    });
    expect(
      await optionTexts(selectNamed(container, "Add a node as a tool")),
    ).toEqual(["Add a tool…", "Search the letters", "Search the letters (2)"]);
  });

  it("keeps a typed name one a model can call", async () => {
    const onChange = vi.fn<ChangeAgent>();
    const { container } = await mount(
      panel({ agent: withSearchTool(), onChange }),
    );

    await type(textInputs(named(container, TOOL))[0]!, "Find Letters!");

    expect(onChange.mock.calls[0]?.[0].tools[0]?.name).toBe("find_letters_");
  });

  it("removes a tool, and still removes one whose node is gone", async () => {
    const agent = withSearchTool();
    const onChange = vi.fn<ChangeAgent>();
    const { container } = await mount(panel({ agent, onChange }));

    await press(container, "Remove tool search_the_letters");
    expect(onChange.mock.calls[0]?.[0].tools).toEqual([]);

    const orphan = withTool(plain, {
      ...agent.tools[0]!,
      node_id: "gone",
    });
    const second = await mount(panel({ agent: orphan, onChange: vi.fn() }));
    expect(named(second.container, TOOL).textContent).toContain(
      "this node is no longer available",
    );
  });
});

describe("the context of an Agent", () => {
  it("adds a node output and a card, hides what is linked, removes either", async () => {
    const onChange = vi.fn<ChangeAgent>();
    const { container, root } = await mount(panel({ agent: plain, onChange }));

    expect(await optionTexts(selectNamed(container, "Add context"))).toEqual([
      "Add context…",
      "Search the letters · text",
      "Search the letters · count",
      "Card · scalar.text",
    ]);
    const select = selectNamed(container, "Add context");
    await choose(select, "Search the letters · text");
    await choose(select, "Card · scalar.text");
    expect(onChange.mock.calls[0]?.[0].context[0]).toMatchObject({
      kind: "node_output",
      node_id: "search",
      port: "text",
    });
    expect(onChange.mock.calls[1]?.[0].context[0]).toMatchObject({
      kind: "card",
      card_id: "v1",
    });

    const linked = withContext(
      withContext(plain, nodeOutputContext("search", "text")),
      cardContext("v1"),
    );
    await act(async () => {
      root.render(panel({ agent: linked, onChange: vi.fn() }));
    });
    expect(await optionTexts(selectNamed(container, "Add context"))).toEqual([
      "Add context…",
      "Search the letters · count",
    ]);

    const removeChange = vi.fn<ChangeAgent>();
    await act(async () => {
      root.render(
        panel({
          agent: withContext(plain, nodeOutputContext("search", "text")),
          onChange: removeChange,
        }),
      );
    });
    expect(
      Array.from(container.querySelectorAll("span")).some((span) =>
        span.textContent?.includes("Search the letters · text"),
      ),
    ).toBe(true);
    await press(container, "Remove context Search the letters · text");
    expect(removeChange.mock.calls[0]?.[0].context).toEqual([]);
  });

  it("never shows a node id for a context link whose step is missing or unknown", async () => {
    const missingId = "9f1c2b7e-0000-4000-8000-00000000abcd";
    const unknownId = "5d3a8c1f-0000-4000-8000-00000000dcba";
    const unknownNode: SavedGraphNode = {
      ...node(unknownId),
      operator_id: "not.installed",
    };
    const agent = withContext(
      withContext(
        withContext(plain, nodeOutputContext(missingId, "markdown")),
        nodeOutputContext(unknownId, "markdown"),
      ),
      nodeOutputContext(missingId, ""),
    );
    const { container } = await mount(
      panel({
        agent,
        onChange: vi.fn(),
        document: graphDocument([unknownNode]),
      }),
    );

    expect(
      container.querySelectorAll(
        '[aria-label="Context Unavailable step · markdown"]',
      ),
    ).toHaveLength(2);
    named(container, "Context Unavailable step");
    named(container, "Remove context Unavailable step · markdown");
    expect(container.innerHTML).not.toContain(missingId);
    expect(container.innerHTML).not.toContain(unknownId);
  });

  it("connects a Library artifact dropped on the section, and none while disabled", async () => {
    const artifact = {
      artifact_id: "11111111-1111-4111-8111-111111111111",
      artifact_type: "scalar.text",
      schema_version: 1,
    };
    const payload = { value: artifact, shape: "one" };
    const onChange = vi.fn<ChangeAgent>();
    const { container } = await mount(panel({ agent: plain, onChange }));

    await dropOn(named(container, "Context"), payload);

    expect(onChange.mock.calls[0]?.[0].context[0]).toEqual({
      id: expect.any(String),
      kind: "library_item",
      library_item_id: artifact.artifact_id,
    });

    const frozen = vi.fn<ChangeAgent>();
    const locked = await mount(
      panel({ agent: plain, onChange: frozen, disabled: true }),
    );
    await dropOn(named(locked.container, "Context"), payload);
    expect(frozen).not.toHaveBeenCalled();
  });
});

describe("a panel nobody may edit", () => {
  it("disables every control it still shows", async () => {
    const agent = withContext(
      withSearchTool(),
      nodeOutputContext("search", "text"),
    );
    const { container } = await mount(
      panel({ agent, onChange: vi.fn(), disabled: true }),
    );

    const checkboxes = container.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    expect(checkboxes).toHaveLength(6);
    for (const checkbox of checkboxes) expect(checkbox.disabled).toBe(true);

    const triggers =
      container.querySelectorAll<HTMLButtonElement>('[role="combobox"]');
    expect(triggers).toHaveLength(2);
    for (const trigger of triggers) expect(trigger.disabled).toBe(true);

    const buttons = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].filter((button) => button.getAttribute("role") !== "combobox");
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button.disabled).toBe(true);
  });
});
