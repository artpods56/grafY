import type { components } from "@/lib/api/generated/grafy";
import type { PresencePerson } from "../../collaboration";

export type ViewSnapshot = components["schemas"]["ViewSessionResponse"];
export type ViewPointer = NonNullable<PresencePerson["viewSession"]>;

export type ViewFollowState =
  | { kind: "idle" }
  | {
      kind: "opening";
      pointer: ViewPointer;
      graphId: string;
      continuous: boolean;
    }
  | { kind: "following"; snapshot: ViewSnapshot }
  | { kind: "local"; snapshot: ViewSnapshot };

export type ViewFollowAction =
  | { kind: "open"; pointer: ViewPointer; graphId: string; continuous: boolean }
  | { kind: "received"; snapshot: ViewSnapshot }
  | { kind: "takeover" }
  | { kind: "leave" };

export function reduceViewFollow(
  state: ViewFollowState,
  action: ViewFollowAction,
): ViewFollowState {
  switch (action.kind) {
    case "open":
      return {
        kind: "opening",
        pointer: action.pointer,
        graphId: action.graphId,
        continuous: action.continuous,
      };
    case "received": {
      if (state.kind === "idle" || state.kind === "local") return state;
      const expected =
        state.kind === "opening" ? state.pointer : state.snapshot;
      const graphId =
        state.kind === "opening" ? state.graphId : state.snapshot.graph_id;
      const next = action.snapshot;
      if (
        next.session_id !== expected.session_id ||
        next.graph_id !== graphId ||
        next.view_id !== expected.view_id ||
        next.revision < expected.revision ||
        (state.kind === "following" && next.revision === expected.revision)
      )
        return state;
      return {
        kind:
          state.kind === "opening" && !state.continuous ? "local" : "following",
        snapshot: next,
      };
    }
    case "takeover":
      if (state.kind === "opening") return { kind: "idle" };
      return state.kind === "following"
        ? { kind: "local", snapshot: state.snapshot }
        : state;
    case "leave":
      return state.kind === "idle" ? state : { kind: "idle" };
  }
}
