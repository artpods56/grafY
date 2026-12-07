import type { ArtifactTypeSpec } from "@/lib/api";

import { artifactTypeKey } from "../artifact-type-key";
import { JsonArtifactEditor } from "./JsonArtifactEditor";
import { SchemaArtifactEditor } from "./SchemaArtifactEditor";
import { TableArtifactEditor } from "./TableArtifactEditor";
import { DEFAULT_TABLE_PAYLOAD } from "./table-editor-reducer";
import { TextArtifactEditor } from "./TextArtifactEditor";
import type { ArtifactEditorRegistration } from "./types";

const JSON_SCHEMA_STARTER = '{"type":"object","properties":{}}';

export const JSON_EDITOR: ArtifactEditorRegistration = {
  typeKey: "json.raw@1",
  label: "Raw JSON",
  createDefaultPayload: () => ({}),
  Component: JsonArtifactEditor,
};

export const TEXT_EDITOR: ArtifactEditorRegistration = {
  typeKey: "scalar.text@1",
  label: "Text",
  createDefaultPayload: () => ({ value: "" }),
  Component: TextArtifactEditor,
};

export const MARKDOWN_EDITOR: ArtifactEditorRegistration = {
  typeKey: "text.markdown@1",
  label: "Text",
  createDefaultPayload: () => ({ markdown: "" }),
  Component: TextArtifactEditor,
};

export const TABLE_EDITOR: ArtifactEditorRegistration = {
  typeKey: "table.data@1",
  label: "Table",
  createDefaultPayload: () => structuredClone(DEFAULT_TABLE_PAYLOAD),
  Component: TableArtifactEditor,
};

export const SCHEMA_EDITOR: ArtifactEditorRegistration = {
  typeKey: "json.schema@1",
  label: "Fields",
  ownsViewToggle: true,
  createDefaultPayload: () => ({ value: JSON_SCHEMA_STARTER }),
  Component: SchemaArtifactEditor,
};

/**
 * Specialized editors keyed by `id@version`.
 */
export const SPECIALIZED_EDITORS: readonly ArtifactEditorRegistration[] = [
  TEXT_EDITOR,
  MARKDOWN_EDITOR,
  TABLE_EDITOR,
  SCHEMA_EDITOR,
];

const editorsByKey = new Map(
  SPECIALIZED_EDITORS.map((editor) => [editor.typeKey, editor]),
);

/**
 * Types the create picker shows as not supported: a new one has to point at
 * something that already exists (another artifact, or a map service), so there
 * is no starter to give it. Editing and duplicating an existing one still work.
 */
export const UNSUPPORTED_CREATE_TYPES: ReadonlySet<string> = new Set([
  "html.page@1",
  "geo.map_layer@1",
  "geo.map_document@1",
  "ocr.tiff_text_regions@1",
  "ocr.tiff_recognized_text@1",
]);

/** Starter payloads the server accepts as they are. */
const DEFAULT_PAYLOADS: Record<string, () => Record<string, unknown>> = {
  "scalar.text@1": TEXT_EDITOR.createDefaultPayload,
  "scalar.integer@1": () => ({ value: 0 }),
  "scalar.number@1": () => ({ value: 0 }),
  "scalar.boolean@1": () => ({ value: false }),
  "table.data@1": TABLE_EDITOR.createDefaultPayload,
  "geo.feature_collection@1": () => ({
    type: "FeatureCollection",
    crs: "EPSG:4326",
    features: [],
    source_name: "untitled",
    bounds: null,
  }),
  "image.regions@1": () => ({
    pages: [{ index: 0, width: 1000, height: 1000 }],
    regions: [],
  }),
  "prompt.message@2": () => ({ role: "user", text: "", image_refs: [] }),
  "llm.completion@1": () => ({
    content: "",
    model: "manual",
    base_url: "manual",
    message_count: 1,
  }),
  "eval.item_result@1": () => ({
    evaluator: "manual",
    scorer: "manual",
    item_key: "item-1",
    primary_metric: "score",
    metrics: { score: { value: 0 } },
  }),
  "eval.summary@1": () => ({
    run_label: "run-1",
    evaluator: "manual",
    scorer: "manual",
    item_count: 1,
    primary_metric: "score",
    macro_metrics: {
      score: { mean: 0, median: 0, min: 0, max: 0, std: 0, count: 1 },
    },
  }),
  "eval.comparison@1": () => ({
    baseline_label: "baseline",
    primary_metric: "score",
    primary_direction: "higher_is_better",
    metric_names: ["score"],
    candidates: [
      {
        label: "candidate",
        evaluator: "manual",
        scorer: "manual",
        item_count: 1,
        primary_metric: "score",
        metrics: { score: { value: 0 } },
      },
    ],
    paired_item_count: 0,
  }),
};

export function getArtifactEditor(
  artifactType: string,
  schemaVersion: number,
  spec?: Pick<ArtifactTypeSpec, "authorable">,
): ArtifactEditorRegistration | null {
  const typeKey = artifactTypeKey({
    id: artifactType,
    schema_version: schemaVersion,
  });
  const specialized = editorsByKey.get(typeKey);
  if (specialized) return specialized;
  if (spec && spec.authorable !== true) return null;
  return JSON_EDITOR;
}

export function getDefaultPayloadForType(
  artifactType: string,
  schemaVersion: number,
  spec?: Pick<ArtifactTypeSpec, "authorable" | "key">,
): Record<string, unknown> {
  const typeKey = artifactTypeKey({
    id: artifactType,
    schema_version: schemaVersion,
  });
  const specialized = editorsByKey.get(typeKey);
  if (specialized) return specialized.createDefaultPayload();
  const starter = DEFAULT_PAYLOADS[typeKey];
  if (starter) return starter();
  if (spec && spec.authorable !== true) return {};
  return {};
}

export function authorableArtifactTypes(
  artifactTypes: readonly Pick<
    ArtifactTypeSpec,
    "key" | "title" | "authorable"
  >[],
): readonly Pick<ArtifactTypeSpec, "key" | "title" | "authorable">[] {
  return artifactTypes.filter((spec) => spec.authorable === true);
}
