import type { NodeSpec, SavedGraphNode } from "@/lib/api";

import type { WorkflowNodeConfig } from "./types";

/**
 * Node settings a person copied, to paste onto another node of the same
 * operator.
 *
 * Copy and paste is the way a tuned configuration — a model name, its
 * instructions, the advanced limits — moves from one node to the next one
 * of the same kind, across the Graphs of one Project: the clipboard lives in
 * the Workbench, so it survives switching Graphs and dies with the page. A
 * paste is additive: it overwrites the fields the copy carries and leaves
 * every other choice the target made on its own, so pasting onto a node
 * whose operator gained fields never clears them.
 */

/** The settings held between a copy and its paste. */
export interface CopiedNodeSettings {
  /** The operator the copied config belongs to; paste only fits the same one. */
  readonly operator_id: string;
  readonly config: Readonly<WorkflowNodeConfig>;
}

/**
 * Why a paste onto `target` cannot happen, or null when it can. A call node
 * has no settings of its own, and a copy from another operator does not fit
 * this one: the fields would land under names this operator never reads.
 */
export function pasteSettingsReason(
  clipboard: CopiedNodeSettings | null,
  target: Pick<SavedGraphNode, "kind" | "operator_id">,
): string | null {
  if (target.kind === "call") return "A call to a Graph has no settings.";
  if (clipboard === null) return "Copy settings from a node first.";
  if (clipboard.operator_id !== target.operator_id) {
    return "The copied settings belong to another kind of node.";
  }
  return null;
}

/**
 * The settings `node` holds, or null when it has none worth copying: a call
 * node places a sibling Graph and carries no configuration of its own.
 */
export function copyNodeSettings(
  node: Pick<SavedGraphNode, "kind" | "operator_id" | "config">,
): CopiedNodeSettings | null {
  if (node.kind === "call") return null;
  return {
    operator_id: node.operator_id,
    config: structuredClone(node.config ?? {}),
  };
}

/**
 * The patch a paste writes onto a target of the same operator: the copied
 * fields, narrowed to the ones this operator version still declares. A field
 * a past version accepted (or a copy from an older document carries) has no
 * place on a node whose schema no longer names it.
 */
export function settingsPastePatch(
  clipboard: CopiedNodeSettings,
  target: Pick<SavedGraphNode, "kind" | "operator_id">,
  targetSpec: Pick<NodeSpec, "config_schema">,
): WorkflowNodeConfig | null {
  if (pasteSettingsReason(clipboard, target) !== null) return null;
  const properties = objectValue(targetSpec.config_schema, "properties");
  const patch: WorkflowNodeConfig = {};
  for (const [field, value] of Object.entries(clipboard.config)) {
    if (!(field in properties)) continue;
    patch[field] = value;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

/** The `key` entry of `value` when both are plain objects, else nothing. */
function objectValue(value: unknown, key: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const entry = (value as Record<string, unknown>)[key];
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return {};
  }
  return entry as Record<string, unknown>;
}
