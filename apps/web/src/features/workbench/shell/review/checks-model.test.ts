import { describe, expect, it } from "vitest";

import type { ArtifactRefSequence } from "@/lib/api";
import type { OutputCheck } from "@/lib/api/contract";

import {
  checkWrite,
  itemIdentities,
  itemMarks,
  reviewSubsets,
  stripMarks,
} from "./checks-model";

function ref(id: string) {
  return { artifact_id: id, artifact_type: "scalar.text", schema_version: 1 };
}

function list(
  ids: string[],
  metadata: Record<string, unknown> = {},
): ArtifactRefSequence {
  return {
    artifact_type: "scalar.text",
    schema_version: 1,
    item_refs: ids.map(ref),
    ordered: true,
    index_key: "order_index",
    metadata,
  } as ArtifactRefSequence;
}

function check(
  key: string,
  seen: string,
  extra: Partial<OutputCheck> = {},
): OutputCheck {
  return {
    item_key: key,
    seen_artifact_id: seen,
    source_sequence_id: null,
    checked_by: { id: "u1", display_name: "Anna" },
    checked_at: "2026-12-01T14:02:00Z",
    ...extra,
  } as OutputCheck;
}

describe("itemIdentities", () => {
  it("keys items by their source id when the output carries them", () => {
    const ids = itemIdentities(
      list(["r1", "r2"], { source_item_ids: ["s1", "s2"] }),
    );
    expect(ids.map((id) => id.key)).toEqual(["s1", "s2"]);
    expect(ids[1]).toMatchObject({ sourceId: "s2", readingId: "r2" });
  });

  it("falls back to index keys on the list they were read from", () => {
    const ids = itemIdentities(
      list(["r1", "r2"], { source_sequence_id: "seq-1" }),
    );
    expect(ids.map((id) => id.key)).toEqual(["index:0", "index:1"]);
    expect(ids[0]?.sourceSequenceId).toBe("seq-1");
  });

  it("keys a single output as whole", () => {
    expect(itemIdentities(ref("r1"))[0]).toMatchObject({
      key: "whole",
      readingId: "r1",
    });
  });
});

describe("itemMarks", () => {
  it("reads a mark on the same reading as checked and another as a new reading", () => {
    const ids = itemIdentities(
      list(["r1", "r2", "r3"], { source_item_ids: ["s1", "s2", "s3"] }),
    );
    const marks = itemMarks(ids, [check("s1", "r1"), check("s2", "old")]);
    expect(marks[0]).toMatchObject({ state: "checked", by: "Anna" });
    expect(marks[1]?.state).toBe("newReading");
    expect(marks[2]).toBeNull();
  });

  it("never moves an index mark onto a reordered list", () => {
    const ids = itemIdentities(list(["r1"], { source_sequence_id: "seq-2" }));
    expect(
      itemMarks(ids, [check("index:0", "r1", { source_sequence_id: "seq-1" })]),
    ).toEqual([null]);
    expect(
      itemMarks(ids, [
        check("index:0", "r1", { source_sequence_id: "seq-2" }),
      ])[0]?.state,
    ).toBe("checked");
  });
});

describe("checkWrite", () => {
  it("writes the list an index key belongs to, and null to unmark", () => {
    const [byIndex] = itemIdentities(list(["r1"], { source_sequence_id: "q" }));
    expect(checkWrite(byIndex!, "r1")).toEqual({
      item_key: "index:0",
      seen_artifact_id: "r1",
      source_sequence_id: "q",
    });
    const [bySource] = itemIdentities(
      list(["r1"], { source_item_ids: ["s1"] }),
    );
    expect(checkWrite(bySource!, null)).toEqual({
      item_key: "s1",
      seen_artifact_id: null,
    });
  });
});

describe("reviewSubsets", () => {
  it("sorts items into Not checked, Corrected and New reading", () => {
    const subsets = reviewSubsets(
      [
        { state: "checked", by: null, at: "" },
        null,
        { state: "newReading", by: null, at: "" },
        null,
      ],
      [
        null,
        { slot: 0, ref: ref("c"), newReading: false },
        null,
        {
          slot: 1,
          ref: ref("d"),
          newReading: true,
        },
      ],
    );
    expect(subsets).toEqual({
      notChecked: [1, 2, 3],
      corrected: [1, 3],
      newReading: [2, 3],
    });
    expect(
      stripMarks(null, { slot: 0, ref: ref("c"), newReading: true }),
    ).toEqual({ corrected: true, checked: false, newReading: true });
  });
});
