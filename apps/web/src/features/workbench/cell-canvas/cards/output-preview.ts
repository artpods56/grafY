import type { TablePage } from "@/lib/api/contract";
import {
  formatMetricValue,
  humanMetricName,
  parseEvalItemResult,
  parseEvalSummary,
} from "../../artifacts/artifact-renderers/eval/eval-payload";
import { record } from "../../artifacts/artifact-renderers/payload";
import type { TextHead } from "../../artifacts/artifact-renderers/text-head";

export type OutputSample =
  | { kind: "text" | "value" | "collection"; text: string }
  | { kind: "pairs" | "table"; rows: string[][]; titles: string[] };

const MAX_CHARS = 180;
const ROW_LIMIT = 2;

function concise(text: string): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  return clean.length <= MAX_CHARS ? clean : `${clean.slice(0, MAX_CHARS)}…`;
}

function scalar(value: unknown): string {
  return typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : typeof value === "string"
      ? concise(value)
      : "";
}

function line(value: unknown): string {
  const row = record(value);
  if (!row) return scalar(value);
  return (
    scalar(record(row.reading)?.text) ||
    scalar(row.text) ||
    scalar(row.label) ||
    scalar(row.name) ||
    scalar(row.value)
  );
}

const PAIR_KEYS = [
  ["source", "target"],
  ["original", "translation"],
  ["before", "after"],
  ["from", "to"],
  ["left", "right"],
  ["baseline_value", "candidate_value"],
] as const;

function pairKeys(
  keys: readonly string[],
): readonly [string, string] | undefined {
  const latin = keys.find((key) => keys.includes(`${key}_latin`));
  if (latin) return [latin, `${latin}_latin`];
  return PAIR_KEYS.find(
    ([left, right]) => keys.includes(left) && keys.includes(right),
  );
}

function listSample(items: unknown[]): OutputSample | null {
  const first = record(items[0]);
  const pair = first && pairKeys(Object.keys(first));
  if (pair) {
    return {
      kind: "pairs",
      titles: [...pair],
      rows: items
        .slice(0, ROW_LIMIT)
        .map((item) => pair.map((key) => scalar(record(item)?.[key]) || "—")),
    };
  }
  const lines = items.slice(0, 6).map(line).filter(Boolean).slice(0, 3);
  if (!lines.length) return null;
  return { kind: "collection", text: concise(lines.join(" · ")) };
}

/** A cut JSON document can still contain a complete OCR reading or the start of a long text value. */
function partialText(text: string): string {
  const tokens = text.matchAll(
    /"(?:text|markdown|label|value)"\s*:\s*"((?:[^"\\]|\\.)*)/g,
  );
  for (const [, token] of tokens) {
    if (!token) continue;
    try {
      const value = scalar(JSON.parse(`"${token}"`));
      if (value) return value;
    } catch {
      // A byte boundary can fall inside an escape.
    }
  }
  return "";
}

export function textSample(
  head: TextHead | null,
  type?: string,
): OutputSample | null {
  const text = head?.text.trim();
  if (!text) return null;
  if (!text.startsWith("{") && !text.startsWith("["))
    return { kind: "text", text: concise(text) };
  if (type === "json.schema") {
    if (head?.truncated) return null;
    try {
      const source = record(JSON.parse(text))?.value;
      const properties =
        typeof source === "string"
          ? record(record(JSON.parse(source))?.properties)
          : null;
      const names = Object.keys(properties ?? {});
      return names.length
        ? { kind: "text", text: concise(names.join(" · ")) }
        : null;
    } catch {
      return null;
    }
  }
  if (head?.truncated) {
    const fragment = partialText(text);
    return fragment ? { kind: "text", text: fragment } : null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "text", text: concise(text) };
  }
  if (Array.isArray(raw)) return listSample(raw);
  const object = record(raw);
  if (!object) return null;
  const value = scalar(object.value);
  if (value) {
    const unit = scalar(object.unit);
    if (!unit && typeof object.value === "string") {
      return { kind: "text", text: value };
    }
    return { kind: "value", text: unit ? `${value} ${unit}` : value };
  }
  const words =
    scalar(object.markdown) ||
    scalar(record(object.markdown)?.markdown) ||
    scalar(object.text);
  if (words) return { kind: "text", text: words };
  if (typeof object.primary_metric === "string") {
    const key = object.primary_metric;
    const metric =
      parseEvalItemResult(raw)?.metrics[key] ??
      parseEvalSummary(raw)?.macro_metrics[key];
    if (metric) {
      const number = "mean" in metric ? metric.mean : metric.value;
      return {
        kind: "value",
        text: `${humanMetricName(key, metric.title)} · ${formatMetricValue(number, metric.unit)}`,
      };
    }
  }
  for (const list of [
    object.pairs,
    object.regions,
    object.blocks,
    object.items,
    object.rows,
    object.value,
  ]) {
    if (!Array.isArray(list)) continue;
    const sample = listSample(list);
    if (sample) return sample;
    if (list === object.regions) {
      return {
        kind: "text",
        text: `${list.length} ${list.length === 1 ? "region" : "regions"}`,
      };
    }
  }
  // Structured extraction often has user-defined fields and no display schema.
  const fields = Object.entries(object)
    .filter(
      ([key, item]) =>
        !/(?:^id$|_id$|_hash$|^schema_version$)/i.test(key) && scalar(item),
    )
    .slice(0, 3)
    .map(([key, item]) => `${key.replaceAll("_", " ")} · ${scalar(item)}`);
  return fields.length
    ? { kind: "text", text: concise(fields.join(" · ")) }
    : null;
}

export function tableSample(
  page: TablePage,
  configured?: readonly [string, string],
): OutputSample | null {
  if (!page.total_rows) return { kind: "text", text: "Empty table" };
  const keys = page.columns.map((column) => column.id);
  // Match Places puts the reference and candidate names after its three ranking columns.
  const matched =
    keys[0] === "match_id" &&
    keys[1] === "match_status" &&
    keys[2] === "match_score" &&
    keys.length >= 5;
  const pair =
    configured && configured.every((id) => keys.includes(id))
      ? configured
      : matched
        ? keys.slice(3, 5)
        : pairKeys(keys);
  const columns = pair ?? keys.slice(0, 3);
  if (!columns.length || !page.rows.length) return null;
  return {
    kind: pair ? "pairs" : "table",
    titles: columns.map(
      (id) => page.columns.find((column) => column.id === id)?.title || id,
    ),
    rows: page.rows.slice(0, ROW_LIMIT).map((row) =>
      columns.map((id) => {
        const cell = row[id];
        return cell?.display == null
          ? "—"
          : `${scalar(cell.display)}${cell.truncated ? "…" : ""}`;
      }),
    ),
  };
}

export function sampleSummary(sample: OutputSample): string {
  if ("text" in sample) return sample.text;
  return sample.rows[0]?.join(sample.kind === "pairs" ? " → " : " · ") ?? "";
}
