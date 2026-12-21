import { describe, expect, it } from "vitest";

import type { ArtifactRefSequence } from "@/lib/api";
import type { InstanceHistoryEntry } from "@/lib/api/contract";

import {
  COMPARE_PREVIOUS,
  alignEarlier,
  canCompare,
  changesSummary,
  compareChoices,
  earlierItemAt,
  formatWhen,
  lengthNote,
  resolveCompareEntry,
  settingsChanges,
  settingsSnapshot,
  type SettingsNames,
} from "./compare-model";

const names: SettingsNames = {
  operatorTitle: (id) =>
    ({ "llm.mistral": "Mistral OCR", "llm.openai": "OpenAI" })[id] ?? null,
  fieldTitle: (operatorId, field) =>
    ({ model: "Model", prompt: "Prompt" })[field] ?? null,
};

function settings(model: string, engine = "llm.mistral") {
  return {
    operator_id: "read.document",
    operator_version: 1,
    config: { prompt: "Read it" },
    engines: [
      {
        input: "engine",
        operator_id: engine,
        operator_version: 1,
        config: { model },
      },
    ],
  };
}

function list(ids: string[], sources?: string[]): ArtifactRefSequence {
  return {
    artifact_type: "scalar.text",
    schema_version: 1,
    index_key: "i",
    ordered: true,
    item_refs: ids.map((id) => ({
      artifact_id: id,
      artifact_type: "scalar.text",
      schema_version: 1,
    })),
    metadata: sources ? { source_item_ids: sources } : {},
  };
}

function entry(
  id: string,
  overrides: Partial<InstanceHistoryEntry> = {},
): InstanceHistoryEntry {
  return {
    id,
    fingerprint: `fp-${id}`,
    recorded_at: "2026-12-04T14:02:00",
    run_id: null,
    started_by: { id: "u1", display_name: "Anna" },
    settings: settings("gpt-4.1-mini"),
    outputs: { text: list(["a"]) },
    current: false,
    ...overrides,
  };
}

describe("settingsChanges", () => {
  it("names a changed engine field by its schema title", () => {
    const changes = settingsChanges(
      settingsSnapshot(settings("gpt-4.1-mini")),
      settingsSnapshot(settings("gemma-4")),
      names,
    );
    expect(changes).toEqual([
      { field: "Model", from: "gpt-4.1-mini", to: "gemma-4" },
    ]);
    expect(changesSummary(changes)).toBe("Model: gpt-4.1-mini → gemma-4");
    expect(changesSummary(changes, { earlierOnly: true })).toBe(
      "Model: gpt-4.1-mini",
    );
  });

  it("names a swapped engine by its title", () => {
    const changes = settingsChanges(
      settingsSnapshot(settings("x")),
      settingsSnapshot(settings("x", "llm.openai")),
      names,
    );
    expect(changes).toEqual([
      { field: "Engine", from: "Mistral OCR", to: "OpenAI" },
    ]);
  });

  it("spaces out a key without a title and summarises the rest", () => {
    const changes = settingsChanges(
      settingsSnapshot({
        operator_id: "x",
        config: { a_b: 1, prompt: "x", model: "m" },
      }),
      settingsSnapshot({
        operator_id: "x",
        config: { a_b: 2, prompt: "y", model: "n" },
      }),
      names,
    );
    expect(changes?.[0]?.field).toBe("a b");
    expect(changesSummary(changes)).toBe("a b: 1 → 2, Prompt: x → y, +1 more");
  });

  it("distinguishes unavailable settings from matching snapshots", () => {
    const earlier = settingsSnapshot(settings("x"));

    const changes = settingsChanges(earlier, null, names);

    expect(changes).toBeNull();
    expect(changesSummary(changes)).toBe("Settings unavailable");
  });
});

describe("formatWhen", () => {
  const now = new Date(2026, 11, 4, 15, 10);
  it("shows the time today and Yesterday before", () => {
    expect(formatWhen(new Date(2026, 11, 4, 14, 2), now)).toBe("14:02");
    expect(formatWhen(new Date(2026, 11, 3, 9, 30), now)).toBe(
      "Yesterday 09:30",
    );
    expect(formatWhen(new Date(2026, 10, 30, 9, 30), now)).toBe("Nov 30, 2026");
  });
});

describe("compareChoices", () => {
  it.each([
    [null, "Settings unavailable"],
    [settings("gpt-4.1-mini"), "same settings"],
  ] as const)("labels an earlier snapshot of %o", (snapshot, expected) => {
    const entries = [entry("old", { settings: snapshot })];

    const [choice] = compareChoices({
      entries,
      nowSettings: settingsSnapshot(settings("gpt-4.1-mini")),
      names,
      currentUserId: null,
      port: "text",
    });

    expect(choice?.label).toContain(expected);
  });

  it("shows differences beyond the shared prefix and keeps the complete comparison available", () => {
    const prompt =
      "Read every name in the register for the following district ";
    const earlier = { config: { prompt: prompt + "A" } };
    const nowSettings = settingsSnapshot({ config: { prompt: prompt + "B" } });

    const [choice] = compareChoices({
      entries: [entry("old", { settings: earlier })],
      nowSettings,
      names,
      currentUserId: null,
      port: "text",
    });

    expect(choice?.label).toContain("district A → …");
    expect(choice?.label).toContain("district B");
    expect(choice?.earlierSummary).toContain("district A");
    expect(choice?.details).toBe(`prompt: ${prompt}A → ${prompt}B`);
  });

  it("puts Now first and names each earlier entry's changes", () => {
    const now = new Date(2026, 11, 4, 16, 0).getTime();
    const choices = compareChoices({
      entries: [
        entry("new", {
          current: true,
          recorded_at: new Date(2026, 11, 4, 15, 10).toISOString(),
          settings: settings("gemma-4"),
          started_by: { id: "me", display_name: "Me" },
        }),
        entry("old", {
          recorded_at: new Date(2026, 11, 4, 14, 2).toISOString(),
        }),
        entry("none", { outputs: { other: list(["z"]) } }),
      ],
      nowSettings: settingsSnapshot(settings("gemma-4")),
      names,
      currentUserId: "me",
      port: "text",
      now,
    });
    expect(choices.map((choice) => choice.label)).toEqual([
      "Now · 15:10 · you",
      "14:02 · Anna · Model: gpt-4.1-mini → gemma-4",
    ]);
    expect(choices[1]?.earlierSummary).toBe("Model: gpt-4.1-mini");
  });
});

describe("resolveCompareEntry", () => {
  const entries = [
    entry("newest", { current: false }),
    entry("current", { current: true }),
    entry("same", { fingerprint: "fp-current" }),
    entry("older"),
  ];
  it("finds the output before the current one for previous", () => {
    expect(resolveCompareEntry(entries, COMPARE_PREVIOUS, "text")?.id).toBe(
      "older",
    );
    expect(canCompare(entries, "text")).toBe(true);
  });
  it("finds an entry by id, and nothing for an unknown one", () => {
    expect(resolveCompareEntry(entries, "newest", "text")?.id).toBe("newest");
    expect(resolveCompareEntry(entries, "gone", "text")).toBeNull();
    expect(resolveCompareEntry(entries, null, "text")).toBeNull();
  });
  it("has nothing to compare with a single output", () => {
    expect(canCompare([entry("only", { current: true })], "text")).toBe(false);
  });
});

describe("alignEarlier", () => {
  it("aligns by source item id", () => {
    const earlier = list(["e1", "e2", "e3"], ["s1", "s2", "s3"]);
    const now = list(["n3", "n1"], ["s3", "s1"]);
    const alignment = alignEarlier(earlier, now);
    expect(alignment).toEqual([2, 0]);
    expect(earlierItemAt(earlier, alignment, 0)?.artifact_id).toBe("e3");
    expect(lengthNote(earlier, now)).toBe("The earlier output had 3 pages.");
  });

  it("falls back to position without source ids", () => {
    const earlier = list(["e1"]);
    const now = list(["n1", "n2"]);
    expect(alignEarlier(earlier, now)).toEqual([0, null]);
    expect(lengthNote(earlier, now)).toBe("The earlier output had 1 page.");
    expect(lengthNote(now, now)).toBeNull();
  });
});
