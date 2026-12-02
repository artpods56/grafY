import type { CreateCredential } from "@/lib/api";
import type { EffectReducer } from "@/lib/state/effect-reducer";
import {
  BASE_URL_FIELD,
  choiceFields,
  credentialHost,
  type CredentialProvider,
  type ProviderPreset,
} from "@/features/credentials/provider-presets";

/**
 * A new key typed straight into the node's key list: one row whose mark picks
 * the provider, whose name follows that provider until someone types one, and
 * whose check verifies and saves it. Pure: the row's component renders this
 * and runs the one effect, the save.
 */

export type VaultKeyDraftPhase =
  | { kind: "editing" }
  | { kind: "saving"; anyway: boolean }
  /** `canSave`: the provider could not be asked, so the key may be kept unchecked. */
  | { kind: "failed"; message: string; canSave: boolean };

export interface VaultKeyDraft {
  presetId: string;
  /** Picked from the menu: a pasted key's prefix no longer moves it. */
  presetPicked: boolean;
  /** What the name field holds. Untouched, it is the provider's name. */
  name: string;
  nameEdited: boolean;
  value: string;
  /** Every setting the key can be bound to, typed or defaulted. */
  config: Readonly<Record<string, string>>;
  phase: VaultKeyDraftPhase;
}

export type VaultKeyDraftAction =
  | { kind: "pick-preset"; presetId: string }
  | { kind: "edit-name"; name: string }
  | { kind: "edit-key"; value: string }
  | { kind: "edit-config"; field: string; value: string }
  /** `anyway`: keep a key the provider could not be asked about. */
  | { kind: "submit"; anyway: boolean }
  | { kind: "reject"; message: string; canSave: boolean };

export type VaultKeyDraftEffect = { kind: "save"; body: CreateCredential };

/** `sk-or-…` → `sk-or-`: what a provider's keys start with, from its placeholder. */
function keyPrefix(preset: ProviderPreset): string | null {
  const prefix = preset.keyHint?.replace(/…$/, "") ?? "";
  return prefix.length >= 3 ? prefix : null;
}

/** The preset a pasted key announces by its prefix, if any does. */
export function detectPreset(
  value: string,
  presets: readonly ProviderPreset[],
): ProviderPreset | null {
  const key = value.trim();
  let best: ProviderPreset | null = null;
  for (const preset of presets) {
    const prefix = keyPrefix(preset);
    if (!prefix || !key.startsWith(prefix)) continue;
    if (!best || prefix.length > (keyPrefix(best)?.length ?? 0)) best = preset;
  }
  return best;
}

/** The name an untouched name field shows: the provider's, but never "Custom". */
function trackedName(preset: ProviderPreset): string {
  return preset.editUrl ? "" : preset.name;
}

export function initialVaultKeyDraft(
  provider: CredentialProvider,
  presets: readonly ProviderPreset[],
): VaultKeyDraft {
  const preset = presets[0]!;
  const config: Record<string, string> = {};
  for (const field of [BASE_URL_FIELD, ...provider.fields]) {
    config[field] = provider.defaults?.[field] ?? "";
  }
  return {
    presetId: preset.id,
    presetPicked: false,
    name: trackedName(preset),
    nameEdited: false,
    value: "",
    config,
    phase: { kind: "editing" },
  };
}

function presetOf(
  draft: VaultKeyDraft,
  presets: readonly ProviderPreset[],
): ProviderPreset {
  return presets.find((item) => item.id === draft.presetId) ?? presets[0]!;
}

/** Move to a provider, and the untouched name with it. */
function withPreset(
  draft: VaultKeyDraft,
  preset: ProviderPreset,
): VaultKeyDraft {
  return {
    ...draft,
    presetId: preset.id,
    name: draft.nameEdited ? draft.name : trackedName(preset),
  };
}

/** Any edit retracts a failed save's message: it no longer describes the row. */
function edited(draft: VaultKeyDraft): VaultKeyDraft {
  return draft.phase.kind === "failed"
    ? { ...draft, phase: { kind: "editing" } }
    : draft;
}

export function vaultKeyDraftReducer(
  provider: CredentialProvider,
  presets: readonly ProviderPreset[],
): EffectReducer<VaultKeyDraft, VaultKeyDraftAction, VaultKeyDraftEffect> {
  return (draft, action, exec) => {
    const saving = draft.phase.kind === "saving";
    switch (action.kind) {
      case "pick-preset": {
        const preset = presets.find((item) => item.id === action.presetId);
        if (saving || !preset) return draft;
        return edited({ ...withPreset(draft, preset), presetPicked: true });
      }
      case "edit-name":
        if (saving) return draft;
        return edited({ ...draft, name: action.name, nameEdited: true });
      case "edit-key": {
        if (saving) return draft;
        const next = edited({ ...draft, value: action.value });
        if (draft.presetPicked) return next;
        const detected = detectPreset(action.value, presets);
        return detected ? withPreset(next, detected) : next;
      }
      case "edit-config":
        if (saving) return draft;
        return edited({
          ...draft,
          config: { ...draft.config, [action.field]: action.value },
        });
      case "submit": {
        if (saving) return draft;
        const view = vaultKeyDraftView(draft, provider, presets);
        if (!view.ready) return draft;
        const mayKeep = draft.phase.kind === "failed" && draft.phase.canSave;
        if (action.anyway && !mayKeep) return draft;
        exec({
          kind: "save",
          body: vaultKeyDraftBody(draft, provider, view, action.anyway),
        });
        return { ...draft, phase: { kind: "saving", anyway: action.anyway } };
      }
      case "reject":
        return saving
          ? {
              ...draft,
              phase: {
                kind: "failed",
                message: action.message,
                canSave: action.canSave,
              },
            }
          : draft;
    }
  };
}

/** What the row is drawn from: the provider, its typed fields, its fallback name. */
export interface VaultKeyDraftView {
  preset: ProviderPreset;
  /** The settings typed in on the row, in order: Custom's Base URL, a kind's own. */
  fields: readonly string[];
  /** The endpoint a preset fixes, sent but not shown. */
  fixedUrl: string | null;
  /** The name saved when the name field is left empty. */
  fallbackName: string;
  ready: boolean;
}

export function vaultKeyDraftView(
  draft: VaultKeyDraft,
  provider: CredentialProvider,
  presets: readonly ProviderPreset[],
): VaultKeyDraftView {
  const preset = presetOf(draft, presets);
  const presetUrl = preset.baseUrl || provider.defaults?.[BASE_URL_FIELD];
  // Custom, or a kind whose endpoint nothing fills in: typed on the row.
  const typedUrl = preset.editUrl || !presetUrl;
  const bound = choiceFields({ id: preset.id, provider, preset });
  const fields = bound.filter((field) => field !== BASE_URL_FIELD || typedUrl);
  const host = preset.editUrl
    ? credentialHost(draft.config[BASE_URL_FIELD]?.trim())
    : null;
  return {
    preset,
    fields,
    fixedUrl:
      !typedUrl && bound.includes(BASE_URL_FIELD) ? (presetUrl ?? null) : null,
    fallbackName: host ?? preset.name,
    ready:
      draft.value.trim().length > 0 &&
      fields.every((field) => (draft.config[field] ?? "").trim().length > 0),
  };
}

/** The create request the row stands for. */
export function vaultKeyDraftBody(
  draft: VaultKeyDraft,
  provider: CredentialProvider,
  view: VaultKeyDraftView,
  anyway: boolean,
): CreateCredential {
  const config: Record<string, string> = {};
  if (view.fixedUrl) config[BASE_URL_FIELD] = view.fixedUrl;
  for (const field of view.fields) {
    const value = draft.config[field]?.trim();
    if (value) config[field] = value;
  }
  return {
    provider_kind: provider.kind,
    label: draft.name.trim() || view.fallbackName,
    value: draft.value.trim(),
    verify: provider.supportsVerification !== false,
    verify_config: config,
    save_if_unverified: anyway,
  };
}
