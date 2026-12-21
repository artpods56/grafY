import type { EffectReducer } from "@/lib/state/effect-reducer";
import type { AuthoringCommitResult } from "../authoring/workbench-authoring-commands";
import type { RoomInstanceState } from "../collaboration/protocol";

export interface PlacedArea {
  readonly nodeId: string;
  readonly config: Readonly<Record<string, unknown>>; // scope, page, col, row, width, height
  readonly commit: Promise<AuthoringCommitResult>;
}
export type AreaTarget = Pick<PlacedArea, "nodeId" | "config"> & {
  projectId: string | null;
  graphId: string | null;
  run: boolean;
};
export type AreaCommitState =
  | { kind: "idle" }
  | { kind: "saving"; id: string; target: AreaTarget }
  | {
      kind: "waiting";
      id: string;
      target: AreaTarget;
      roomEpoch: string;
      sequence: number;
    }
  | { kind: "launched"; id: string; target: AreaTarget };

export interface AreaCommitEnvironment {
  projectId: string | null;
  graphId: string | null;
  headRoomEpoch: string | null;
  headSequence: number | null;
  /** The target node's config in the confirmed head, null when it is gone. */
  headConfig: Readonly<Record<string, unknown>> | null;
  hasPendingCommands: boolean;
  canStartRun: boolean;
  canRunSavedGraph: boolean;
  /** An own run already covers this node, or a launch is in flight. */
  runBusy: boolean;
  inputCurrent: boolean;
  nodeState: RoomInstanceState["state"] | undefined;
}

export type AreaCommitEffect =
  | { kind: "run"; id: string; target: AreaTarget }
  | { kind: "notice"; notice: "savedWithoutRun" }
  | { kind: "error"; message: string };
type Action =
  | { kind: "start"; id: string; target: AreaTarget }
  | {
      kind: "settled";
      id: string;
      result: AuthoringCommitResult;
      env: AreaCommitEnvironment;
    }
  | { kind: "rejected"; id: string; message: string }
  | { kind: "check"; id: string; env: AreaCommitEnvironment };

const defaults: Record<string, unknown> = {
  scope: "Whole TIFF page",
  page: 0,
  col: 0,
  row: 0,
  width: 512,
  height: 512,
};
const idle = { kind: "idle" } as const;
export function matchesArea(
  config: AreaTarget["config"],
  head: AreaTarget["config"],
) {
  return Object.entries(defaults).every(
    ([key, value]) => (config[key] ?? value) === (head[key] ?? value),
  );
}

export const areaCommitReducer: EffectReducer<
  AreaCommitState,
  Action,
  AreaCommitEffect
> = (state, action, exec) => {
  if (action.kind === "start")
    return { kind: "saving", id: action.id, target: action.target };
  if (state.kind === "idle" || state.id !== action.id) return state;
  const { id, target } = state;
  if (action.kind === "rejected") {
    if (state.kind !== "saving") return state;
    exec({ kind: "error", message: action.message });
    return idle;
  }
  const { env } = action;
  if (target.projectId !== env.projectId || target.graphId !== env.graphId)
    return idle;
  if (action.kind === "settled") {
    if (state.kind !== "saving") return state;
    const { result } = action;
    if (!target.run || result.kind === "local" || !target.projectId)
      return idle;
    if (result.kind === "noop" && env.nodeState === "fresh") return idle;
    if (result.kind === "confirmed" && result.graphId !== target.graphId)
      return idle;
    if (!env.canStartRun) {
      exec({ kind: "notice", notice: "savedWithoutRun" });
      return idle;
    }
    const roomEpoch =
      result.kind === "confirmed" ? result.roomEpoch : env.headRoomEpoch;
    const sequence =
      result.kind === "confirmed" ? result.sequence : env.headSequence;
    if (roomEpoch === null || sequence === null) return idle;
    state = { kind: "waiting", id, target, roomEpoch, sequence };
  }
  if (state.kind === "saving") return state;
  if (state.kind === "launched")
    return env.nodeState !== "stale" || !env.runBusy ? idle : state;
  if (state.roomEpoch !== env.headRoomEpoch) return idle;
  if (env.headSequence === null || env.headSequence < state.sequence)
    return state;
  if (!env.headConfig || !matchesArea(target.config, env.headConfig))
    return idle;
  if (env.hasPendingCommands || env.runBusy) return state;
  if (!env.inputCurrent) return idle;
  if (!env.canStartRun || !env.canRunSavedGraph) {
    exec({ kind: "notice", notice: "savedWithoutRun" });
    return idle;
  }
  exec({ kind: "run", id, target });
  return { kind: "launched", id, target };
};
