// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NodeRegistry, NodeSpec } from "@/lib/api";

import {
  artifactPortFixture,
  nodeSpecFixture,
  packFixture,
  servicePortFixture,
  taskFixture,
} from "../../../test-fixtures";
import type { PanelContext } from "../panel-module";

import { NodesPanel } from "./NodesPanel";
import { enginesFor, nodesPanelModel } from "./nodes-panel-model";

const OCR = { id: "ocr.document", version: 1 };

function spec(
  operatorId: string,
  title: string,
  taskSlugs: string[],
  options: Partial<NodeSpec> = {},
): NodeSpec {
  return nodeSpecFixture({
    operator_id: operatorId,
    title,
    description: `${title}, described`,
    task_slugs: taskSlugs,
    ...options,
  });
}

function registry(): NodeRegistry {
  return {
    areas: [
      { slug: "documents", title: "Documents" },
      { slug: "maps", title: "Maps & GIS" },
      { slug: "quality", title: "Quality" },
    ],
    tasks: [
      taskFixture({
        slug: "read_document",
        title: "Read text from a document",
        description: "Turn scanned pages into text.",
        operator_ids: ["ocr.read_document", "text.transliterate"],
        assembly: ["ocr.read_document"],
        engine_contracts: [OCR],
      }),
      taskFixture({
        slug: "read_map_labels",
        title: "Read map labels",
        area: "maps",
        operator_ids: ["text.transliterate"],
      }),
      taskFixture({
        slug: "score_results",
        title: "Score results",
        area: "quality",
        catalog_visible: false,
      }),
    ],
    packs: [packFixture()],
    plugins: [
      { slug: "test", title: "Test", origin: "builtin", entry_kind: "plugin" },
    ],
    artifact_types: [
      {
        key: { id: "scalar.text", schema_version: 1 },
        title: "Text",
        preview_kind: "text",
        payload_schema: {},
        field_projections: [],
        bundle: { format: "inline-json", version: 1 },
      },
    ],
    artifact_conversions: [],
    service_contracts: [],
    nodes: [
      spec("text.transliterate", "Transliterate Cyrillic", [
        "read_document",
        "read_map_labels",
      ]),
      spec("ocr.read_document", "Document OCR", ["read_document"], {
        inputs: [
          servicePortFixture({
            name: "engine",
            direction: "input",
            service_contracts: [OCR],
          }),
        ],
        outputs: [
          artifactPortFixture({
            name: "text",
            direction: "output",
            shape: "many",
            accepted_shapes: ["many"],
          }),
        ],
      }),
      spec("mistral.ocr.provider", "Mistral OCR", ["read_document"], {
        role: "provider",
        outputs: [
          servicePortFixture({
            name: "engine",
            direction: "output",
            service_contracts: [OCR],
          }),
        ],
      }),
      spec("eval.text", "Evaluate text", ["score_results"]),
      spec("hidden.op", "Hidden", ["read_document"], {
        catalog_visible: false,
      }),
    ],
  };
}

function shape(model: ReturnType<typeof nodesPanelModel>) {
  return model.areas.map(({ area, tasks }) => [
    area.slug,
    tasks.map(({ task, operators, engines }) => [
      task.slug,
      operators.map((node) => node.operator_id),
      engines.map((node) => node.operator_id),
    ]),
  ]);
}

describe("nodes panel model", () => {
  it("lays visible Tasks out by area, in each Task's order", () => {
    const model = nodesPanelModel(registry(), "");

    expect(shape(model)).toEqual([
      [
        "documents",
        [
          [
            "read_document",
            ["ocr.read_document", "text.transliterate"],
            ["mistral.ocr.provider"],
          ],
        ],
      ],
      ["maps", [["read_map_labels", ["text.transliterate"], []]]],
    ]);
    // Transliterate shows under both Tasks but counts once.
    expect(model.total).toBe(3);
  });

  it("keeps a whole Task its own title answers, and only matching nodes otherwise", () => {
    expect(shape(nodesPanelModel(registry(), "map labels"))).toEqual([
      ["maps", [["read_map_labels", ["text.transliterate"], []]]],
    ]);

    const model = nodesPanelModel(registry(), "mistral");
    expect(shape(model)).toEqual([
      ["documents", [["read_document", [], ["mistral.ocr.provider"]]]],
    ]);
    expect([model.shown, model.total]).toEqual([1, 3]);
  });

  it("names the engines a node runs on by the contract it takes", () => {
    const reg = registry();
    const ocr = reg.nodes.find(
      (node) => node.operator_id === "ocr.read_document",
    )!;
    expect(enginesFor(ocr, reg).map((node) => node.title)).toEqual([
      "Mistral OCR",
    ]);
  });
});

describe("NodesPanel", () => {
  function render(nodes?: PanelContext["nodes"]) {
    const context: PanelContext = {
      workspaceId: "w",
      projectId: "p",
      graphId: "g",
      nodeTitles: {},
      registry: registry(),
      canSave: true,
      refreshToken: 0,
      nodes,
    };
    return renderToStaticMarkup(<NodesPanel {...context} />);
  }

  it("draws areas and folded Tasks, without the hidden ones", () => {
    const html = render({ canInsert: true, onAddNode: () => undefined });

    expect(html).toContain("Documents");
    expect(html).toContain("Read text from a document");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-node-key="ocr.read_document@1"');
    expect(html).not.toContain("Evaluate text");
  });

  it("offers nothing to drag to a person who can't edit", () => {
    const html = render({
      canInsert: false,
      insertDisabledReason: "View only",
      onAddNode: () => undefined,
    });
    expect(html).not.toContain('draggable="true"');
  });
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("NodesPanel clusters", () => {
  let container: HTMLDivElement | null = null;
  let root: ReturnType<typeof createRoot> | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
  });

  function mount(nodes: PanelContext["nodes"]) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root!.render(
        <NodesPanel
          workspaceId="w"
          projectId="p"
          graphId="g"
          nodeTitles={{}}
          registry={registry()}
          canSave
          refreshToken={0}
          nodes={nodes}
        />,
      ),
    );
    return container;
  }

  function open(host: HTMLElement, slug: string) {
    const button = host.querySelector<HTMLButtonElement>(
      `[data-task="${slug}"] > button`,
    )!;
    act(() => button.click());
  }

  it("unfolds a Task with an assembly into its cluster, the rest below", () => {
    const onPlaceAssembly = vi.fn();
    const host = mount({
      canInsert: true,
      onAddNode: () => undefined,
      onPlaceAssembly,
    });
    open(host, "read_document");

    const cards = [...host.querySelectorAll("[data-cluster-card]")].map(
      (card) => card.getAttribute("data-cluster-card"),
    );
    expect(cards).toEqual(["ocr.read_document:engine", "ocr.read_document"]);
    expect(host.querySelectorAll("[data-cluster-pipe]")).toHaveLength(1);
    expect(host.textContent).toContain("Also in this task");
    expect(host.textContent).toContain("Transliterate Cyrillic");

    const place = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("Place all"),
    )!;
    expect(place.getAttribute("draggable")).toBe("true");
    act(() => place.click());
    expect(onPlaceAssembly).toHaveBeenCalledOnce();
    expect(
      onPlaceAssembly.mock.calls[0]![0].parts.map(
        (part: { key: string }) => part.key,
      ),
    ).toEqual(["ocr.read_document:engine", "ocr.read_document"]);
  });

  it("keeps the rows for a Task without an assembly", () => {
    const host = mount({ canInsert: true, onAddNode: () => undefined });
    open(host, "read_map_labels");
    expect(host.querySelector("[data-task-cluster]")).toBeNull();
    expect(
      host.querySelector('[data-node-key="text.transliterate@1"]'),
    ).not.toBeNull();
  });

  it("offers nothing to drag or place to a person who can't edit", () => {
    const host = mount({
      canInsert: false,
      insertDisabledReason: "View only",
      onAddNode: () => undefined,
      onPlaceAssembly: () => undefined,
    });
    open(host, "read_document");
    expect(host.querySelector('[draggable="true"]')).toBeNull();
  });
});
