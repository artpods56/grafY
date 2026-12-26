/**
 * Two operators shaped like the real ones whose config cards these tests
 * guard: the GIS plugin's `Vector map layer` (a slider, a switch, a segmented
 * choice, two advanced zooms and a `Style` union whose categorized branch is
 * a list of items) and the LLM plugin's `Ask a model` (fields that only show
 * once `Answer format` is wired, and a write-only API key).
 */
import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";

import {
  emptyCanvasDocument,
  type AuthoredGraphDocument,
  type AuthoredGraphNode,
} from "../authoring/graph-document";

const textType = { id: "scalar.text", schema_version: 1 };
const featuresType = { id: "geo.features", schema_version: 1 };
const schemaType = { id: "json.schema", schema_version: 1 };

export function fixturePort(name: string, overrides: Partial<Port> = {}): Port {
  return {
    name,
    kind: "artifact",
    accepted_shapes: ["one"],
    artifact_type: textType,
    direction: "input",
    instance_plugs: false,
    required: true,
    requires_service_feature: null,
    service_features: [],
    shape: "one",
    variadic: false,
    ...overrides,
  };
}

function spec(overrides: Partial<NodeSpec>): NodeSpec {
  return {
    pack_slugs: [],
    task_slugs: [],
    role: "operator",
    operator_id: "test.op",
    operator_version: 1,
    title: "Op",
    description: "",
    plugin_slug: "test",
    catalog_visible: true,
    origin: "builtin",
    runnable: true,
    input_schema: {},
    output_schema: {},
    inputs: [],
    outputs: [],
    config_schema: {},
    ...overrides,
  };
}

export const vectorLayerSpec = spec({
  operator_id: "gis.vector_layer",
  title: "Vector map layer",
  inputs: [fixturePort("features", { artifact_type: featuresType })],
  outputs: [
    fixturePort("layer", { direction: "output", artifact_type: featuresType }),
  ],
  config_schema: {
    $defs: {
      GeoVectorStyle: {
        type: "object",
        title: "Simple",
        properties: {
          kind: { const: "simple", type: "string" },
          fill: {
            type: "string",
            title: "Fill",
            default: "#3366ff",
            "x-grafy-widget": "color",
          },
          stroke_width: {
            type: "number",
            title: "Stroke width",
            default: 1,
            minimum: 0,
            maximum: 10,
            "x-grafy-widget": "slider",
          },
        },
        required: ["kind"],
      },
      GeoCategorizedPointStyle: {
        type: "object",
        title: "By category",
        properties: {
          kind: { const: "categorized_points", type: "string" },
          categories: {
            type: "array",
            title: "Categories",
            items: { $ref: "#/$defs/GeoPointCategory" },
            minItems: 1,
          },
        },
        required: ["kind", "categories"],
      },
      GeoPointCategory: {
        type: "object",
        title: "GeoPointCategory",
        properties: {
          id: { type: "string", "x-grafy-auto-id": true },
          title: { type: "string", title: "Title", minLength: 1 },
          color: {
            type: "string",
            title: "Color",
            default: "#ff8800",
            "x-grafy-widget": "color",
          },
        },
        required: ["id", "title", "color"],
      },
      GeoFeatureStyle: {
        discriminator: { propertyName: "kind" },
        oneOf: [
          { $ref: "#/$defs/GeoVectorStyle" },
          { $ref: "#/$defs/GeoCategorizedPointStyle" },
        ],
      },
    },
    type: "object",
    properties: {
      title: { type: "string", title: "Title", minLength: 1 },
      visible: {
        type: "boolean",
        title: "Visible",
        default: true,
        "x-grafy-widget": "switch",
      },
      opacity: {
        type: "number",
        title: "Opacity",
        default: 1,
        minimum: 0,
        maximum: 1,
        "x-grafy-widget": "slider",
      },
      blend: {
        type: "string",
        title: "Blend",
        enum: ["normal", "multiply"],
        default: "normal",
        "x-grafy-widget": "segmented",
        "x-grafy-enum-labels": { normal: "Normal", multiply: "Multiply" },
      },
      min_zoom: {
        type: "integer",
        title: "Min zoom",
        default: 0,
        minimum: 0,
        maximum: 24,
        "x-grafy-advanced": true,
      },
      max_zoom: {
        type: "integer",
        title: "Max zoom",
        default: 22,
        minimum: 0,
        maximum: 24,
        "x-grafy-advanced": true,
      },
      style: { $ref: "#/$defs/GeoFeatureStyle", title: "Style" },
    },
    required: ["title", "style"],
  },
});

export const askModelSpec = spec({
  operator_id: "llm.ask",
  title: "Ask a model",
  inputs: [
    fixturePort("prompt"),
    fixturePort("answer_format", {
      title: "Answer format",
      required: false,
      artifact_type: schemaType,
    }),
  ],
  outputs: [fixturePort("answer", { direction: "output" })],
  config_schema: {
    type: "object",
    properties: {
      base_url: { type: "string", title: "Base URL" },
      model: { type: "string", title: "Model" },
      schema_name: {
        type: "string",
        title: "Schema Name",
        "x-grafy-visible-when": { portConnected: "answer_format" },
      },
      strict: {
        type: "boolean",
        title: "Strict",
        default: true,
        "x-grafy-visible-when": { portConnected: "answer_format" },
      },
    },
  },
  secret_inputs: [
    {
      name: "api_key",
      title: "API key",
      description: "Bearer key for the configured base URL.",
      config_dependencies: ["base_url"],
      provider_kind: "openai_compatible",
      supports_verification: true,
    },
  ],
});

/** Sends a JSON schema, for wiring `Answer format`. */
export const schemaSourceSpec = spec({
  operator_id: "json.schema_source",
  title: "Schema",
  outputs: [
    fixturePort("schema", { direction: "output", artifact_type: schemaType }),
  ],
});

export const richRegistry: NodeRegistry = {
  areas: [],
  tasks: [],
  packs: [],
  nodes: [vectorLayerSpec, askModelSpec, schemaSourceSpec],
  artifact_types: [],
  artifact_conversions: [],
  plugins: [],
};

export function fixtureNode(
  id: string,
  nodeSpec: NodeSpec,
  config: Record<string, unknown> = {},
): AuthoredGraphNode {
  return {
    id,
    kind: "builtin",
    operator_id: nodeSpec.operator_id,
    operator_version: nodeSpec.operator_version,
    position: { x: 0, y: 0 },
    layout: null,
    artifact_type_bindings: [],
    input_plugs: [],
    config,
    refresh_generation: 0,
  };
}

export function fixtureDocument(
  nodes: readonly AuthoredGraphNode[],
  edges: AuthoredGraphDocument["edges"] = [],
): AuthoredGraphDocument {
  return { ...emptyCanvasDocument(), name: "Fixture", nodes, edges };
}

/** `Schema` → `Ask a model`'s `Answer format`. */
export function answerFormatEdge(
  enabled = true,
): AuthoredGraphDocument["edges"][number] {
  return {
    id: "schema-to-ask",
    from_node: "schema",
    from_port: "schema",
    to_node: "ask",
    to_port: "answer_format",
    collection_mode: "direct",
    conversion_path: [],
    enabled,
  };
}

// --- Settings an edge or an origin may fill (`config.<field>`) ----------------

const integerType = { id: "scalar.integer", schema_version: 1 };
const booleanType = { id: "scalar.boolean", schema_version: 1 };

function configPort(
  field: string,
  title: string,
  artifactType: { id: string; schema_version: number },
): Port {
  return fixturePort(`config.${field}`, {
    title,
    required: false,
    config_field: field,
    artifact_type: artifactType,
    agent_default: "hidden",
  });
}

/** An operator whose three scalar settings each take a wired value. */
export const summarizeSpec = spec({
  operator_id: "text.summarize",
  title: "Summarize",
  inputs: [fixturePort("text", { title: "Text" })],
  outputs: [fixturePort("summary", { direction: "output", title: "Summary" })],
  config_schema: {
    type: "object",
    properties: {
      instructions: { type: "string", title: "Instructions", minLength: 1 },
      max_words: { type: "integer", title: "Max words", default: 100 },
      bullet_points: {
        type: "boolean",
        title: "Bullet points",
        default: false,
      },
    },
    required: ["instructions"],
  },
  config_input_ports: [
    configPort("instructions", "Instructions", textType),
    configPort("max_words", "Max words", integerType),
    configPort("bullet_points", "Bullet points", booleanType),
  ],
});

/** A service provider: two prompt settings and one service output. */
export const instructionsProviderSpec = spec({
  operator_id: "llm.instructions_provider",
  role: "provider",
  title: "Model engine",
  outputs: [
    fixturePort("engine", {
      direction: "output",
      title: "Engine",
      kind: "service",
      artifact_type: null,
      service_contracts: [{ id: "llm.chat", version: 1 }],
    }),
  ],
  config_schema: {
    type: "object",
    properties: {
      system_instructions: {
        type: "string",
        title: "System instructions",
        format: "textarea",
      },
      user_instructions: {
        type: "string",
        title: "User instructions",
        format: "textarea",
      },
    },
  },
  config_input_ports: [
    configPort("system_instructions", "System instructions", textType),
    configPort("user_instructions", "User instructions", textType),
  ],
});

/** Sends text, for wiring a setting. */
export const textSourceSpec = spec({
  operator_id: "text.source",
  title: "Notes",
  outputs: [fixturePort("text", { direction: "output", title: "Text" })],
});

export const bindableRegistry: NodeRegistry = {
  areas: [],
  tasks: [],
  packs: [],
  nodes: [summarizeSpec, instructionsProviderSpec, textSourceSpec],
  artifact_types: [
    {
      key: textType,
      title: "Text value",
    } as NodeRegistry["artifact_types"][number],
  ],
  artifact_conversions: [],
  plugins: [],
};

/** `Notes` → `config.<field>` on `to`. */
export function configEdge(
  to: string,
  field: string,
  enabled = true,
): AuthoredGraphDocument["edges"][number] {
  return {
    id: `notes-to-${to}-${field}`,
    from_node: "notes",
    from_port: "text",
    to_node: to,
    to_port: `config.${field}`,
    collection_mode: "direct",
    conversion_path: [],
    enabled,
  };
}

/** A Library text value on `config.<field>` of `to`. */
export function configOrigin(
  to: string,
  field: string,
): AuthoredGraphDocument["origins"][number] {
  return {
    id: `library-to-${to}-${field}`,
    to_node: to,
    to_port: `config.${field}`,
    role: "constant",
    collection_mode: "direct",
    conversion_path: [],
    value: {
      artifact_id: "00000000-0000-4000-8000-0000000000aa",
      artifact_type: "scalar.text",
      schema_version: 1,
    },
  };
}
