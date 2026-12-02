import type { ProviderModelList } from "@/lib/api";

import type { CellSecretInputSpec } from "../cell-contracts";

/** Maximum model rows shown at once so large provider catalogs stay scannable. */
export const MAX_VISIBLE_PROVIDER_MODELS = 8;

export interface ProviderModelSource {
  readonly configured: boolean;
  readonly cacheKey: string;
  readonly listModels: () => Promise<ProviderModelList>;
}

/**
 * Picks the node's secret slot that can list models for a `provider-model` field.
 * The cache key changes whenever the bound credential or its dependencies change.
 */
export function modelSourceFromSecrets(
  secretInputs: readonly CellSecretInputSpec[] | undefined,
): ProviderModelSource | null {
  if (!secretInputs?.length) return null;
  for (const secret of secretInputs) {
    const vault = secret.vault;
    if (!vault?.listModels) continue;
    if (vault.status.supports_model_listing === false) continue;
    const configured = secret.state === "configured" && secret.ready;
    const credentialIdentity =
      vault.status.effective_credential_id ?? vault.status.effective_source;
    return {
      configured,
      cacheKey: `${secret.name}:${secret.revision}:${credentialIdentity}`,
      listModels: vault.listModels,
    };
  }
  return null;
}

export interface FilteredProviderModels {
  readonly visible: readonly string[];
  readonly matchCount: number;
  readonly hiddenCount: number;
}

/**
 * Filters and caps provider models for the inline picker.
 *
 * When the text box still holds an exact match for a known model (for example
 * right after opening the picker to switch models), all models are shown so
 * the user can pick another one without clearing the field first.
 */
export function filterProviderModels(
  models: readonly string[],
  query: string,
  limit: number = MAX_VISIBLE_PROVIDER_MODELS,
  filterActive: boolean = true,
): FilteredProviderModels {
  const needle = filterActive ? query.trim().toLowerCase() : "";
  const matches =
    needle.length === 0
      ? [...models]
      : [
          ...models.filter((model) => model.toLowerCase().startsWith(needle)),
          ...models.filter(
            (model) =>
              !model.toLowerCase().startsWith(needle) &&
              model.toLowerCase().includes(needle),
          ),
        ];
  const visible = matches.slice(0, Math.max(1, limit));
  return {
    visible,
    matchCount: matches.length,
    hiddenCount: Math.max(0, matches.length - visible.length),
  };
}
