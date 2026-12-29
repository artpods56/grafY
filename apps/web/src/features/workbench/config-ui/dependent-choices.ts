import type { NodeFieldOptions } from "@/lib/api/contract";
import type { SchemaField } from "./config-schema";

export function dependentField(
  field: SchemaField,
  saved: unknown,
  selected: unknown,
  listing?: NodeFieldOptions,
): SchemaField | null {
  const hint = field.enumFromOption;
  const initial = field.defaultValue;
  if (!hint || typeof initial !== "string") return field;
  const option =
    listing?.status === "ok"
      ? listing.options.find((item) => item.value === selected)
      : undefined;
  const choices = option?.dependent_choices?.find(
    (item) => item.field === field.name,
  );
  const allowed = choices?.values ?? hint.fallback;
  const values = [
    initial,
    ...allowed.filter(
      (value) => value !== initial && field.enumValues?.includes(value),
    ),
  ];
  // Retain a way to see and clear an incompatible saved override.
  const incompatible = typeof saved === "string" && !values.includes(saved);
  if (choices && values.length === 1 && !incompatible) return null;
  const label = choices?.default_label;
  return {
    ...field,
    enumValues: values,
    enumLabels: label
      ? {
          ...field.enumLabels,
          [initial]: `${field.enumLabels?.[initial] ?? initial} (${label})`,
        }
      : field.enumLabels,
    widget: incompatible || values.length > 4 ? undefined : field.widget,
  };
}

type Selection = {
  key: string;
  value: unknown;
  overrides: ReadonlyMap<string, unknown>;
};
export type Discovery = {
  listings: ReadonlyMap<string, NodeFieldOptions | undefined>;
  pending?: Selection;
};
type Action =
  | {
      kind: "edit";
      retry: boolean;
      selection: Selection;
      fields: readonly SchemaField[];
    }
  | {
      kind: "listed";
      key: string;
      result?: NodeFieldOptions;
      fields: readonly SchemaField[];
      config: Readonly<Record<string, unknown>>;
      source: string;
    }
  | { kind: "clear" };

/** Only a local edit can request a reset. If discovery arrives later, both
 * the source and its override must still match that edit. */
export function discoveryReducer(
  state: Discovery,
  action: Action,
  exec: (effect: { kind: "reset"; field: SchemaField }) => void,
): Discovery {
  if (action.kind === "clear") return { listings: new Map() };
  let listings = state.listings;
  let selection = state.pending;
  if (action.kind === "edit") {
    selection = action.selection;
    if (action.retry || !listings.has(selection.key))
      return { listings, pending: selection };
  } else {
    listings = new Map(listings).set(action.key, action.result);
    if (!selection || selection.key !== action.key)
      return { listings, pending: selection };
    if (selection.value !== action.config[action.source]) return { listings };
  }
  const listing = listings.get(selection.key);
  if (listing?.status !== "ok") return { listings };
  const option = listing.options.find((item) => item.value === selection.value);
  for (const choices of option?.dependent_choices ?? []) {
    const field = action.fields.find((item) => item.name === choices.field);
    const saved = selection.overrides.get(choices.field);
    if (!field || typeof saved !== "string" || saved === field.defaultValue)
      continue;
    if (action.kind === "listed" && action.config[choices.field] !== saved)
      continue;
    if (!choices.values.includes(saved)) exec({ kind: "reset", field });
  }
  return { listings };
}
