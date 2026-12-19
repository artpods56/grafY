import type { NodeSecretStatus } from "@/lib/api";
import type { NodeFieldOption, NodeFieldOptions } from "@/lib/api/contract";

import type { CellSecretInputSpec } from "../cell-contracts";

const MAX_CACHED_FIELDS = 32;
const optionCache = new Map<string, NodeFieldOptions>();

/** The last listing for one card field, or nothing once it went stale. */
export function cachedFieldOptions(key: string): NodeFieldOptions | undefined {
  return optionCache.get(key);
}

/** Only a listing that worked is worth repeating to the next focus. */
export function rememberFieldOptions(
  key: string,
  result: NodeFieldOptions,
): void {
  if (result.status !== "ok" || result.curated) return;
  if (optionCache.has(key)) {
    optionCache.delete(key);
  } else if (optionCache.size >= MAX_CACHED_FIELDS) {
    const oldest = optionCache.keys().next().value;
    if (oldest !== undefined) optionCache.delete(oldest);
  }
  optionCache.set(key, result);
}

/** Test hook: the cache outlives one mount, so cases have to separate. */
export function clearFieldOptionCache(): void {
  optionCache.clear();
}

type ListingRequest = {
  key: string;
  includeAll: boolean;
  useCache: boolean;
  refresh: boolean;
};

type ListingState =
  | { kind: "idle" }
  | { kind: "loading"; request: ListingRequest }
  | { kind: "loaded"; request: ListingRequest; result: NodeFieldOptions }
  | { kind: "error"; request: ListingRequest; message: string };

type ListingAction =
  | { kind: "reset" }
  | { kind: "load"; request: ListingRequest }
  | { kind: "loaded"; request: ListingRequest; result: NodeFieldOptions }
  | { kind: "error"; request: ListingRequest; message: string };

type ListingEffect = { kind: "list"; request: ListingRequest };

export function fieldOptionsListingReducer(
  state: ListingState,
  action: ListingAction,
  exec: (effect: ListingEffect) => void,
): ListingState {
  switch (action.kind) {
    case "reset":
      return { kind: "idle" };
    case "load":
      exec({ kind: "list", request: action.request });
      return { kind: "loading", request: action.request };
    case "loaded":
    case "error":
      return state.kind === "loading" && state.request === action.request
        ? action
        : state;
  }
}

/**
 * The part of a card's secret slot a listing is cached under: which slot, what
 * it is now, and the key it resolves through.
 */
export type FieldOptionSecretSlot = Pick<
  CellSecretInputSpec,
  "name" | "state" | "revision"
> & {
  vault?: {
    status: Pick<
      NodeSecretStatus,
      "effective_credential_id" | "effective_source"
    >;
  };
};

/**
 * One card's secret slots as a single string.
 *
 * A field's choices come out of the key the node holds, so both halves count:
 * the binding a listing was read under, and which key that binding pointed at.
 * Bind another key and every listing cached for the card goes with it.
 */
export function fieldOptionCacheScope(
  cardId: string,
  secretInputs: readonly FieldOptionSecretSlot[] | undefined,
): string {
  const slots = (secretInputs ?? []).map((secret) => {
    const status = secret.vault?.status;
    const bound =
      status?.effective_credential_id ?? status?.effective_source ?? "none";
    return `${secret.name}=${secret.state}:${secret.revision}:${bound}`;
  });
  return `${cardId}{${slots.join(",")}}`;
}

function optionMatches(option: NodeFieldOption, needle: string): boolean {
  return (
    option.value.toLowerCase().includes(needle) ||
    (option.label?.toLowerCase().includes(needle) ?? false)
  );
}

function optionStartsWith(option: NodeFieldOption, needle: string): boolean {
  return (
    option.value.toLowerCase().startsWith(needle) ||
    (option.label?.toLowerCase().startsWith(needle) ?? false)
  );
}

/**
 * Filters one field's choices for the inline picker.
 *
 * Every match stays in the list — the popup's listbox scrolls to the rest,
 * so no row hides behind a "showing X of Y" count. While the box still holds
 * a value the listing offered — right after opening the picker to switch
 * away from it — everything shows, because filtering by what is already
 * chosen would hide exactly what the person came to change.
 */
export function filterFieldOptions(
  options: readonly NodeFieldOption[],
  query: string,
  filterActive: boolean = true,
): readonly NodeFieldOption[] {
  const needle = filterActive ? query.trim().toLowerCase() : "";
  if (needle.length === 0) return options;
  return [
    ...options.filter((option) => optionStartsWith(option, needle)),
    ...options.filter(
      (option) =>
        !optionStartsWith(option, needle) && optionMatches(option, needle),
    ),
  ];
}
