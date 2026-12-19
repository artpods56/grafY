"use client";

import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TextInput } from "@/components/ui/field";
import { listCredentialFieldOptions, type Credential } from "@/lib/api";
import type { NodeFieldOptions } from "@/lib/api/contract";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  canAddOption,
  credentialFieldOptionsReducer,
  type CredentialFieldOptionsState,
} from "./credential-field-options-state";
import { credentialFieldLabel } from "./credential-display";

const styles = stylex.create({
  group: {
    display: "grid",
    minWidth: 0,
    gap: "8px",
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  title: {
    padding: 0,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
  },
  row: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "8px",
  },
  status: {
    margin: 0,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
  },
  options: {
    display: "grid",
    gap: "4px",
    overflowY: "auto",
    maxHeight: "168px",
    padding: "4px",
  },
});

type Filters = NonNullable<Credential["field_option_filters"]>;

function optionInputName(fieldName: string) {
  return `curated:${fieldName}`;
}

/** Marks a field the person explicitly returned to the provider's catalog. */
function clearInputName(fieldName: string) {
  return `curated-clear:${fieldName}`;
}

export function readFieldOptionFilters(
  data: FormData,
  fields: readonly string[],
  previous: Filters = {},
): Filters | undefined {
  const filters = fields.map((name) => {
    const values = data
      .getAll(optionInputName(name))
      .filter((value) => typeof value === "string");
    return {
      name,
      values,
      cleared: data.getAll(clearInputName(name)).length > 0,
    };
  });
  const changed = filters.some(({ name, values, cleared }) => {
    if (cleared) return name in previous;
    if (!(name in previous)) return true;
    const saved = previous[name] ?? [];
    return (
      values.length !== saved.length ||
      values.some((value, index) => value !== saved[index])
    );
  });
  return changed
    ? Object.fromEntries(
        filters
          .filter(({ cleared }) => !cleared)
          .map(({ name, values }) => [name, values]),
      )
    : undefined;
}

export function CredentialFieldOptions({
  fieldName,
  saved,
  onLoadCatalog,
  canLoadCatalog = true,
  initialOptions,
  disabled = false,
}: {
  fieldName: string;
  saved?: { workspaceId: string; credentialId: string; usable: boolean };
  onLoadCatalog?: () => Promise<NodeFieldOptions>;
  canLoadCatalog?: boolean;
  /** The saved curation: `undefined` leaves the field on the live catalog. */
  initialOptions?: readonly string[];
  disabled?: boolean;
}) {
  const [state, dispatch] = useEffectReducer(
    credentialFieldOptionsReducer,
    (): CredentialFieldOptionsState => ({
      mode: initialOptions === undefined ? "all" : "curated",
      selected: initialOptions ?? [],
      query: "",
      catalog: { kind: "idle" },
    }),
    (_effect, dispatch) => {
      const load =
        onLoadCatalog ??
        (saved
          ? () =>
              listCredentialFieldOptions(
                saved.workspaceId,
                saved.credentialId,
                fieldName,
              )
          : null);
      if (!load) return;
      void load().then(
        (result) => dispatch({ kind: "loaded", result }),
        () => dispatch({ kind: "failed" }),
      );
    },
  );
  const { mode, selected, query, catalog } = state;
  const models = fieldName === "model";
  const fieldLabel = credentialFieldLabel(fieldName);
  const optionName = models ? "models" : "options";
  const allLabel = models ? "All models" : "All options";
  const listing = catalog.kind === "loaded" ? catalog.result : null;
  const catalogOptions = listing?.status === "ok" ? listing.options : [];
  const options = new Map(
    catalogOptions.map((option) => [option.value, option.label]),
  );
  const queryText = query.trim().toLowerCase();
  const selectedIds = new Set(selected);
  const ids = [...new Set([...selected, ...options.keys()])].filter(
    (id) =>
      id.toLowerCase().includes(queryText) ||
      (options.get(id)?.toLowerCase().includes(queryText) ?? false),
  );
  let catalogStatus = "";
  if (catalog.kind === "failed" || (listing && listing.status !== "ok")) {
    catalogStatus = listing?.message ?? "Could not load the provider catalog.";
  } else if (listing) {
    if (queryText && ids.length === 0) catalogStatus = "No matches.";
    else if (listing.truncated) {
      catalogStatus = `Catalog shows ${listing.options.length} of ${listing.total_count} ${optionName}.`;
    } else if (listing.options.length === 0) {
      catalogStatus = "The catalog is empty.";
    }
  }

  return (
    <fieldset {...stylex.props(styles.group)}>
      <legend {...stylex.props(styles.title)}>
        {models ? "Curated models" : `Curated options for ${fieldLabel}`}
      </legend>
      {mode === "all" && (
        <input type="hidden" name={clearInputName(fieldName)} value="all" />
      )}
      {selected.map((id) => (
        <input
          key={id}
          type="hidden"
          name={optionInputName(fieldName)}
          value={id}
        />
      ))}
      <div {...stylex.props(styles.row)}>
        <p role="status" {...stylex.props(styles.status)}>
          {mode === "all"
            ? allLabel
            : selected.length
              ? `${selected.length} selected`
              : "None selected"}
        </p>
        {mode === "curated" && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={() => dispatch({ kind: "clear" })}
          >
            Use {allLabel.toLowerCase()}
          </Button>
        )}
        {(saved?.usable || onLoadCatalog !== undefined) && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            title={
              onLoadCatalog !== undefined && !canLoadCatalog
                ? "Enter an API key to load the catalog"
                : undefined
            }
            disabled={
              disabled ||
              catalog.kind === "loading" ||
              (onLoadCatalog !== undefined && !canLoadCatalog)
            }
            onClick={() => dispatch({ kind: "load" })}
          >
            {catalog.kind === "loading"
              ? "Loading…"
              : listing
                ? "Reload catalog"
                : "Load provider catalog"}
          </Button>
        )}
      </div>
      {catalogOptions.length > 0 && (
        <TextInput
          aria-label={`Search ${optionName}`}
          placeholder={`Search ${optionName}`}
          value={query}
          disabled={disabled}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          onChange={(event) =>
            dispatch({ kind: "search", query: event.currentTarget.value })
          }
        />
      )}
      {ids.length > 0 && (
        <div {...stylex.props(styles.options)}>
          {ids.map((id) => {
            const label = options.get(id);
            return (
              <Checkbox
                key={id}
                size="sm"
                phoneTouch
                checked={selectedIds.has(id)}
                disabled={
                  disabled ||
                  (!selectedIds.has(id) && !canAddOption(selected, id))
                }
                label={label && label !== id ? `${label} · ${id}` : id}
                onCheckedChange={(checked) =>
                  dispatch({ kind: "select", value: id, checked })
                }
              />
            );
          })}
        </div>
      )}
      {catalogStatus && (
        <p role="status" {...stylex.props(styles.status)}>
          {catalogStatus}
        </p>
      )}
    </fieldset>
  );
}
