import type { NodeRegistry, NodeSpec } from "@/lib/api";

/**
 * Sandbox registry for Extract structured data + LLM Structured Extractor,
 * replacing the retired Ask a model / prompt.message / llm.completion fixtures.
 */
export const EXTRACT_STRUCTURED_OPERATOR_ID = "extract.structured";
export const LLM_STRUCTURED_EXTRACTOR_OPERATOR_ID =
  "llm.structured_extractor.provider";

/** @deprecated Use {@link EXTRACT_STRUCTURED_OPERATOR_ID}. */
export const ASK_A_MODEL_OPERATOR_ID = EXTRACT_STRUCTURED_OPERATOR_ID;

const extractContract = { id: "extract.structured", version: 1 } as const;

function artifactType(
  id: string,
  title: string,
  payload_schema: Record<string, unknown> = {},
) {
  return {
    key: { id, schema_version: 1 },
    title,
    preview_kind: "text" as const,
    payload_schema,
    field_projections: [],
    materialized_json_type: null,
    export_formats: [],
    extensions: [],
    confirmation_rule: { rule: "none" as const, signatures: [] },
    bundle: { format: "inline-json" as const, version: 1 },
  };
}

const extractStructured: NodeSpec = {
  pack_slugs: ["ai"],
  task_slugs: [],
  role: "operator",
  origin: "builtin",
  operator_id: EXTRACT_STRUCTURED_OPERATOR_ID,
  operator_version: 1,
  plugin_slug: "extract",
  title: "Extract structured data",
  description:
    "Extracts a JSON object from text and/or a document using a connected extractor.",
  config_schema: {
    additionalProperties: false,
    properties: {
      instructions: {
        default: "",
        description: "Optional guidance for the extractor.",
        format: "textarea",
        title: "Instructions",
        type: "string",
      },
    },
    title: "ExtractStructuredConfig",
    type: "object",
  },
  input_schema: {
    additionalProperties: false,
    properties: {},
    title: "ExtractStructuredInput",
    type: "object",
  },
  output_schema: {
    additionalProperties: false,
    properties: {
      data: {
        description: "Structured JSON extracted from the inputs.",
        title: "Data",
        type: "object",
      },
    },
    required: ["data"],
    title: "ExtractStructuredOutput",
    type: "object",
  },
  inputs: [
    {
      kind: "artifact",
      name: "text",
      title: "Text",
      description: "Optional text to extract from.",
      direction: "input",
      artifact_type: { id: "scalar.text", schema_version: 1 },
      artifact_type_variable: null,
      also_accepts: [{ id: "text.markdown", schema_version: 1 }],
      shape: "one",
      accepted_shapes: ["one"],
      instance_plugs: false,
      variadic: false,
      required: false,
      shape_field: null,
      agent_default: null,
    },
    {
      kind: "artifact",
      name: "document",
      title: "Document",
      description: "Optional image or PDF to extract from.",
      direction: "input",
      artifact_type: { id: "image.raster", schema_version: 1 },
      artifact_type_variable: null,
      also_accepts: [{ id: "file.pdf", schema_version: 1 }],
      shape: "one",
      accepted_shapes: ["one"],
      instance_plugs: false,
      variadic: false,
      required: false,
      shape_field: null,
      agent_default: null,
    },
    {
      kind: "artifact",
      name: "json_schema",
      title: "Answer format",
      description: "JSON Schema describing the object to extract.",
      direction: "input",
      artifact_type: { id: "json.schema", schema_version: 1 },
      artifact_type_variable: null,
      also_accepts: [],
      shape: "one",
      accepted_shapes: ["one"],
      instance_plugs: false,
      variadic: false,
      required: true,
      shape_field: null,
      agent_default: null,
    },
    {
      kind: "service",
      name: "extractor",
      title: "Extractor",
      description: "Structured extractor engine.",
      direction: "input",
      artifact_type: null,
      artifact_type_variable: null,
      also_accepts: [],
      service_contracts: [extractContract],
      service_features: [],
      shape: "one",
      accepted_shapes: ["one"],
      instance_plugs: false,
      variadic: false,
      required: true,
      shape_field: null,
      agent_default: "hidden",
    },
  ],
  outputs: [
    {
      kind: "artifact",
      name: "data",
      title: "Data",
      description: "Structured JSON extracted from the inputs.",
      direction: "output",
      artifact_type: { id: "json.data", schema_version: 1 },
      artifact_type_variable: null,
      also_accepts: [],
      shape: "one",
      accepted_shapes: ["one"],
      instance_plugs: false,
      variadic: false,
      required: true,
      shape_field: null,
      agent_default: null,
    },
  ],
  secret_inputs: [],
  catalog_visible: true,
  runnable: true,
};

const llmStructuredExtractor: NodeSpec = {
  pack_slugs: ["ai"],
  task_slugs: [],
  role: "provider",
  origin: "builtin",
  operator_id: LLM_STRUCTURED_EXTRACTOR_OPERATOR_ID,
  operator_version: 1,
  plugin_slug: "external.llm",
  title: "LLM Structured Extractor",
  description: "OpenAI-compatible model that extracts structured JSON.",
  config_schema: {
    additionalProperties: false,
    properties: {
      model: {
        default: "gpt-4.1-mini",
        description: "Provider model identifier.",
        minLength: 1,
        title: "Model",
        type: "string",
      },
      temperature: {
        default: 0,
        maximum: 2,
        minimum: 0,
        title: "Temperature",
        type: "number",
      },
    },
    title: "LlmStructuredExtractorConfig",
    type: "object",
  },
  input_schema: {
    additionalProperties: false,
    properties: {},
    title: "LlmStructuredExtractorInput",
    type: "object",
  },
  output_schema: {
    additionalProperties: false,
    properties: {},
    title: "LlmStructuredExtractorOutput",
    type: "object",
  },
  inputs: [],
  outputs: [
    {
      kind: "service",
      name: "extractor",
      title: "Extractor",
      description: "Structured extractor engine.",
      direction: "output",
      artifact_type: null,
      artifact_type_variable: null,
      also_accepts: [],
      service_contracts: [extractContract],
      service_features: [
        {
          contract: extractContract,
          features: ["text", "image", "multimodal"],
        },
      ],
      shape: "one",
      accepted_shapes: ["one"],
      instance_plugs: false,
      variadic: false,
      required: true,
      shape_field: null,
      agent_default: null,
    },
  ],
  secret_inputs: [
    {
      name: "api_key",
      config_dependencies: [],
      provider_kind: "openai_compatible",
      supports_verification: true,
      title: "API key",
      description: "Write-only bearer credential for the configured API.",
    },
  ],
  catalog_visible: true,
  runnable: true,
};

export const askAModelRegistry: NodeRegistry = {
  areas: [],
  tasks: [],
  packs: [
    {
      slug: "ai",
      title: "Structured Extraction",
      description: "Extract structured data with language models.",
      always_on: false,
      subscribed: true,
      operator_count: 1,
      provider_count: 1,
      includes_project_graphs: false,
    },
  ],
  plugins: [
    {
      slug: "extract",
      title: "Extract",
      origin: "builtin",
      entry_kind: "plugin",
    },
    {
      slug: "external.llm",
      title: "Language model",
      origin: "builtin",
      entry_kind: "plugin",
    },
  ],
  artifact_types: [
    artifactType("scalar.text", "Text", {
      additionalProperties: false,
      properties: { value: { type: "string", title: "Value" } },
      required: ["value"],
      type: "object",
    }),
    artifactType("text.markdown", "Markdown", {
      additionalProperties: false,
      properties: { markdown: { type: "string", title: "Markdown" } },
      required: ["markdown"],
      type: "object",
    }),
    artifactType("json.schema", "Answer format", {
      additionalProperties: false,
      properties: { value: { type: "string", title: "Value" } },
      required: ["value"],
      type: "object",
    }),
    artifactType("json.data", "Structured data", {
      type: "object",
      additionalProperties: true,
    }),
    artifactType("image.raster", "Raster image"),
    artifactType("file.pdf", "PDF"),
  ],
  artifact_conversions: [],
  nodes: [extractStructured, llmStructuredExtractor],
};

/** Alias kept for existing sandbox imports. */
export const extractStructuredRegistry = askAModelRegistry;
