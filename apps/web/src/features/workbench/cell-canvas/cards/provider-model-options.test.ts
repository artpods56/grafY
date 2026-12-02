import { describe, expect, it, vi } from "vitest";

import type { CellSecretInputSpec } from "../cell-contracts";
import {
  MAX_VISIBLE_PROVIDER_MODELS,
  filterProviderModels,
  modelSourceFromSecrets,
} from "./provider-model-options";

function makeSecret(
  statusOverrides: Partial<
    NonNullable<CellSecretInputSpec["vault"]>["status"]
  > = {},
): CellSecretInputSpec {
  return {
    name: "api_key",
    title: "API key",
    state: "configured",
    ready: true,
    revision: "proj-1:[]",
    vault: {
      workspaceId: "ws-1",
      canManageShared: true,
      canEditShared: true,
      canVerify: true,
      credentials: [],
      status: {
        node_id: "node-1",
        name: "api_key",
        configured: true,
        provider_kind: "openai_compatible",
        effective_source: "shared_credential",
        effective_credential_id: "cred-1",
        effective_credential_label: "Key A",
        effective_verification_status: "valid",
        shared_binding_mode: "credential",
        shared_credential_id: "cred-1",
        shared_credential_label: "Key A",
        shared_credential_missing: false,
        deployment_default_available: false,
        supports_verification: true,
        supports_model_listing: true,
        ...statusOverrides,
      },
      provider: { kind: "openai_compatible", fields: [] },
      select: vi.fn(async () => {}),
      verify: vi.fn(async () => ({
        status: "valid" as const,
        message: "ok",
        account_hint: null,
      })),
      listModels: vi.fn(async () => ({
        status: "ok" as const,
        models: ["model-a", "model-b"],
        total_count: 2,
        truncated: false,
        message: null,
      })),
      refresh: vi.fn(async () => {}),
    },
  };
}

describe("modelSourceFromSecrets", () => {
  it("returns null when no secret input supports model listing", () => {
    expect(modelSourceFromSecrets(undefined)).toBeNull();
    const secret = makeSecret({ supports_model_listing: false });
    expect(modelSourceFromSecrets([secret])).toBeNull();
  });

  it("changes cacheKey when the bound credential changes", () => {
    const first = modelSourceFromSecrets([makeSecret()]);
    const second = modelSourceFromSecrets([
      makeSecret({ effective_credential_id: "cred-2" }),
    ]);

    expect(first?.configured).toBe(true);
    expect(second?.configured).toBe(true);
    expect(first?.cacheKey).not.toBe(second?.cacheKey);
  });
});

describe("filterProviderModels", () => {
  const models = Array.from({ length: 12 }, (_, i) => `vendor/model-${i + 1}`);

  it("caps visible results and reports hiddenCount", () => {
    const result = filterProviderModels(
      models,
      "",
      MAX_VISIBLE_PROVIDER_MODELS,
    );
    expect(result.visible).toHaveLength(MAX_VISIBLE_PROVIDER_MODELS);
    expect(result.matchCount).toBe(12);
    expect(result.hiddenCount).toBe(4);
  });

  it("prioritizes prefix matches over substring matches", () => {
    const result = filterProviderModels(
      ["alpha-vision", "vision-pro", "beta-vision-mini"],
      "vision",
      8,
      true,
    );
    expect(result.visible).toEqual([
      "vision-pro",
      "alpha-vision",
      "beta-vision-mini",
    ]);
  });

  it("shows unfiltered top models when filterActive is false", () => {
    const result = filterProviderModels(models, "vendor/model-12", 4, false);
    expect(result.visible).toEqual(models.slice(0, 4));
  });
});
