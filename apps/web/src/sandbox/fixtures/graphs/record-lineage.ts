import type { ArtifactCardValue } from "@/features/workbench/artifacts/artifact-card";
import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
} from "@/features/workbench/artifacts/artifact-viewer";
import {
  createWorkflowNodeData,
  type WorkflowEdge,
  type WorkflowNode,
} from "@/features/workbench/authoring/types";
import type { StageFlowGraphData } from "@/features/workbench/shell/stage/stage-flow-model";
import type { StageStepOrigin } from "@/features/workbench/shell/stage/stage-sources";
import type { PaneSource } from "@/features/workbench/shell/stage/stage-types";
import type { NodeSpec, Port } from "@/lib/api";

/**
 * The record-lineage demo (`Gubernia Mohylewska`) as the Stage reads it: the
 * register of volosts (`Spis wołości`) read by OCR, the map sheets read by
 * text detection and recognition, both matched by place name, the matches
 * reviewed, and the result composed onto a map with the sheets as a raster.
 * Titles and port names follow the demo's operators; the evaluation corner of
 * the demo canvas is left out. A step whose outputs are mapped over a list
 * declares them as List[T] here, as the canvas shows them.
 */

interface PortDraft {
  readonly name: string;
  readonly title: string;
  readonly type: string;
  readonly list?: boolean;
  readonly service?: boolean;
}

function port(direction: Port["direction"], draft: PortDraft): Port {
  const shape = draft.list ? "many" : "one";
  return {
    name: draft.name,
    title: draft.title,
    direction,
    kind: draft.service ? "service" : "artifact",
    shape,
    accepted_shapes: [shape],
    artifact_type: draft.service ? null : { id: draft.type, schema_version: 1 },
    instance_plugs: false,
    variadic: false,
    required: true,
  };
}

function spec(
  operatorId: string,
  title: string,
  inputs: readonly PortDraft[],
  outputs: readonly PortDraft[],
): NodeSpec {
  const provider = outputs.length > 0 && outputs.every((out) => out.service);
  return {
    operator_id: operatorId,
    operator_version: 1,
    role: provider ? "provider" : "operator",
    title,
    description: "",
    origin: "builtin",
    plugin_slug: "sandbox",
    pack_slugs: [],
    task_slugs: [],
    config_schema: {},
    input_schema: {},
    output_schema: {},
    inputs: inputs.map((draft) => port("input", draft)),
    outputs: outputs.map((draft) => port("output", draft)),
    runnable: true,
    catalog_visible: true,
  };
}

function step(id: string, y: number, nodeSpec: NodeSpec): WorkflowNode {
  return {
    id,
    position: { x: 0, y },
    data: createWorkflowNodeData(nodeSpec),
  };
}

const TABLE = "table.data";

const nodes: readonly WorkflowNode[] = [
  // The register: scans, OCR, tables, one transliterated table.
  step(
    "mistral",
    50,
    spec(
      "mistral.ocr.provider",
      "Mistral OCR",
      [],
      [{ name: "engine", title: "Engine", type: "", service: true }],
    ),
  ),
  step(
    "read_pages",
    275,
    spec(
      "ocr.read_document",
      "Read document",
      [
        { name: "document", title: "Document", type: "image.raster" },
        { name: "engine", title: "Engine", type: "", service: true },
      ],
      [
        {
          name: "markdown",
          title: "Markdown",
          type: "text.markdown",
          list: true,
        },
      ],
    ),
  ),
  step(
    "extract_pages",
    275,
    spec(
      "table.extract_from_markdown",
      "Extract tables",
      [{ name: "markdown", title: "Markdown", type: "text.markdown" }],
      [{ name: "table", title: "Table", type: TABLE, list: true }],
    ),
  ),
  step(
    "concat_wykaz",
    275,
    spec(
      "table.concat",
      "Concatenate tables",
      [{ name: "tables", title: "Tables", type: TABLE, list: true }],
      [{ name: "table", title: "Table", type: TABLE }],
    ),
  ),
  step(
    "translit_wykaz",
    350,
    spec(
      "table.transliterate_cyrillic",
      "Transliterate Cyrillic",
      [{ name: "table", title: "Table", type: TABLE }],
      [{ name: "table", title: "Table", type: TABLE }],
    ),
  ),
  // The map sheets: detect, clean, read, georeference, one OCR table.
  step(
    "yolo26",
    2700,
    spec(
      "ocr.yolo26_text_provider",
      "YOLO text detector",
      [],
      [{ name: "detector", title: "Detector", type: "", service: true }],
    ),
  ),
  step(
    "detect_sheets",
    2625,
    spec(
      "ocr.detect_tiff_text",
      "Detect text",
      [
        { name: "tiff", title: "TIFF", type: "file.tiff" },
        { name: "detector", title: "Detector", type: "", service: true },
      ],
      [
        {
          name: "regions",
          title: "Regions",
          type: "ocr.document_result",
          list: true,
        },
      ],
    ),
  ),
  step(
    "postprocess_sheets",
    2525,
    spec(
      "ocr.postprocess_tiff_regions",
      "Clean up regions",
      [{ name: "regions", title: "Regions", type: "ocr.document_result" }],
      [
        {
          name: "regions",
          title: "Regions",
          type: "ocr.document_result",
          list: true,
        },
      ],
    ),
  ),
  step(
    "gemma4_ocr",
    2600,
    spec(
      "llm.crop_reader.provider",
      "Gemma crop reader",
      [],
      [{ name: "recognizer", title: "Recognizer", type: "", service: true }],
    ),
  ),
  step(
    "recognize_sheets",
    2525,
    spec(
      "ocr.recognize_tiff_text",
      "Recognize text",
      [
        { name: "regions", title: "Regions", type: "ocr.document_result" },
        { name: "recognizer", title: "Recognizer", type: "", service: true },
      ],
      [
        {
          name: "text",
          title: "Text",
          type: "ocr.document_result",
          list: true,
        },
      ],
    ),
  ),
  step(
    "filter_sheets",
    2500,
    spec(
      "ocr.filter_tiff_readings",
      "Filter readings",
      [{ name: "text", title: "Text", type: "ocr.document_result" }],
      [
        {
          name: "text",
          title: "Text",
          type: "ocr.document_result",
          list: true,
        },
      ],
    ),
  ),
  step(
    "georeference_sheets",
    2525,
    spec(
      "ocr.georeference_places",
      "Georeference places",
      [{ name: "text", title: "Text", type: "ocr.document_result" }],
      [{ name: "places", title: "Places", type: TABLE, list: true }],
    ),
  ),
  step(
    "concat_ocr",
    2525,
    spec(
      "table.concat",
      "Concatenate tables",
      [{ name: "tables", title: "Tables", type: TABLE, list: true }],
      [{ name: "table", title: "Table", type: TABLE }],
    ),
  ),
  step(
    "translit_ocr",
    2525,
    spec(
      "table.transliterate_cyrillic",
      "Transliterate Cyrillic",
      [{ name: "table", title: "Table", type: TABLE }],
      [{ name: "table", title: "Table", type: TABLE }],
    ),
  ),
  // Matching and review.
  step(
    "match_places",
    1425,
    spec(
      "table.match_places",
      "Match place names",
      [
        { name: "reference", title: "Reference place table", type: TABLE },
        {
          name: "candidates",
          title: "OCR candidate place table",
          type: TABLE,
        },
      ],
      [{ name: "matched", title: "Matched places table", type: TABLE }],
    ),
  ),
  step(
    "review",
    1275,
    spec(
      "table.apply_decisions",
      "Review decisions",
      [{ name: "items", title: "Items", type: TABLE }],
      [
        { name: "resolved", title: "Resolved table", type: TABLE },
        { name: "decisions", title: "Verified decisions", type: TABLE },
      ],
    ),
  ),
  // The map: three vector layers and a raster mosaic, collected and composed.
  ...(
    [
      ["points", 1475],
      ["boxes", 800],
      ["all_ocr", 2525],
    ] as const
  ).flatMap(([key, y]) => [
    step(
      `to_features_${key}`,
      y,
      spec(
        "gis.table.to_features",
        "Table to geo features",
        [{ name: "table", title: "Table", type: TABLE }],
        [
          {
            name: "features",
            title: "Features",
            type: "geo.feature_collection",
          },
        ],
      ),
    ),
    step(
      `layer_${key}`,
      y,
      spec(
        "gis.map.vector_layer",
        "Vector layer",
        [
          {
            name: "features",
            title: "Features",
            type: "geo.feature_collection",
          },
        ],
        [{ name: "layer", title: "Layer", type: "geo.map_layer" }],
      ),
    ),
  ]),
  step(
    "layer_pgm_mosaic",
    600,
    spec(
      "gis.map.raster_mosaic",
      "Raster mosaic",
      [{ name: "rasters", title: "Rasters", type: "file.tiff", list: true }],
      [{ name: "layer", title: "Layer", type: "geo.map_layer" }],
    ),
  ),
  step(
    "collect_map_layers",
    550,
    spec(
      "sequence.collect",
      "Collect",
      [{ name: "items", title: "Items", type: "geo.map_layer" }],
      [{ name: "items", title: "Items", type: "geo.map_layer", list: true }],
    ),
  ),
  step(
    "compose_map",
    550,
    spec(
      "gis.map.compose",
      "Compose map",
      [{ name: "layers", title: "Layers", type: "geo.map_layer", list: true }],
      [{ name: "map", title: "Map", type: "geo.map_document" }],
    ),
  ),
];

function wire(
  source: string,
  sourcePort: string,
  target: string,
  targetPort: string,
  collectionMode: "direct" | "map" = "direct",
): WorkflowEdge {
  return {
    id: `${source}.${sourcePort}->${target}.${targetPort}`,
    source,
    sourcePort,
    target,
    targetPort,
    data: { enabled: true, collectionMode, conversionPath: [] },
  };
}

const edges: readonly WorkflowEdge[] = [
  wire("mistral", "engine", "read_pages", "engine"),
  wire("read_pages", "markdown", "extract_pages", "markdown", "map"),
  wire("extract_pages", "table", "concat_wykaz", "tables"),
  wire("concat_wykaz", "table", "translit_wykaz", "table"),
  wire("yolo26", "detector", "detect_sheets", "detector"),
  wire("detect_sheets", "regions", "postprocess_sheets", "regions", "map"),
  wire("postprocess_sheets", "regions", "recognize_sheets", "regions", "map"),
  wire("gemma4_ocr", "recognizer", "recognize_sheets", "recognizer"),
  wire("recognize_sheets", "text", "filter_sheets", "text", "map"),
  wire("filter_sheets", "text", "georeference_sheets", "text", "map"),
  wire("georeference_sheets", "places", "concat_ocr", "tables"),
  wire("concat_ocr", "table", "translit_ocr", "table"),
  wire("translit_wykaz", "table", "match_places", "reference"),
  wire("translit_ocr", "table", "match_places", "candidates"),
  wire("match_places", "matched", "review", "items"),
  wire("review", "resolved", "to_features_points", "table"),
  wire("to_features_points", "features", "layer_points", "features"),
  wire("match_places", "matched", "to_features_boxes", "table"),
  wire("to_features_boxes", "features", "layer_boxes", "features"),
  wire("translit_ocr", "table", "to_features_all_ocr", "table"),
  wire("to_features_all_ocr", "features", "layer_all_ocr", "features"),
  wire("layer_pgm_mosaic", "layer", "collect_map_layers", "items"),
  wire("layer_all_ocr", "layer", "collect_map_layers", "items"),
  wire("layer_boxes", "layer", "collect_map_layers", "items"),
  wire("layer_points", "layer", "collect_map_layers", "items"),
  wire("collect_map_layers", "items", "compose_map", "layers"),
];

function fileList(type: string, count: number): ArtifactCardValue {
  return {
    sequence_id: `sandbox-${type}`,
    artifact_type: type,
    schema_version: 1,
    item_refs: Array.from({ length: count }, (_, index) => ({
      artifact_id: `sandbox-${type}-${index + 1}`,
      artifact_type: type,
      schema_version: 1,
      content_hash: `sandbox-${type}-${index + 1}`,
    })),
    ordered: true,
    index_key: "order_index",
    metadata: {},
  };
}

function card(
  id: string,
  title: string,
  y: number,
  artifactRef: ArtifactCardValue | null = null,
): ArtifactViewerNode {
  return {
    id,
    position: { x: 0, y },
    data: { layout: null, mode: null, title, artifactRef },
  };
}

const viewers: readonly ArtifactViewerNode[] = [
  card("scans", "Skany spisu", -325, fileList("file.jpeg", 8)),
  card("sheets", "Arkusze PGM", 2200, fileList("file.tiff", 11)),
  card("wykaz", "Spis wołości", -375),
  card("ocr", "Odczyty OCR z map", 2875),
  card("matched", "Dopasowania", 325),
  card("map", "Mapa identyfikacji", 325),
];

const viewerEdges: readonly ArtifactViewerEdge[] = [
  ["translit_wykaz", "table", "wykaz"],
  ["translit_ocr", "table", "ocr"],
  ["match_places", "matched", "matched"],
  ["compose_map", "map", "map"],
].map(([source, sourcePortName, target]) => ({
  id: `${source}->${target}`,
  source: source!,
  target: target!,
  data: { sourcePortName: sourcePortName! },
}));

const origins: readonly StageStepOrigin[] = [
  { to_node: "read_pages", to_port: "document", source_card_ids: ["scans"] },
  { to_node: "detect_sheets", to_port: "tiff", source_card_ids: ["sheets"] },
  {
    to_node: "layer_pgm_mosaic",
    to_port: "rasters",
    source_card_ids: ["sheets"],
  },
];

export const recordLineageGraph: StageFlowGraphData = {
  nodes,
  edges,
  origins,
  viewers,
  viewerEdges,
  instanceStates: {},
  artifactTypes: [],
};

/** A pane of the demo's `Identyfikacja` View. */
export interface RecordLineagePane {
  readonly id: string;
  readonly title: string;
  readonly source: PaneSource;
  readonly body: "map" | "table";
}

/** The `Identyfikacja` View: the map, the review, the OCR readings. */
export const identyfikacjaPanes: readonly RecordLineagePane[] = [
  {
    id: "map",
    title: "Mapa identyfikacji",
    source: { kind: "card", cardId: "map" },
    body: "map",
  },
  {
    id: "review",
    title: "Review decisions",
    source: { kind: "decision-queue", nodeId: "review" },
    body: "table",
  },
  {
    id: "ocr",
    title: "Odczyty OCR z map",
    source: { kind: "card", cardId: "ocr" },
    body: "table",
  },
];
