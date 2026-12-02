// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";
import { artifactPortFixture, nodeSpecFixture } from "../test-fixtures";
import {
  artifactCardOutputPort,
  artifactDiscoverySourceTitle,
} from "../artifacts/artifact-connections";
import {
  artifactDropCommands,
  artifactDropPayload,
} from "../artifacts/artifact-drop";
import { portMetaForPort } from "../authoring/types";
import {
  catalogNodeKey,
  downstreamCandidatesFromOutput,
  upstreamCandidatesFromInput,
} from "../authoring/node-catalog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

import {
  CellContextualNodeDiscovery,
  discoveryPopupPosition,
  type ContextualDiscoverySession,
} from "./ContextualNodeDiscovery";

const roots = new Map<Root, HTMLElement>();

beforeEach(() => {
  document.documentElement.style.setProperty(
    "--grafy-mobile-overlay-top",
    "68px",
  );
});

function port(
  name: string,
  direction: Port["direction"],
  artifactTypeId = "scalar.text",
): Port {
  return artifactPortFixture({
    name,
    title: name[0]?.toUpperCase() + name.slice(1),
    direction,
    artifact_type: { id: artifactTypeId, schema_version: 1 },
  });
}

function node(
  operatorId: string,
  title: string,
  inputs: readonly Port[],
  outputs: readonly Port[],
): NodeSpec {
  return nodeSpecFixture({
    operator_id: operatorId,
    plugin_slug: "builtin",
    title,
    description: `${title} description`,
    inputs,
    outputs,
  });
}

function registry(): NodeRegistry {
  const textIn = port("text", "input");
  const textOut = port("text", "output");
  const altIn = port("body", "input");
  return {
    packs: [],
    plugins: [
      {
        slug: "builtin",
        title: "Built-in",
        origin: "builtin",
        entry_kind: "plugin",
      },
    ],
    artifact_types: [
      {
        key: { id: "scalar.text", schema_version: 1 },
        title: "Text",
        preview_kind: "text",
        bundle: { format: "inline-json", version: 1 },
        payload_schema: {},
        field_projections: [],
      },
    ],
    artifact_conversions: [],
    nodes: [
      node("text.transform", "Transform text", [textIn], [textOut]),
      node("text.annotate", "Annotate text", [textIn, altIn], [textOut]),
    ],
  };
}

function sessionFor(registryValue: NodeRegistry): ContextualDiscoverySession {
  const source = port("text", "output");
  const sourceMeta = portMetaForPort(source, source.shape);
  const candidates = downstreamCandidatesFromOutput({
    sourcePort: source as Port & { readonly direction: "output" },
    sourceMeta,
    registry: registryValue,
    nodes: registryValue.nodes,
  });
  return {
    sourceNodeId: "source-1",
    sourceEndpoint: {
      kind: "port",
      portName: source.name,
      direction: "output",
      meta: sourceMeta,
    },
    sourcePortTitle: "Text",
    direction: "downstream",
    clientAnchor: { x: 120, y: 140 },
    flowPosition: { x: 400, y: 300 },
    candidates,
    graphId: null,
  };
}

function upstreamSessionFor(
  registryValue: NodeRegistry,
): ContextualDiscoverySession {
  const target = port("text", "input");
  const targetMeta = portMetaForPort(target, target.shape);
  const candidates = upstreamCandidatesFromInput({
    targetPort: target as Port & { readonly direction: "input" },
    targetMeta,
    registry: registryValue,
    nodes: registryValue.nodes,
  });
  return {
    sourceNodeId: "source-1",
    sourceEndpoint: {
      kind: "port",
      portName: target.name,
      direction: "input",
      meta: targetMeta,
    },
    sourcePortTitle: "Text",
    direction: "upstream",
    clientAnchor: { x: 120, y: 140 },
    flowPosition: { x: 400, y: 300 },
    candidates,
    graphId: null,
  };
}

async function renderDiscovery(
  overrides: Partial<
    React.ComponentProps<typeof CellContextualNodeDiscovery>
  > = {},
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.set(root, container);
  const registryValue = registry();
  await React.act(async () => {
    root.render(
      <CellContextualNodeDiscovery
        sourcePoint={null}
        session={overrides.session ?? sessionFor(registryValue)}
        registry={registryValue}
        canInsert
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        {...overrides}
      />,
    );
    await Promise.resolve();
  });
  return { container, root, registry: registryValue };
}

afterEach(async () => {
  for (const [root, container] of roots) {
    await React.act(async () => root.unmount());
    container.remove();
  }
  roots.clear();
  document.body.innerHTML = "";
  document.documentElement.style.removeProperty("--grafy-mobile-overlay-top");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("discovery popup placement", () => {
  const bounds = { left: 12, top: 12, right: 1012, bottom: 756 };
  const drop = {
    anchor: { x: 440, y: 210 },
    width: 260,
    height: 145,
    bounds,
    direction: "downstream" as const,
    source: { left: 60, top: 140, right: 360, bottom: 350 },
    portPrompt: false,
  };

  it("puts the menu edge at a downstream drop", () => {
    expect(discoveryPopupPosition(drop)).toEqual({ left: 440, top: 192 });
  });

  it("stacks the menu near an edge when there is no room on the preferred side", () => {
    expect(
      discoveryPopupPosition({ ...drop, anchor: { x: 920, y: 210 } }),
    ).toEqual({ left: 752, top: 218 });
  });

  it("anchors upstream discovery on the left", () => {
    expect(
      discoveryPopupPosition({ ...drop, direction: "upstream", source: null }),
    ).toEqual({ left: 180, top: 192 });
  });

  it("clears the card and lines up with its service socket", () => {
    expect(
      discoveryPopupPosition({
        ...drop,
        anchor: { x: 642, y: 312 },
        direction: "upstream",
        source: { left: 620, top: 210, right: 920, bottom: 460 },
        portPrompt: true,
        width: 240,
      }),
    ).toEqual({ left: 372, top: 294 });
  });

  it("keeps a near-full-width menu within the mobile viewport", () => {
    expect(
      discoveryPopupPosition({
        ...drop,
        bounds: { left: 12, top: 68, right: 308, bottom: 468 },
        width: 296,
        anchor: { x: 310, y: 390 },
        source: null,
      }),
    ).toEqual({ left: 12, top: 237 });
  });
});

describe("CellContextualNodeDiscovery", () => {
  it("offers compatible nodes from an artifact card without a second card action", async () => {
    const catalog = registry();
    const source = artifactCardOutputPort({
      artifact_id: "page",
      artifact_type: "scalar.text",
      schema_version: 1,
    });
    const candidates = downstreamCandidatesFromOutput({
      sourcePort: source,
      sourceMeta: portMetaForPort(source, source.shape),
      registry: catalog,
      nodes: catalog.nodes,
    });
    const onConfirm = vi.fn();
    const { container } = await renderDiscovery({
      session: {
        ...sessionFor(catalog),
        sourceEndpoint: { kind: "artifact-card" },
        candidates,
      },
      onConfirm,
    });
    expect(container.textContent).not.toContain("Place output card on canvas");
    const candidate = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Transform text"),
    );
    await React.act(async () => candidate?.click());
    expect(onConfirm).toHaveBeenCalledOnce();
    const choice = onConfirm.mock.calls[0]?.[1];
    expect(choice.candidatePort.name).toBe("text");
    const commands = artifactDropCommands(
      artifactDropPayload({
        artifact_id: "page",
        artifact_type: "scalar.text",
        schema_version: 1,
      }),
      { nodeId: "new-node", portName: choice.candidatePort.name, plugId: null },
      choice.candidatePort,
      {},
      { edges: [], origins: [], conversions: [] },
    );
    expect(commands).toEqual([
      expect.objectContaining({
        kind: "add_origin",
        origin: expect.objectContaining({
          to_node: "new-node",
          to_port: "text",
          value: expect.objectContaining({ artifact_id: "page" }),
        }),
      }),
    ]);
  });

  it("heads an artifact-card session with the card contract", async () => {
    const catalog = registry();
    const value = {
      artifact_type: "scalar.text",
      schema_version: 2,
      item_refs: [
        {
          artifact_id: "page",
          artifact_type: "scalar.text",
          schema_version: 2,
        },
      ],
      sequence_id: "sequence-1",
      ordered: true,
      index_key: "order_index",
    };
    const sourcePortTitle = artifactDiscoverySourceTitle(value, [
      { key: { id: "scalar.text", schema_version: 2 }, title: "Text value" },
    ]);
    const { container } = await renderDiscovery({
      session: {
        ...sessionFor(catalog),
        sourceEndpoint: { kind: "artifact-card" },
        sourcePortTitle,
      },
    });
    expect(container.textContent).toContain(`Continue from ${sourcePortTitle}`);
    expect(sourcePortTitle).toBe("List of Text value · v2");
  });

  it.each([
    { matches: true, shouldFocus: true },
    { matches: false, shouldFocus: false },
  ])(
    "focuses search only for fine pointers: $matches",
    async ({ matches, shouldFocus }) => {
      vi.stubGlobal(
        "matchMedia",
        vi.fn(
          (query: string): MediaQueryList =>
            ({
              matches: query === "(pointer: fine)" && matches,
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
      const catalog = registry();
      const session = sessionFor(catalog);
      const candidates = Array.from({ length: 6 }, (_, index) => {
        const candidate = session.candidates[0]!;
        return {
          ...candidate,
          spec: { ...candidate.spec, operator_id: `test.${index}` },
        };
      });
      const { container } = await renderDiscovery({
        session: { ...session, candidates },
      });
      const search = container.querySelector<HTMLInputElement>(
        '[aria-label="Search compatible nodes"]',
      );
      expect(search).not.toBeNull();

      await vi.waitFor(() => {
        expect(document.activeElement === search).toBe(shouldFocus);
      });
    },
  );

  it("does not steal focus when pointer capability changes during a session", async () => {
    let matches = false;
    const listeners = new Set<EventListener>();
    vi.stubGlobal(
      "matchMedia",
      vi.fn(
        (query: string): MediaQueryList =>
          ({
            get matches() {
              return query === "(pointer: fine)" && matches;
            },
            media: query,
            onchange: null,
            addEventListener: ((_type: string, listener: EventListener) => {
              listeners.add(listener);
            }) as MediaQueryList["addEventListener"],
            removeEventListener: ((_type: string, listener: EventListener) => {
              listeners.delete(listener);
            }) as MediaQueryList["removeEventListener"],
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
          }) satisfies MediaQueryList,
      ),
    );
    const { container } = await renderDiscovery();
    const cancelButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel",
    );
    cancelButton?.focus();

    matches = true;
    await React.act(async () => {
      for (const listener of listeners) listener(new Event("change"));
    });

    expect(document.activeElement).toBe(cancelButton);
  });

  it("uses the root mobile overlay token for compact geometry", async () => {
    document.documentElement.style.setProperty(
      "--grafy-mobile-overlay-top",
      "92px",
    );
    vi.stubGlobal("innerWidth", 320);
    vi.stubGlobal("innerHeight", 480);

    const { container } = await renderDiscovery();
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');

    expect(dialog?.style.top).toContain("92px");
    expect(dialog?.style.maxHeight).toContain("376px");
  });

  it("reclamps to visual viewport height changes without a safe-area probe", async () => {
    vi.stubGlobal("innerWidth", 320);
    vi.stubGlobal("innerHeight", 480);
    const viewportEvents = new EventTarget();
    let visualHeight = 480;
    vi.stubGlobal("visualViewport", {
      get height() {
        return visualHeight;
      },
      offsetTop: 0,
      addEventListener: viewportEvents.addEventListener.bind(viewportEvents),
      removeEventListener:
        viewportEvents.removeEventListener.bind(viewportEvents),
    });
    const { container } = await renderDiscovery();
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.style.maxHeight).toContain("400px");

    await React.act(async () => {
      visualHeight = 300;
      viewportEvents.dispatchEvent(new Event("resize"));
      await Promise.resolve();
    });

    expect(dialog?.style.maxHeight).toContain("220px");
    expect(dialog?.style.top).toContain("safe-area-inset-top");
  });

  it("creates immediately when a candidate has one route", async () => {
    const onConfirm = vi.fn();
    await renderDiscovery({ onConfirm });

    const replace = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Transform text"),
    );
    expect(replace).toBeTruthy();
    await React.act(async () => replace?.click());

    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onConfirm.mock.calls[0]?.[0].spec.operator_id).toBe(
      "text.transform",
    );
  });

  it("requires a second step when multiple routes exist", async () => {
    const onConfirm = vi.fn();
    await renderDiscovery({ onConfirm });

    const annotate = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Annotate text"),
    );
    await React.act(async () => annotate?.click());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Connect Annotate text");
    // Step two stays a list of options, not a strip of loose buttons.
    expect(
      [...document.querySelectorAll('[role="listbox"] [role="option"]')].some(
        (option) => option.textContent?.includes("Body"),
      ),
    ).toBe(true);

    const bodyRoute = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Body"),
    );
    await React.act(async () => bodyRoute?.click());
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onConfirm.mock.calls[0]?.[1].candidatePort.name).toBe("body");
  });

  it("shows a compact list without search or a ghost card", async () => {
    await renderDiscovery();

    expect(document.body.textContent).toContain("Transform text description");
    expect(document.body.textContent).toContain("Annotate text description");
    expect(document.body.textContent).not.toContain("Built-in ·");
    // The shared Button carries the listbox semantics it was handed.
    const options = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="listbox"] [role="option"]',
      ),
    ];
    expect(options.map((option) => option.tagName)).toEqual([
      "BUTTON",
      "BUTTON",
    ]);
    expect(
      options.filter(
        (option) => option.getAttribute("aria-selected") === "true",
      ),
    ).toHaveLength(1);
    expect(
      document.querySelector('input[type="text"], input[aria-label]'),
    ).toBeNull();
    expect(document.querySelector("[data-discovery-preview]")).toBeNull();
    expect(
      document.querySelector<HTMLElement>('[role="dialog"]')?.style.width,
    ).toBe("260px");
  });

  it("closes on Escape without confirming", async () => {
    const onClose = vi.fn();
    const { container } = await renderDiscovery({ onClose });
    const option =
      container.querySelector<HTMLButtonElement>('[role="option"]');
    if (!option) throw new Error("Missing option");
    option.addEventListener("keydown", (event) => event.stopPropagation());
    await React.act(async () => {
      option.focus();
      option.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("upstream drag offers nodes whose outputs feed the input", async () => {
    const onConfirm = vi.fn();
    const registryValue = registry();
    await renderDiscovery({
      session: upstreamSessionFor(registryValue),
      onConfirm,
    });

    expect(document.body.textContent).toContain("Continue from Text");
    expect(document.body.textContent).toContain("Transform text");
    expect(document.body.textContent).toContain("Annotate text");

    const replace = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Transform text"),
    );
    await React.act(async () => replace?.click());

    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onConfirm.mock.calls[0]?.[0].spec.operator_id).toBe(
      "text.transform",
    );
    expect(onConfirm.mock.calls[0]?.[1].candidatePort.direction).toBe("output");
  });

  it("asks which engine and shows what each one can produce", async () => {
    const registryValue = registry();
    const session = upstreamSessionFor(registryValue);
    const transform = session.candidates.find(
      (candidate) => candidate.spec.operator_id === "text.transform",
    );
    const annotate = session.candidates.find(
      (candidate) => candidate.spec.operator_id === "text.annotate",
    );
    if (!transform || !annotate) throw new Error("missing engine candidates");
    await renderDiscovery({
      session: {
        ...session,
        sourcePortTitle: "OCR engine",
        trigger: "port_prompt",
        engineRows: {
          [catalogNodeKey(transform.spec)]: {
            pills: ["Boxes on the page"],
            readiness: "Ready (local)",
          },
          [catalogNodeKey(annotate.spec)]: {
            pills: ["Text blocks"],
            readiness: "Needs API key",
          },
        },
      },
      onPlaceOutputCard: () => {},
      sourcePoint: { x: 400, y: 300 },
    });

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.getAttribute("aria-label")).toBe("Choose OCR engine");
    expect(dialog?.style.width).toBe("240px");
    expect(document.body.textContent).toContain("Choose OCR engine");
    expect(document.body.textContent).toContain("2 engines");
    expect(document.body.textContent).not.toContain("Continue from");
    expect(document.body.textContent).not.toContain("Place output card");
    expect(
      document.querySelector('[data-engine-pill="Boxes on the page"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-engine-readiness="Needs API key"]')
        ?.textContent,
    ).toBe("Needs API key");
    expect(
      document.querySelector('[data-engine-readiness="Ready (local)"]')
        ?.textContent,
    ).toBe("Ready (local)");

    expect(dialog?.querySelector("input")).toBeNull();
    expect(dialog?.textContent).toContain("Transform text description");
    expect(dialog?.textContent).toContain("Annotate text description");
    expect(document.querySelector("[data-discovery-pipe]")).toBeNull();
    expect(document.querySelector("[data-discovery-preview]")).toBeNull();
  });

  it("shows the same engine rows when the wire drops on empty canvas", async () => {
    const registryValue = registry();
    const session = upstreamSessionFor(registryValue);
    const transform = session.candidates.find(
      (candidate) => candidate.spec.operator_id === "text.transform",
    );
    const annotate = session.candidates.find(
      (candidate) => candidate.spec.operator_id === "text.annotate",
    );
    if (!transform || !annotate) throw new Error("missing engine candidates");
    await renderDiscovery({
      session: {
        ...session,
        sourcePortTitle: "OCR engine",
        trigger: "drag",
        engineRows: {
          [catalogNodeKey(transform.spec)]: {
            pills: ["Boxes on the page"],
            readiness: "Ready (local)",
          },
          [catalogNodeKey(annotate.spec)]: {
            pills: ["Text blocks"],
            readiness: "Workspace key ready",
          },
        },
      },
      sourcePoint: { x: 120, y: 260 },
    });

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.getAttribute("aria-label")).toBe("Continue from OCR engine");
    expect(dialog?.textContent).toContain("Transform text description");
    expect(dialog?.textContent).toContain("Annotate text description");
    expect(
      document.querySelector('[data-engine-pill="Boxes on the page"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-engine-pill="Text blocks"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-engine-readiness="Ready (local)"]')
        ?.textContent,
    ).toBe("Ready (local)");
    expect(
      document.querySelector('[data-engine-readiness="Workspace key ready"]')
        ?.textContent,
    ).toBe("Workspace key ready");
    expect(document.querySelector("[data-discovery-pipe]")).not.toBeNull();
  });

  it("reserves bottom dock clearance on short landscape viewports", async () => {
    const prevWidth = window.innerWidth;
    const prevHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 844,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 390,
    });
    try {
      await renderDiscovery();
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog).not.toBeNull();
      const top = Number.parseFloat(dialog!.style.top);
      const maxHeight = Number.parseFloat(dialog!.style.maxHeight);
      expect(top).toBe(12);
      expect(maxHeight).toBe(306);
      expect(top + maxHeight).toBeLessThanOrEqual(318);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: prevWidth,
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: prevHeight,
      });
    }
  });

  it("renders the discovery preview connection as a canvas pipe without a dashed stroke", async () => {
    await renderDiscovery({ sourcePoint: { x: 120, y: 260 } });
    const pipeSvg = document.querySelector<SVGSVGElement>(
      '[data-discovery-pipe="true"]',
    );
    expect(pipeSvg).not.toBeNull();
    expect(pipeSvg!.querySelector('[data-strands="1"]')).not.toBeNull();
    expect(pipeSvg!.innerHTML).not.toContain("stroke-dasharray");
  });
});
