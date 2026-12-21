// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ArtifactConversionSpec,
  NodeRegistry,
  NodeSpec,
  PlacedLibraryItem,
  Port,
} from "@/lib/api";
import {
  artifactPortFixture,
  nodeSpecFixture,
  packFixture,
  taskFixture,
  servicePortFixture,
} from "../test-fixtures";
import { artifactCardOutputPort } from "../artifacts/artifact-connections";
import {
  artifactDropCommands,
  artifactDropPayload,
} from "../artifacts/artifact-drop";
import { portMetaForPort } from "../authoring/types";
import {
  downstreamCandidatesFromOutput,
  upstreamCandidatesFromInput,
} from "../authoring/node-catalog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

import { DEFAULT_CELL_GLASS_LOOK } from "./cell-look";
import { skeletonFitsOnCanvas } from "./discovery-slot";
import {
  discoveryValuesForPort,
  filterDiscoveryValues,
  newValueForPort,
} from "./discovery-values";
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
    areas: [],
    tasks: [],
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
    slot: { col: 16, row: 12, widthCells: 12, heightCells: 6 },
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
    slot: { col: 16, row: 12, widthCells: 12, heightCells: 6 },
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

describe("CellContextualNodeDiscovery", () => {
  it("places a compatible node from an artifact card with one click", async () => {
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
    const option = [...container.querySelectorAll("button")].find(
      (button) => button.getAttribute("role") === "option",
    );
    option?.focus();

    matches = true;
    await React.act(async () => {
      for (const listener of listeners) listener(new Event("change"));
    });

    expect(document.activeElement).toBe(option);
  });

  function row(title: string) {
    const match = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ].find((button) => button.textContent?.includes(title));
    if (!match) throw new Error(`Missing option ${title}`);
    return match;
  }
  async function press(element: Element, key: string) {
    await React.act(async () => {
      element.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true }),
      );
    });
  }
  async function click(element: HTMLElement) {
    await React.act(async () => element.click());
  }

  it("shows a ghost card with the search in its header and places a node with one click", async () => {
    const onConfirm = vi.fn();
    const { container } = await renderDiscovery({
      sourcePoint: { x: 120, y: 260 },
      onConfirm,
    });
    expect(container.querySelector("[data-discovery-skeleton]")).toBeTruthy();
    expect(
      container.querySelector("[data-discovery-pipe] [stroke-dasharray]"),
    ).toBeNull();
    // Punched wells: the wire ends in the ghost's own well, not a hanging ring.
    expect(
      container.querySelector(
        "[data-discovery-skeleton] [data-discovery-socket] [data-punched-socket=connected]",
      ),
    ).toBeTruthy();
    expect(container.querySelector("[data-discovery-connector]")).toBeNull();
    // The stripe is the ghost's title tab: in the tab's place, hugging its text.
    const stripe = container.querySelector<HTMLElement>(
      "[data-discovery-stripe=search]",
    )!;
    expect(stripe.querySelector('input[role="combobox"]')).toBeTruthy();
    expect(stripe.style).toMatchObject({
      left: `${16 * 25 + 4}px`,
      top: `${12 * 25}px`,
      height: "18px",
    });
    expect(parseFloat(stripe.style.width)).toBeLessThan(292);
    expect(container.querySelector('[role="dialog"]')?.contains(stripe)).toBe(
      false,
    );
    const transform = row("Transform text");
    await React.act(async () => {
      transform.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(container.querySelector("[data-discovery-preview]")).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();
    await click(transform);
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onConfirm.mock.calls[0]?.[2].card.title).toBe("Transform text");
  });

  it("hangs the wire's connector in the gutter when wells are not punched", async () => {
    const { container } = await renderDiscovery({
      sourcePoint: { x: 120, y: 260 },
      look: { ...DEFAULT_CELL_GLASS_LOOK, well: "recessed" },
    });
    expect(
      container.querySelector("[data-discovery-connector] circle"),
    ).toBeTruthy();
    expect(container.querySelector("[data-discovery-socket]")).toBeNull();
  });

  it.each(["Escape", "Enter"])(
    "leaves %s to the IME in the contextual picker",
    async (key) => {
      const onClose = vi.fn();
      const onConfirm = vi.fn();
      await renderDiscovery({ onClose, onConfirm });
      const input = document.querySelector("input")!;
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        keyCode: 229,
      });

      await React.act(async () => {
        input.dispatchEvent(event);
      });

      expect(event.defaultPrevented).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
      expect(onConfirm).not.toHaveBeenCalled();
    },
  );

  it("highlights the top match, moves with the arrows and places with Enter", async () => {
    const reg = registry();
    const session = sessionFor(reg);
    const onConfirm = vi.fn();
    await renderDiscovery({
      session: {
        ...session,
        candidates: session.candidates.filter(
          (c) => c.spec.title === "Transform text",
        ),
      },
      onConfirm,
    });
    const input = document.querySelector("input")!;
    expect(row("Transform text").getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(
      row("Transform text").id,
    );
    input.focus();
    await press(input, "ArrowDown");
    expect(document.activeElement).toBe(input);
    expect(document.querySelector("[data-discovery-preview]")).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();
    await press(input, "Enter");
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onConfirm.mock.calls[0]?.[2].card.title).toBe("Transform text");
  });

  it("moves the highlight between rows with the arrow keys", async () => {
    const onConfirm = vi.fn();
    await renderDiscovery({ onConfirm });
    const input = document.querySelector("input")!;
    expect(row("Annotate text").getAttribute("aria-selected")).toBe("true");
    await press(input, "ArrowDown");
    expect(row("Transform text").getAttribute("aria-selected")).toBe("true");
    expect(row("Annotate text").getAttribute("aria-selected")).toBe("false");
    await press(input, "ArrowUp");
    await press(input, "ArrowDown");
    await press(input, "Enter");
    expect(onConfirm.mock.calls[0]?.[2].card.title).toBe("Transform text");
  });

  it("places a node with no room at the drop in the nearest free space", async () => {
    const probe = vi.fn();
    await renderDiscovery({ onConfirm: probe });
    await click(row("Transform text"));
    const card = probe.mock.calls[0]?.[2].card;
    expect(card).toBeTruthy();
    for (const [root, container] of roots) {
      await React.act(async () => root.unmount());
      container.remove();
    }
    roots.clear();

    const onConfirm = vi.fn();
    const { container } = await renderDiscovery({ onConfirm, cards: [card] });
    expect(container.textContent).not.toContain("No space");
    await click(row("Transform text"));
    expect(onConfirm).toHaveBeenCalledOnce();
    const placed = onConfirm.mock.calls[0]?.[2];
    expect(skeletonFitsOnCanvas(placed.card, [card])).toBe(true);
    // Moved, its socket and position move with it.
    const dx = (placed.card.col - card.col) * 25;
    const dy = (placed.card.row - card.row) * 25;
    expect(Math.abs(dx) + Math.abs(dy)).toBeGreaterThan(0);
    expect(placed.position).toEqual({
      x: placed.card.col * 25,
      y: placed.card.row * 25,
    });
  });

  it("swaps a placed node from its own title with one click", async () => {
    const reg = registry();
    const onSwap = vi.fn();
    const onConfirm = vi.fn();
    const { container } = await renderDiscovery({
      registry: reg,
      sourcePoint: null,
      onSwap,
      onConfirm,
      session: {
        ...sessionFor(reg),
        sourceEndpoint: { kind: "node" },
        sourcePortTitle: "Annotate text",
        candidates: reg.nodes
          .filter((spec) => spec.title === "Transform text")
          .map((spec) => ({ spec, choices: [] })),
      },
    });
    // No ghost, no pipe: the search sits on the node's own title.
    expect(container.querySelector("[data-discovery-skeleton]")).toBeNull();
    expect(
      container
        .querySelector<HTMLInputElement>("[data-discovery-stripe] input")
        ?.getAttribute("placeholder"),
    ).toBe("Annotate text");
    await click(row("Transform text"));
    expect(onSwap).toHaveBeenCalledOnce();
    expect(onSwap.mock.calls[0]?.[0].spec.title).toBe("Transform text");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("asks which connection to make when a node fits several ways", async () => {
    const onConfirm = vi.fn();
    await renderDiscovery({ onConfirm });
    await click(row("Annotate text"));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(document.querySelector("[data-discovery-preview]")).toBeTruthy();
    const back = [...document.querySelectorAll("footer button")].find(
      (b) => b.textContent === "Back",
    )!;
    await click(back as HTMLButtonElement);
    expect(row("Annotate text").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector("[data-discovery-preview]")).toBeNull();
    await click(row("Annotate text"));
    await click(row("Body"));
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onConfirm.mock.calls[0]?.[1].candidatePort.name).toBe("body");
  });

  it("groups compatible nodes by Task and filters them from the search box", async () => {
    const base = registry();
    const reg = {
      ...base,
      areas: [{ slug: "documents" as const, title: "Documents" }],
      tasks: [taskFixture()],
      packs: [packFixture()],
      nodes: base.nodes.map((n) => ({
        ...n,
        pack_slugs: n.title === "Transform text" ? ["essentials"] : [],
        task_slugs: n.title === "Transform text" ? ["work_with_text"] : [],
      })),
    };
    const { container } = await renderDiscovery({
      registry: reg,
      session: sessionFor(reg),
    });
    expect(
      container.querySelector('[role="group"][aria-label="Work with text"]')
        ?.textContent,
    ).toBe("Work with textTransform text");
    const input = container.querySelector("input")!;
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "annotate");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector('[role="listbox"]')?.textContent).toBe(
      "Annotate text",
    );
    expect(row("Annotate text").getAttribute("aria-selected")).toBe("true");
  });

  it("updates the list mask at the top, middle and bottom of the scroll range", async () => {
    const { container } = await renderDiscovery();
    const list = container.querySelector<HTMLElement>('[role="listbox"]')!;
    Object.defineProperties(list, {
      scrollHeight: { value: 300 },
      clientHeight: { value: 100 },
    });
    for (const [top, above, below] of [
      [0, false, true],
      [50, true, true],
      [200, true, false],
    ] as const) {
      await React.act(async () => {
        list.scrollTop = top;
        list.dispatchEvent(new Event("scroll"));
      });
      expect(list.dataset.fadeTop).toBe(String(above));
      expect(list.dataset.fadeBottom).toBe(String(below));
      expect(list.style.maskImage).toContain("linear-gradient");
    }
  });

  it.each(["drag", "port_prompt"] as const)(
    "uses the same upstream selector for a service %s",
    async (trigger) => {
      const contracts = [{ id: "ocr.document", version: 1 }] as const;
      const input = servicePortFixture({
        name: "engine",
        title: "OCR engine",
        direction: "input",
        service_contracts: contracts,
      });
      const output = servicePortFixture({
        service_contracts: contracts,
        name: "ocr",
        direction: "output",
      });
      const engine = nodeSpecFixture({
        operator_id: "mistral.ocr",
        role: "provider",
        title: "Mistral OCR",
        outputs: [output],
      });
      const reg = { ...registry(), nodes: [engine] };
      const meta = portMetaForPort(input);
      const candidates = upstreamCandidatesFromInput({
        targetPort: input,
        targetMeta: meta,
        registry: reg,
        nodes: reg.nodes,
      });
      const session = {
        ...upstreamSessionFor(reg),
        trigger,
        sourceEndpoint: {
          kind: "port" as const,
          portName: "engine",
          direction: "input" as const,
          meta,
        },
        sourcePortTitle: "OCR engine",
        candidates,
      };
      const onConfirm = vi.fn();
      const { container } = await renderDiscovery({
        session,
        registry: reg,
        sourcePoint: { x: 850, y: 337.5 },
        onConfirm,
      });
      expect(
        container.querySelector('[role="dialog"]')?.getAttribute("aria-label"),
      ).toBe("Connect a node");
      expect(
        container.querySelector('[role="group"][aria-label="Engines"]')
          ?.textContent,
      ).toBe("EnginesMistral OCR");
      expect(container.querySelector("[data-discovery-skeleton]")).toBeTruthy();
      expect(container.querySelector("[data-discovery-pipe]")).toBeTruthy();
      await click(row("Mistral OCR"));
      expect(onConfirm).toHaveBeenCalledOnce();
      expect(onConfirm.mock.calls[0]?.[1].candidatePort.direction).toBe(
        "output",
      );
    },
  );

  it("cancels from outside or Escape, including during route choice", async () => {
    const onClose = vi.fn(),
      onConfirm = vi.fn();
    await renderDiscovery({ onClose, onConfirm });
    const inside = document.querySelector("[data-discovery-skeleton]")!;
    await React.act(async () => {
      inside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    await React.act(async () => {
      document
        .querySelector("[data-discovery-stripe]")!
        .dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
    await click(row("Annotate text"));
    await press(document.querySelector("input")!, "Escape");
    await React.act(async () => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("offers the output-card action in the footer even with no matches", async () => {
    const onPlaceOutputCard = vi.fn();
    const { container } = await renderDiscovery({
      onPlaceOutputCard,
      session: { ...sessionFor(registry()), candidates: [] },
    });
    await click(container.querySelector<HTMLButtonElement>("footer button")!);
    expect(onPlaceOutputCard).toHaveBeenCalledOnce();
  });

  it("raises the list from the header stripe and flips below the card near the top", () => {
    const bounds = { left: 12, top: 12, right: 988, bottom: 750 },
      slot = { left: 204, right: 496, top: 400, bottom: 550 };
    expect(discoveryPopupPosition(slot, bounds, 180, 400)).toMatchObject({
      left: 204,
      top: 216,
      width: 292,
      placement: "above",
    });
    expect(
      discoveryPopupPosition(
        { ...slot, top: 30, bottom: 180 },
        bounds,
        180,
        30,
      ),
    ).toMatchObject({
      left: 204,
      top: 190,
      width: 292,
      placement: "below",
    });
    expect(
      discoveryPopupPosition(
        { ...slot, top: 700, bottom: 850 },
        bounds,
        180,
        700,
      ),
    ).toMatchObject({
      left: 204,
      top: 516,
      width: 292,
      placement: "above",
    });
  });

  it("keeps the selector reachable on compact screens as the visual viewport shrinks", async () => {
    vi.stubGlobal("innerWidth", 320);
    vi.stubGlobal("innerHeight", 480);
    const viewport = new EventTarget();
    vi.stubGlobal(
      "visualViewport",
      Object.assign(viewport, { height: 480, offsetTop: 0 }),
    );
    const { container } = await renderDiscovery();
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.style.width).toBe("292px");
    expect(dialog.style.top).toContain("safe-area-inset-top");
    await React.act(async () => {
      Object.assign(viewport, { height: 230 });
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(
      parseFloat(dialog.style.maxHeight.replace("min(", "")),
    ).toBeLessThanOrEqual(150);
  });
});

// --- Values a wire off an input can take: a new scalar, a Library artifact ---

function libraryItem(
  id: string,
  name: string,
  artifactType: string,
): PlacedLibraryItem {
  return {
    artifact: {
      artifact_id: id,
      artifact_type: artifactType,
      schema_version: 1,
      content_type: "text/plain",
      byte_size: 12,
      sha256: `hash-${id}`,
      content_url: `/v1/artifacts/${id}/content`,
      download_formats: [],
      metadata: {},
    },
    name,
    provenance: {
      source: "upload",
      call_path: [],
      saved_at: "2026-09-11T12:00:00Z",
      original_filename: name,
    },
    folder_id: null,
  };
}

function conversion(source: string, target: string): ArtifactConversionSpec {
  return {
    key: { id: `${source}-to-${target}`, version: 1 },
    source_artifact_type: { id: source, schema_version: 1 },
    target_artifact_type: { id: target, schema_version: 1 },
    title: `${source} → ${target}`,
  };
}

/** A text input fed by a text writer, or by an integer counter converted. */
function scalarRegistry(): NodeRegistry {
  const base = registry();
  return {
    ...base,
    artifact_types: [
      ...base.artifact_types,
      {
        key: { id: "scalar.integer", schema_version: 1 },
        title: "Number",
        preview_kind: "text",
        bundle: { format: "inline-json", version: 1 },
        payload_schema: {},
        field_projections: [],
      },
    ],
    artifact_conversions: [
      conversion("scalar.integer", "scalar.text"),
      conversion("file.txt", "scalar.text"),
    ],
    nodes: [
      node(
        "text.count",
        "Count items",
        [],
        [port("count", "output", "scalar.integer")],
      ),
      node("text.write", "Write text", [], [port("text", "output")]),
    ],
  };
}

function valueSession(catalog: NodeRegistry): ContextualDiscoverySession {
  const target = port("instructions", "input");
  return {
    ...upstreamSessionFor(catalog),
    sourcePortTitle: "Instructions",
    values: discoveryValuesForPort({
      port: target,
      libraryItems: [
        libraryItem("notes", "notes.txt", "scalar.text"),
        libraryItem("readme", "readme.txt", "file.txt"),
        libraryItem("sheet", "sheet.csv", "file.csv"),
      ],
      bindings: {},
      conversions: catalog.artifact_conversions,
      catalog: catalog.artifact_types,
    }),
  };
}

function optionLabels(container: Element) {
  return Array.from(
    container.querySelectorAll<HTMLElement>('[role="option"]'),
  ).map((option) => option.textContent);
}

describe("CellContextualNodeDiscovery: values for an input", () => {
  it("offers a new value of the port's scalar type first, by its catalog name", async () => {
    const catalog = scalarRegistry();
    const onPickValue = vi.fn();
    const { container } = await renderDiscovery({
      registry: catalog,
      session: valueSession(catalog),
      onPickValue,
    });
    const create = container.querySelector<HTMLButtonElement>(
      '[data-discovery-value="new"]',
    );
    expect(create?.textContent).toBe("New Text");
    expect(
      create?.closest("[data-discovery-section]")?.getAttribute("aria-label"),
    ).toBe("Value");
    expect(optionLabels(container)[0]).toBe("New Text");

    await React.act(async () => create?.click());
    expect(onPickValue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "new",
        artifactType: { id: "scalar.text", schema_version: 1 },
      }),
    );
  });

  it("never offers a new value for a type a person cannot type in", () => {
    const catalog = scalarRegistry();
    expect(
      newValueForPort(
        port("rows", "input", "table.data"),
        catalog.artifact_types,
      ),
    ).toBeNull();
    expect(
      newValueForPort(
        port("count", "input", "scalar.integer"),
        catalog.artifact_types,
      )?.label,
    ).toBe("New Number");
  });

  it("offers a new Answer format, blank or from a starter, for an input that takes one", () => {
    const values = discoveryValuesForPort({
      port: port("json_schema", "input", "json.schema"),
      libraryItems: [],
      bindings: {},
      conversions: [],
      catalog: [
        {
          key: { id: "json.schema", schema_version: 1 },
          title: "Answer format",
        },
      ],
    });
    expect(values.create).toMatchObject({
      label: "New Answer format",
      artifactType: { id: "json.schema", schema_version: 1 },
    });
    expect(
      filterDiscoveryValues(values, "").map((option) => option.label),
    ).toEqual(["New Answer format", "Named entities", "Document with lists"]);
    expect(
      filterDiscoveryValues(values, "entities").map((option) => option.label),
    ).toEqual(["Named entities"]);
  });

  it("offers no starter for a typed value", () => {
    const catalog = scalarRegistry();
    expect(valueSession(catalog).values?.starters).toEqual([]);
  });

  it("lists the Library artifacts the port takes, exact ones before converted, and filters them", async () => {
    const catalog = scalarRegistry();
    const onPickValue = vi.fn();
    const { container } = await renderDiscovery({
      registry: catalog,
      session: valueSession(catalog),
      onPickValue,
    });
    const library = Array.from(
      container.querySelectorAll<HTMLElement>(
        '[data-discovery-value="library"]',
      ),
    );
    // The CSV converts to nothing the port takes, so it is not offered.
    expect(library.map((row) => row.textContent)).toEqual([
      "notes.txtText",
      "readme.txtfile.txt@1",
    ]);
    expect(
      library[0]
        ?.closest("[data-discovery-section]")
        ?.getAttribute("aria-label"),
    ).toBe("Library");

    await React.act(async () => library[1]?.click());
    expect(onPickValue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "library",
        artifactId: "readme",
        converted: true,
      }),
    );

    const search =
      container.querySelector<HTMLInputElement>('[role="combobox"]');
    await React.act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(search, "notes");
      search?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(
      Array.from(container.querySelectorAll("[data-discovery-value]")).map(
        (row) => row.textContent,
      ),
    ).toEqual(["notes.txtText"]);
  });

  it("ranks nodes that produce the port's type ahead of ones that only convert to it", async () => {
    const catalog = scalarRegistry();
    const { container } = await renderDiscovery({
      registry: catalog,
      session: upstreamSessionFor(catalog),
    });
    // Alphabetically Count items would come first; it only reaches text
    // through integer → text.
    expect(optionLabels(container)).toEqual(["Write text", "Count items"]);
  });

  it("draws no value rows without a handler to place them", async () => {
    const catalog = scalarRegistry();
    const { container } = await renderDiscovery({
      registry: catalog,
      session: valueSession(catalog),
    });
    expect(container.querySelector("[data-discovery-value]")).toBeNull();
  });
});
