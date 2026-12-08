import type { NodeFieldOptions } from "@/lib/api";

export const MAX_CURATED_OPTIONS = 200;
export const MAX_CURATED_OPTION_LENGTH = 512;

type Catalog =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "loaded"; result: NodeFieldOptions }
  | { kind: "failed" };

export interface CredentialFieldOptionsState {
  selected: readonly string[];
  query: string;
  catalog: Catalog;
}

type Action =
  | { kind: "load" }
  | { kind: "loaded"; result: NodeFieldOptions }
  | { kind: "failed" }
  | { kind: "search"; query: string }
  | { kind: "select"; value: string; checked: boolean }
  | { kind: "clear" };

type Effect = { kind: "load" };

export function canAddOption(
  selected: readonly string[],
  value: string,
): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_CURATED_OPTION_LENGTH &&
    selected.length < MAX_CURATED_OPTIONS &&
    !selected.includes(value)
  );
}

export function credentialFieldOptionsReducer(
  state: CredentialFieldOptionsState,
  action: Action,
  exec: (effect: Effect) => void,
): CredentialFieldOptionsState {
  switch (action.kind) {
    case "load":
      if (state.catalog.kind === "loading") return state;
      exec({ kind: "load" });
      return { ...state, catalog: { kind: "loading" } };
    case "loaded":
      return { ...state, catalog: { kind: "loaded", result: action.result } };
    case "failed":
      return { ...state, catalog: { kind: "failed" } };
    case "search":
      return { ...state, query: action.query };
    case "select":
      if (!action.checked) {
        return {
          ...state,
          selected: state.selected.filter((value) => value !== action.value),
        };
      }
      return canAddOption(state.selected, action.value)
        ? { ...state, selected: [...state.selected, action.value] }
        : state;
    case "clear":
      return { ...state, selected: [] };
  }
}
