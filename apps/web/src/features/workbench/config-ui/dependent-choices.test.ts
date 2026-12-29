import { expect, it } from "vitest";
import { runEffectSequence } from "@/lib/state/effect-reducer";
import type { NodeFieldOptions } from "@/lib/api/contract";
import { schemaFields } from "./config-schema";
import { discoveryReducer } from "./dependent-choices";

it("discards a pending reset after a failed listing, even when a refresh succeeds", () => {
  const fields = schemaFields({
    type: "object",
    properties: {
      provider: { type: "string" },
      mode: {
        type: "string",
        enum: ["auto", "fast"],
        default: "auto",
        "x-grafy-enum-from-option": {
          field: "provider",
          fallback: ["auto", "fast"],
        },
      },
    },
  });
  const result: NodeFieldOptions = {
    status: "ok",
    options: [
      { value: "new", dependent_choices: [{ field: "mode", values: [] }] },
    ],
    message: null,
    total_count: 1,
    truncated: false,
    curated: false,
  };
  const key = "scope:provider";
  const config = { provider: "new", mode: "fast" };
  const selection = {
    key,
    value: "new",
    overrides: new Map([["mode", "fast"]]),
  };
  const listed = {
    kind: "listed" as const,
    key,
    source: "provider",
    fields,
    config,
  };

  const transition = runEffectSequence(
    discoveryReducer,
    { listings: new Map() },
    [
      { kind: "edit", fields, selection, retry: false },
      { ...listed, result: { ...result, status: "unreachable" } },
      { ...listed, result },
    ],
  );

  expect(transition.state.pending).toBeUndefined();
  expect(transition.effects).toEqual([]);
});
