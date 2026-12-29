import { describe, expect, it } from "vitest";

import type { NodeFieldOptions } from "@/lib/api/contract";

import {
  cachedFieldOptions,
  rememberFieldOptions,
  loadOptions,
} from "../../config-ui/field-option-cache";
import {
  fieldOptionCacheScope,
  filterFieldOptions,
} from "./dynamic-field-options";

const LISTING: NodeFieldOptions = {
  curated: false,
  status: "ok",
  options: [{ value: "model-a" }, { value: "model-b", label: "Model B" }],
  total_count: 2,
  truncated: false,
  message: null,
};

describe("fieldOptionCacheScope", () => {
  function slot(overrides: Record<string, unknown> = {}) {
    return {
      name: "api_key",
      title: "API key",
      state: "configured" as const,
      ready: true,
      revision: "proj-1:[]",
      vault: {
        status: {
          effective_credential_id: "cred-1",
          effective_source: "shared_credential" as const,
        },
      },
      ...overrides,
    };
  }

  it("invalidates metadata after editing the same credential", () => {
    const original = slot();
    const before = fieldOptionCacheScope("node", [
      {
        ...original,
        vault: {
          ...original.vault,
          credentials: [{ id: "cred-1", updated_at: "before" }],
        },
      },
    ]);

    const after = fieldOptionCacheScope("node", [
      {
        ...original,
        vault: {
          ...original.vault,
          credentials: [{ id: "cred-1", updated_at: "after" }],
        },
      },
    ]);

    expect(after).not.toEqual(before);
  });

  it("names the card, its binding, and the key that binding holds", () => {
    expect(fieldOptionCacheScope("node-1", [slot()])).toBe(
      "node-1{api_key=configured:proj-1:[]:cred-1}",
    );
    expect(fieldOptionCacheScope("node-1", undefined)).toBe("node-1{}");
    // Nothing bound yet: the slot is still named, by what it is not.
    expect(
      fieldOptionCacheScope("node-1", [{ ...slot(), vault: undefined }]),
    ).toBe("node-1{api_key=configured:proj-1:[]:none}");
  });

  it("changes when another key is bound, so a stale listing is not reused", () => {
    const first = fieldOptionCacheScope("node-1", [slot()]);
    const otherKey = fieldOptionCacheScope("node-1", [
      slot({
        vault: {
          status: {
            effective_credential_id: "cred-2",
            effective_source: "shared_credential",
          },
        },
      }),
    ]);
    const otherGraph = fieldOptionCacheScope("node-1", [
      slot({ revision: "proj-2:[]" }),
    ]);
    const otherCard = fieldOptionCacheScope("node-2", [slot()]);

    expect(first).not.toBe(otherKey);
    expect(first).not.toBe(otherGraph);
    expect(first).not.toBe(otherCard);
  });
});

describe("cachedFieldOptions", () => {
  it("keeps only a listing that worked", () => {
    rememberFieldOptions("a", LISTING);
    expect(cachedFieldOptions("a")).toEqual(LISTING);

    rememberFieldOptions("b", { ...LISTING, status: "unreachable" });
    expect(cachedFieldOptions("b")).toBeUndefined();
  });
});

describe("filterFieldOptions", () => {
  const options = Array.from({ length: 12 }, (_unused, index) => ({
    value: `vendor/model-${index + 1}`,
  }));

  it("keeps every match in the list, so the popup scrolls instead of hiding rows", () => {
    const result = filterFieldOptions(options, "");

    expect(result).toHaveLength(12);
    expect(result).toEqual(options);
  });

  it("matches a label as well as a value, prefix first", () => {
    const result = filterFieldOptions(
      [
        { value: "gpt-vision", label: "alpha vision" },
        { value: "x-1", label: "Vision Pro" },
        { value: "beta-vision-mini" },
      ],
      "vision",
    );

    expect(result.map((option) => option.value)).toEqual([
      "x-1",
      "gpt-vision",
      "beta-vision-mini",
    ]);
  });

  it("shows everything while the box still holds an unedited pick", () => {
    const result = filterFieldOptions(options, "vendor/model-12", false);

    expect(result).toEqual(options);
  });
});

it("keeps the latest complete listing when a previous picker response arrives late", async () => {
  const old = Promise.withResolvers<NodeFieldOptions>();
  const first = loadOptions("overlap", () => old.promise, false, true);
  const latest = await loadOptions("overlap", async () => LISTING, true, true);

  old.resolve({ ...LISTING, options: [] });
  await first;

  expect(cachedFieldOptions("overlap")).toBe(latest);
});

it("keeps a full discovery request alive when a curated picker opens", async () => {
  const full = Promise.withResolvers<NodeFieldOptions>();
  const request = loadOptions("curated", () => full.promise, true, false);

  await loadOptions(
    "curated",
    async () => ({ ...LISTING, curated: true, options: [] }),
    false,
    true,
  );
  full.resolve(LISTING);
  await request;

  expect(cachedFieldOptions("curated")).toBe(LISTING);
});
