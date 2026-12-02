import { describe, expect, it } from "vitest";

import { providerPresets } from "@/features/credentials/provider-presets";
import { runEffectReducer } from "@/lib/state/effect-reducer";

import {
  detectPreset,
  initialVaultKeyDraft,
  vaultKeyDraftReducer,
  vaultKeyDraftView,
  type VaultKeyDraft,
  type VaultKeyDraftAction,
} from "./vault-key-draft";

const provider = { kind: "openai_compatible", fields: [] };
const presets = providerPresets(provider.kind);
const reducer = vaultKeyDraftReducer(provider, presets);

function run(draft: VaultKeyDraft, ...actions: VaultKeyDraftAction[]) {
  let state = draft;
  const effects = [];
  for (const action of actions) {
    const step = runEffectReducer(reducer, state, action);
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects };
}

const start = initialVaultKeyDraft(provider, presets);

describe("vault key draft", () => {
  it("starts on the first provider, named after it", () => {
    expect(start.presetId).toBe("openrouter");
    expect(start.name).toBe("OpenRouter");
    expect(vaultKeyDraftView(start, provider, presets).ready).toBe(false);
  });

  it("reads a provider from a key's prefix", () => {
    expect(detectPreset("sk-or-v1-x", presets)?.id).toBe("openrouter");
    expect(detectPreset("sk-proj-x", presets)?.id).toBe("openai");
    expect(detectPreset("  AIzaSy", presets)?.id).toBe("gemini");
    expect(detectPreset("sk-x", presets)).toBeNull();
  });

  it("follows the provider with the name until the name is typed", () => {
    const picked = run(start, { kind: "pick-preset", presetId: "gemini" });
    expect(picked.state.name).toBe("Gemini");
    const typed = run(
      picked.state,
      { kind: "edit-name", name: "Research" },
      { kind: "pick-preset", presetId: "openai" },
    );
    expect(typed.state.name).toBe("Research");
    // Custom is not a name: an untouched field waits for the endpoint's host.
    const custom = run(start, { kind: "pick-preset", presetId: "custom" });
    expect(custom.state.name).toBe("");
  });

  it("lets a pasted key move the provider only until one is picked", () => {
    const pasted = run(start, { kind: "edit-key", value: "AIzaSy" });
    expect(pasted.state.presetId).toBe("gemini");
    const picked = run(
      start,
      { kind: "pick-preset", presetId: "ollama" },
      { kind: "edit-key", value: "AIzaSy" },
    );
    expect(picked.state.presetId).toBe("ollama");
  });

  it("saves a fixed provider's endpoint and its name", () => {
    const { state, effects } = run(
      start,
      { kind: "edit-key", value: " sk-or-synthetic " },
      { kind: "submit", anyway: false },
    );
    expect(state.phase).toEqual({ kind: "saving", anyway: false });
    expect(effects).toEqual([
      {
        kind: "save",
        body: {
          provider_kind: "openai_compatible",
          label: "OpenRouter",
          value: "sk-or-synthetic",
          verify: true,
          verify_config: { base_url: "https://openrouter.ai/api/v1" },
          save_if_unverified: false,
        },
      },
    ]);
  });

  it("names an unnamed Custom key after its host, and needs the endpoint", () => {
    const blank = run(
      start,
      { kind: "pick-preset", presetId: "custom" },
      { kind: "edit-key", value: "synthetic" },
      { kind: "submit", anyway: false },
    );
    expect(blank.effects).toEqual([]);
    const { effects } = run(
      blank.state,
      {
        kind: "edit-config",
        field: "base_url",
        value: "https://lab.example/v1",
      },
      { kind: "submit", anyway: false },
    );
    expect(effects[0]?.body.label).toBe("lab.example");
    expect(effects[0]?.body.verify_config).toEqual({
      base_url: "https://lab.example/v1",
    });
  });

  it("keeps a key anyway only after the provider could not be asked", () => {
    const ready = run(start, { kind: "edit-key", value: "synthetic" }).state;
    expect(run(ready, { kind: "submit", anyway: true }).effects).toEqual([]);
    const refused = run(
      ready,
      { kind: "submit", anyway: false },
      { kind: "reject", message: "Rejected.", canSave: false },
    ).state;
    expect(run(refused, { kind: "submit", anyway: true }).effects).toEqual([]);
    const unreachable = run(
      ready,
      { kind: "submit", anyway: false },
      { kind: "reject", message: "Unreachable.", canSave: true },
    ).state;
    const kept = run(unreachable, { kind: "submit", anyway: true });
    expect(kept.effects[0]?.body.save_if_unverified).toBe(true);
    // An edit retracts the message, and with it the way to keep the key.
    const edited = run(unreachable, { kind: "edit-name", name: "Lab" }).state;
    expect(edited.phase).toEqual({ kind: "editing" });
  });

  it("ignores edits while a save is in flight", () => {
    const saving = run(
      start,
      { kind: "edit-key", value: "synthetic" },
      { kind: "submit", anyway: false },
    ).state;
    const after = run(
      saving,
      { kind: "edit-key", value: "other" },
      { kind: "pick-preset", presetId: "gemini" },
      { kind: "submit", anyway: false },
    );
    expect(after.state).toBe(saving);
    expect(after.effects).toEqual([]);
  });
});
