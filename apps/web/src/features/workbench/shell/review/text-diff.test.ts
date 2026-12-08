import { describe, expect, it } from "vitest";

import { diffTokens, hasChanges, wordDiff, wordTokens } from "./text-diff";

function apply(segments: ReturnType<typeof wordDiff>, side: "old" | "new") {
  return segments
    .filter(
      (s) =>
        s.kind === "same" || s.kind === (side === "old" ? "delete" : "insert"),
    )
    .map((s) => s.text)
    .join("");
}

describe("wordTokens", () => {
  it("keeps words and the whitespace between them", () => {
    expect(wordTokens("Vie.  Mans.\nKrystsofori")).toEqual([
      "Vie.",
      "  ",
      "Mans.",
      "\n",
      "Krystsofori",
    ]);
    expect(wordTokens("")).toEqual([]);
  });
});

describe("diffTokens", () => {
  it("finds the shortest edit script", () => {
    const ops = diffTokens(
      ["a", "b", "c", "a", "b", "b", "a"],
      ["c", "b", "a", "b", "a", "c"],
    );
    expect(ops.filter((op) => op.kind !== "same")).toHaveLength(5);
  });

  it("gives up past the edit limit and replaces everything", () => {
    const ops = diffTokens(["a", "b"], ["c", "d"], 1);
    expect(ops.map((op) => op.kind)).toEqual([
      "delete",
      "delete",
      "insert",
      "insert",
    ]);
  });
});

describe("wordDiff", () => {
  it("marks a changed word as removed then added", () => {
    expect(wordDiff("Vie. Mans. Krystofori", "Vie. Mans. Krystsofori")).toEqual(
      [
        { kind: "same", text: "Vie. Mans. " },
        { kind: "delete", text: "Krystofori" },
        { kind: "insert", text: "Krystsofori" },
      ],
    );
  });

  it("joins neighbouring changes across a single space", () => {
    const segments = wordDiff("a b c d", "a x y d");
    expect(segments).toEqual([
      { kind: "same", text: "a " },
      { kind: "delete", text: "b c" },
      { kind: "insert", text: "x y" },
      { kind: "same", text: " d" },
    ]);
  });

  it("rebuilds both texts from the segments", () => {
    const earlier = "The parish of St. Mary,\nbaptised 12 March 1843";
    const now = "The parish of St. Mary's,\nbaptised on 12 March 1843.";
    const segments = wordDiff(earlier, now);
    expect(apply(segments, "old")).toBe(earlier);
    expect(apply(segments, "new")).toBe(now);
    expect(hasChanges(segments)).toBe(true);
  });

  it("reports no changes for the same text", () => {
    expect(hasChanges(wordDiff("same text", "same text"))).toBe(false);
    expect(wordDiff("", "")).toEqual([]);
  });

  it("handles one side empty", () => {
    expect(wordDiff("", "new words")).toEqual([
      { kind: "insert", text: "new words" },
    ]);
    expect(wordDiff("old", "")).toEqual([{ kind: "delete", text: "old" }]);
  });
});
