import type {
  ArtifactConversionSpec,
  ArtifactRef,
  ArtifactTypeKey,
  NodeSpec,
  Port,
  CanvasOrigin,
} from "@/lib/api";

import { cardArtifactRefs } from "../../artifacts/artifact-card";
import { resolveArtifactDrop } from "../../artifacts/artifact-drop";
import {
  acceptedPortShapes,
  defaultNodeConfig,
  resolveInstancePorts,
  type MapTarget,
  portHasInstancePlugs,
} from "../../authoring/types";

/**
 * Use {n} files in a step (§9.4), pure: which inputs on the open Graph (or
 * which new step) can read these files, how they will read them (one at a
 * time, `map`, or all together, `direct`), and whether they replace what the
 * input holds or join it.
 */

/** A list longer than this is split by hand (§14 R8). */
export const MAX_LIST_REFS = 500;

export interface UseInStepStep extends MapTarget {
  readonly id: string;
  readonly title: string;
  readonly inputs: readonly Port[];
  readonly bindings: Readonly<Record<string, ArtifactTypeKey>>;
}

/** An enabled pipe into an input, named by the step it comes from. */
export interface UseInStepFeed {
  readonly toNode: string;
  readonly toPort: string;
  readonly fromTitle: string;
}

export interface UseInStepContext {
  /** The files, in the order they are listed. */
  readonly refs: readonly ArtifactRef[];
  readonly steps: readonly UseInStepStep[];
  /** Steps that may be added (the catalog). */
  readonly catalog: readonly NodeSpec[];
  readonly origins: readonly CanvasOrigin[];
  readonly feeds: readonly UseInStepFeed[];
  readonly conversions: readonly ArtifactConversionSpec[];
}

export type UseInStepMode = "map" | "direct";

/** What an input holds now. */
export type UseInStepNow =
  | { readonly kind: "files"; readonly refs: readonly ArtifactRef[] }
  | { readonly kind: "step"; readonly title: string };

export interface UseInStepTarget {
  readonly key: string;
  readonly kind: "step" | "new";
  /** The step's id, or null for a new step. */
  readonly nodeId: string | null;
  /** The catalog entry of a new step. */
  readonly spec: NodeSpec | null;
  readonly portName: string;
  readonly stepTitle: string;
  readonly portTitle: string;
  readonly mode: UseInStepMode;
  readonly now: UseInStepNow | null;
}

export type UseInStepHow = "replace" | "append";

export interface UseInStepState {
  readonly targetKey: string | null;
  readonly how: UseInStepHow;
}

export type UseInStepAction =
  | { readonly type: "target"; readonly key: string }
  | { readonly type: "how"; readonly how: UseInStepHow };

export type UseInStepProblem = "empty" | "mixed" | "noInput" | null;

export interface UseInStepView {
  readonly problem: UseInStepProblem;
  /** Inputs on this Graph that take the files. */
  readonly targets: readonly UseInStepTarget[];
  /** New steps that take them. */
  readonly newSteps: readonly UseInStepTarget[];
  readonly target: UseInStepTarget | null;
  readonly how: UseInStepHow;
  /** "Add to it" is offered: the input holds files of this kind. */
  readonly canAppend: boolean;
  /** The files the input will hold. */
  readonly refs: readonly ArtifactRef[];
  /** Files already in the list, skipped by "Add to it". */
  readonly skipped: number;
  readonly tooMany: boolean;
  readonly canUse: boolean;
}

function sameType(a: ArtifactRef, b: ArtifactRef): boolean {
  return (
    a.artifact_type === b.artifact_type && a.schema_version === b.schema_version
  );
}

/** Whether these refs can be one list (one artifact type). */
export function oneKind(refs: readonly ArtifactRef[]): boolean {
  const [first] = refs;
  return first ? refs.every((ref) => sameType(ref, first)) : false;
}

function listPayload(refs: readonly ArtifactRef[]) {
  const [first] = refs;
  if (!first) return null;
  return {
    value: {
      artifact_type: first.artifact_type,
      schema_version: first.schema_version,
      item_refs: refs.map((ref) => ({ ...ref })),
      ordered: true,
      index_key: "order_index",
      sequence_id: "probe",
    },
    shape: "many" as const,
  };
}

/** How a port reads a list: one item at a time, or all together. */
function portMode(
  target: MapTarget,
  port: Port,
  bindings: Readonly<Record<string, ArtifactTypeKey>>,
  refs: readonly ArtifactRef[],
  conversions: readonly ArtifactConversionSpec[],
): UseInStepMode | null {
  if (port.direction !== "input" || port.kind !== "artifact") return null;
  if (portHasInstancePlugs(port)) return null;
  const payload = listPayload(refs);
  if (!payload) return null;
  const resolution = resolveArtifactDrop(
    payload,
    port,
    bindings,
    conversions,
    target,
  );
  if (!resolution) return null;
  return resolution.collectionMode === "map" ? "map" : "direct";
}

function portTitle(port: Port): string {
  return port.title ?? port.name;
}

export function inStepTargets(ctx: UseInStepContext): {
  readonly targets: UseInStepTarget[];
  readonly newSteps: UseInStepTarget[];
} {
  const targets: UseInStepTarget[] = [];
  for (const step of ctx.steps) {
    for (const port of step.inputs) {
      const mode = portMode(
        step,
        port,
        step.bindings,
        ctx.refs,
        ctx.conversions,
      );
      if (!mode) continue;
      const origin = ctx.origins.find(
        (candidate) =>
          candidate.to_node === step.id &&
          candidate.to_port === port.name &&
          (candidate.to_plug ?? null) === null,
      );
      const feed = ctx.feeds.find(
        (candidate) =>
          candidate.toNode === step.id && candidate.toPort === port.name,
      );
      targets.push({
        key: `step:${step.id}:${port.name}`,
        kind: "step",
        nodeId: step.id,
        spec: null,
        portName: port.name,
        stepTitle: step.title,
        portTitle: portTitle(port),
        mode,
        now: origin
          ? { kind: "files", refs: cardArtifactRefs(origin.value) }
          : feed
            ? { kind: "step", title: feed.fromTitle }
            : null,
      });
    }
  }
  const newSteps: UseInStepTarget[] = [];
  for (const catalogSpec of ctx.catalog) {
    const spec = resolveInstancePorts(
      catalogSpec,
      defaultNodeConfig(catalogSpec),
    );
    const port = spec.inputs.find(
      (candidate) =>
        portMode(spec, candidate, {}, ctx.refs, ctx.conversions) !== null,
    );
    if (!port) continue;
    const mode = portMode(spec, port, {}, ctx.refs, ctx.conversions);
    if (!mode) continue;
    newSteps.push({
      key: `new:${spec.operator_id}@${spec.operator_version}:${port.name}`,
      kind: "new",
      nodeId: null,
      spec: catalogSpec,
      portName: port.name,
      stepTitle: spec.title,
      portTitle: portTitle(port),
      mode,
      now: null,
    });
  }
  return { targets, newSteps };
}

/** The first state: the only (or first) input that takes them; Replace. */
export function initialUseInStepState(ctx: UseInStepContext): UseInStepState {
  const { targets, newSteps } = inStepTargets(ctx);
  return {
    targetKey: targets[0]?.key ?? newSteps[0]?.key ?? null,
    how: "replace",
  };
}

export function inStepReducer(
  state: UseInStepState,
  action: UseInStepAction,
): UseInStepState {
  switch (action.type) {
    case "target":
      return { ...state, targetKey: action.key };
    case "how":
      return { ...state, how: action.how };
  }
}

export function inStepView(
  ctx: UseInStepContext,
  state: UseInStepState,
): UseInStepView {
  const empty: UseInStepView = {
    problem: null,
    targets: [],
    newSteps: [],
    target: null,
    how: "replace",
    canAppend: false,
    refs: ctx.refs,
    skipped: 0,
    tooMany: ctx.refs.length > MAX_LIST_REFS,
    canUse: false,
  };
  if (ctx.refs.length === 0) return { ...empty, problem: "empty" };
  if (!oneKind(ctx.refs)) return { ...empty, problem: "mixed" };
  const { targets, newSteps } = inStepTargets(ctx);
  const target =
    [...targets, ...newSteps].find((entry) => entry.key === state.targetKey) ??
    null;
  if (!target)
    return {
      ...empty,
      targets,
      newSteps,
      problem: targets.length + newSteps.length === 0 ? "noInput" : null,
    };
  const [first] = ctx.refs;
  const held = target.now?.kind === "files" ? target.now.refs : [];
  const canAppend =
    held.length > 0 &&
    first !== undefined &&
    held.every((ref) => sameType(ref, first));
  const how: UseInStepHow = canAppend ? state.how : "replace";
  let refs: readonly ArtifactRef[] = ctx.refs;
  let skipped = 0;
  if (how === "append") {
    const seen = new Set(held.map((ref) => ref.artifact_id));
    const added = ctx.refs.filter((ref) => !seen.has(ref.artifact_id));
    skipped = ctx.refs.length - added.length;
    refs = [...held, ...added];
  }
  const tooMany = refs.length > MAX_LIST_REFS;
  return {
    problem: null,
    targets,
    newSteps,
    target,
    how,
    canAppend,
    refs,
    skipped,
    tooMany,
    canUse: !tooMany && refs.length > 0,
  };
}

/** Whether a port takes these refs as one sequence rather than one item. */
export function portTakesList(port: Port): boolean {
  return acceptedPortShapes(port).includes("many");
}
