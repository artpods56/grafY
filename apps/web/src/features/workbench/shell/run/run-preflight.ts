import {
  tiffWindowIssue,
  type WindowSizes,
} from "../../execution/tiff-window-inputs";
import { t } from "@/lib/i18n";
import type { SavedGraphNode, SavedGraphOrigin } from "@/lib/api";

import {
  nodeSecretBindingReady,
  nodeSecretInputs,
} from "../../authoring/node-secrets";
import {
  isServiceProviderNode,
  portIsService,
  workflowNodeIsSupported,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import { validateConfig } from "../../config-ui/config-schema";
import { missingRequiredInputsFor } from "../../execution/execution-plan";
import type { NodeSecretStatusesByNode } from "../../execution/useNodeSecrets";

/**
 * Before you run (§7.1): every blocker in the scope of a Run, not the first
 * one. Pure.
 */

export type PreflightKind =
  | "missing_input"
  | "missing_engine"
  | "missing_key"
  | "key_syncing"
  | "invalid_setting"
  | "upstream";

/** The command that fixes a blocker, from the Run group. */
export type PreflightFix = "step.pickEngine" | "step.addKey" | "step.show";

export interface PreflightBlock {
  /** The step that can't run. */
  readonly nodeId: string;
  readonly kind: PreflightKind;
  /** The sentence the popover reads, from the catalog. */
  readonly sentence: string;
  readonly fix: PreflightFix | null;
  /**
   * The node holding the key's slot: an engine, or the step itself (missing or
   * syncing key).
   */
  readonly engineNodeId?: string;
  /** That node's secret slot (missing key). */
  readonly secretName?: string;
  readonly providerKind?: string;
  /** The empty engine port (missing engine). */
  readonly portName?: string;
}

export interface RunPreflight {
  /** Steps in scope that can run, in canvas order. */
  readonly ready: readonly string[];
  readonly blocked: readonly PreflightBlock[];
}

/** The state of one node's key. */
export type EngineKeyState =
  | { readonly kind: "configured" }
  | {
      readonly kind: "missing" | "syncing";
      readonly secretName: string;
      readonly providerKind?: string;
    };

/**
 * The key of every node that declares a secret, engine or step: configured,
 * missing, or still being saved (the binding the canvas holds is not the one
 * the server has yet).
 */
export function engineKeyStates(
  nodes: readonly WorkflowNode[],
  savedNodes: readonly SavedGraphNode[] | null,
  statuses: NodeSecretStatusesByNode,
): Readonly<Record<string, EngineKeyState>> {
  const out: Record<string, EngineKeyState> = {};
  for (const node of nodes) {
    const inputs = nodeSecretInputs(node.data.spec);
    if (inputs.length === 0) continue;
    const saved = savedNodes?.find((candidate) => candidate.id === node.id);
    let state: EngineKeyState = { kind: "configured" };
    for (const input of inputs) {
      const ready = nodeSecretBindingReady(
        input,
        {
          id: node.id,
          operator_id: node.data.spec.operator_id,
          operator_version: node.data.spec.operator_version,
          config: node.data.config,
        },
        saved,
      );
      const status = statuses[node.id]?.[input.name]?.state;
      const base = {
        secretName: input.name,
        ...(input.providerKind ? { providerKind: input.providerKind } : {}),
      };
      if (!ready || status === "loading" || status === "unknown") {
        state = { kind: "syncing", ...base };
        continue;
      }
      if (status !== "configured") {
        state = { kind: "missing", ...base };
        break;
      }
    }
    out[node.id] = state;
  }
  return out;
}

export interface PreflightInput {
  windowSizes?: WindowSizes;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins?: readonly SavedGraphOrigin[];
  /** The steps the Run would compute, in canvas order (never engines). */
  readonly candidates: readonly string[];
  readonly keys: Readonly<Record<string, EngineKeyState>>;
}

function activeEdges(edges: readonly WorkflowEdge[]): WorkflowEdge[] {
  return edges.filter((edge) => edge.data?.enabled !== false);
}

/** Why `holder`'s key stops `nodeId`, or null once it is configured. */
function keyBlock(
  nodeId: string,
  holder: WorkflowNode,
  key: EngineKeyState | undefined,
): PreflightBlock | null {
  if (!key || key.kind === "configured") return null;
  const name = holder.data.spec.title;
  return {
    nodeId,
    kind: key.kind === "missing" ? "missing_key" : "key_syncing",
    sentence:
      key.kind === "missing"
        ? t("preflight.key", { engine: name })
        : t("preflight.keySyncing", { engine: name }),
    fix: key.kind === "missing" ? "step.addKey" : null,
    engineNodeId: holder.id,
    secretName: key.secretName,
    ...(key.providerKind ? { providerKind: key.providerKind } : {}),
  };
}

/** The blockers of one step, on its own (no upstream). */
function ownBlockers(
  node: WorkflowNode,
  edges: readonly WorkflowEdge[],
  origins: readonly SavedGraphOrigin[],
  byId: ReadonlyMap<string, WorkflowNode>,
  keys: Readonly<Record<string, EngineKeyState>>,
): PreflightBlock[] {
  const step = node.data.spec.title;
  const blocks: PreflightBlock[] = [];

  if (!workflowNodeIsSupported(node.data)) {
    const compatibility = node.data.compatibility;
    const issue =
      compatibility.status === "supported"
        ? ""
        : compatibility.issues.join(" ");
    blocks.push({
      nodeId: node.id,
      kind: "invalid_setting",
      sentence: t("preflight.unavailable", { step, issue }),
      fix: "step.show",
    });
    return blocks;
  }

  const incoming = edges.filter((edge) => edge.target === node.id);
  for (const port of node.data.spec.inputs) {
    if (!portIsService(port) || !port.required) continue;
    if (incoming.some((edge) => edge.targetPort === port.name)) continue;
    blocks.push({
      nodeId: node.id,
      kind: "missing_engine",
      sentence: t("preflight.engine", { step }),
      fix: "step.pickEngine",
      portName: port.name,
    });
  }

  for (const edge of incoming) {
    const engine = byId.get(edge.source);
    if (!engine || !isServiceProviderNode(engine.data.spec)) continue;
    const block = keyBlock(node.id, engine, keys[engine.id]);
    if (block) blocks.push(block);
  }

  const ownKey = keyBlock(node.id, node, keys[node.id]);
  if (ownKey) blocks.push(ownKey);

  const plain = {
    ...node,
    data: {
      ...node.data,
      spec: {
        ...node.data.spec,
        inputs: node.data.spec.inputs.filter((port) => !portIsService(port)),
      },
    },
  };
  const seenPorts = new Set<string>();
  for (const missing of missingRequiredInputsFor([plain], edges, origins)) {
    if (seenPorts.has(missing.portLabel)) continue;
    seenPorts.add(missing.portLabel);
    blocks.push({
      nodeId: node.id,
      kind: "missing_input",
      sentence: t("preflight.input", { step, input: missing.portLabel }),
      fix: "step.show",
    });
  }

  const issue = validateConfig(
    node.data.spec.config_schema,
    node.data.config,
  )[0];
  if (issue) {
    blocks.push({
      nodeId: node.id,
      kind: "invalid_setting",
      sentence: t("preflight.setting", { step, issue: issue.message }),
      fix: "step.show",
    });
  }
  return blocks;
}

/**
 * Every blocker among `candidates`, and the steps that are ready. A blocked
 * step blocks everything downstream of it, so the ready steps' closure never
 * holds a blocked one.
 */
export function runPreflight({
  nodes,
  edges,
  origins = [],
  candidates,
  keys,
  windowSizes,
}: PreflightInput): RunPreflight {
  const live = activeEdges(edges);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const blocked: PreflightBlock[] = [];
  const blockedIds = new Set<string>();
  for (const id of candidates) {
    const node = byId.get(id);
    if (!node || isServiceProviderNode(node.data.spec)) continue;
    const own = ownBlockers(node, live, origins, byId, keys);
    const issue = tiffWindowIssue(node, byId, live, origins, windowSizes);
    if (issue)
      own.push({
        kind: "invalid_setting",
        fix: "step.show",
        nodeId: id,
        sentence: t("preflight.setting", { step: node.data.spec.title, issue }),
      });
    if (own.length === 0) continue;
    blocked.push(...own);
    blockedIds.add(id);
  }

  // Downstream of a blocked step (through any card) waits for it.
  const downstreamOf = new Map<string, string>();
  const queue = [...blockedIds];
  const reached = new Set(blockedIds);
  while (queue.length > 0) {
    const from = queue.shift();
    if (from === undefined) continue;
    for (const edge of live) {
      if (edge.source !== from || reached.has(edge.target)) continue;
      reached.add(edge.target);
      downstreamOf.set(edge.target, downstreamOf.get(from) ?? from);
      queue.push(edge.target);
    }
  }
  for (const id of candidates) {
    if (blockedIds.has(id)) continue;
    const root = downstreamOf.get(id);
    if (root === undefined) continue;
    const node = byId.get(id);
    const upstream = byId.get(root);
    if (!node || !upstream) continue;
    blocked.push({
      nodeId: id,
      kind: "upstream",
      sentence: t("preflight.upstream", {
        step: node.data.spec.title,
        upstream: upstream.data.spec.title,
      }),
      fix: "step.show",
    });
    blockedIds.add(id);
  }

  const ready = candidates.filter((id) => {
    const node = byId.get(id);
    return (
      node !== undefined &&
      !isServiceProviderNode(node.data.spec) &&
      !blockedIds.has(id)
    );
  });
  return { ready, blocked };
}

/** The steps a blocker list names, each once, in order. */
export function blockedStepIds(preflight: RunPreflight): string[] {
  return [...new Set(preflight.blocked.map((block) => block.nodeId))];
}
