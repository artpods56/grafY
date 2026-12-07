import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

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

  it("draws areas, Tasks, draggable rows and the engines with their marks", () => {
    const html = render({ canInsert: true, onAddNode: () => undefined });

    expect(html).toContain("Documents");
    expect(html).toContain("Read text from a document");
    expect(html).toContain("Turn scanned pages into text.");
    expect(html).toContain('data-node-key="ocr.read_document@1"');
    expect(html).toContain('draggable="true"');
    expect(html).toContain("data-provider-icon");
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
