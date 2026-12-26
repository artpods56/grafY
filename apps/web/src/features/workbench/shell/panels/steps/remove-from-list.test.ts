import { describe, expect, it } from "vitest";

import type { CanvasOrigin } from "@/lib/api";

import {
  isIndexSensitive,
  planRemoveFromList,
  removeFromListConfirm,
} from "./remove-from-list";

const ref = (id: string) => ({
  artifact_id: id,
  artifact_type: "file.jpeg",
  schema_version: 1,
  content_hash: null,
});

const list = (ids: string[]) => ({
  artifact_type: "file.jpeg",
  schema_version: 1,
  item_refs: ids.map(ref),
  ordered: true,
  index_key: "order_index",
  sequence_id: "seq-1",
});

function origin(ids: string[], owners: (string | null)[] | null): CanvasOrigin {
  return {
    id: "origin-1",
    to_node: "read",
    to_port: "page",
    to_plug: null,
    collection_mode: "map",
    role: "constant",
    conversion_path: [],
    source_card_ids: owners,
    value: list(ids),
  } as CanvasOrigin;
}

describe("planRemoveFromList", () => {
  it("takes the page off the list card that owns it", () => {
    const plan = planRemoveFromList({
      nodeId: "read",
      operatorId: "mistral.ocr",
      itemIndex: 1,
      origins: [origin(["a", "b", "c"], ["card", "card", "card"])],
      cards: [{ id: "card", artifactRef: list(["a", "b", "c"]) }],
    });
    expect(plan?.cardId).toBe("card");
    expect(plan?.page).toBe(2);
    expect(plan?.rerun).toBeNull();
    const value = plan?.cardValue;
    expect(
      value && "item_refs" in value
        ? value.item_refs.map((r) => r.artifact_id)
        : null,
    ).toEqual(["a", "c"]);
    // The origin is rewritten in the same plan.
    expect(plan?.originCommands[0]).toMatchObject({
      kind: "update_origin",
      origin_id: "origin-1",
      update: { source_card_ids: ["card", "card"] },
    });
  });

  it("finds the page's place on its own card when two cards feed the list", () => {
    const plan = planRemoveFromList({
      nodeId: "read",
      operatorId: "mistral.ocr",
      itemIndex: 2,
      origins: [origin(["a", "b", "c"], ["one", "two", "two"])],
      cards: [
        { id: "one", artifactRef: ref("a") },
        { id: "two", artifactRef: list(["b", "c"]) },
      ],
    });
    expect(plan?.cardId).toBe("two");
    expect(plan?.cardValue).toMatchObject({ artifact_id: "b" });
  });

  it("changes the origin alone when no card holds the list", () => {
    const plan = planRemoveFromList({
      nodeId: "read",
      operatorId: "mistral.ocr",
      itemIndex: 0,
      origins: [origin(["a", "b"], null)],
      cards: [],
    });
    expect(plan?.cardId).toBeNull();
    expect(plan?.originCommands[0]).toMatchObject({ kind: "update_origin" });
  });

  it("is null when the step's list is not an origin", () => {
    expect(
      planRemoveFromList({
        nodeId: "other",
        operatorId: "x",
        itemIndex: 0,
        origins: [origin(["a"], null)],
        cards: [],
      }),
    ).toBeNull();
  });

  it("names the re-read range only for an index-sensitive step", () => {
    const plan = planRemoveFromList({
      nodeId: "read",
      operatorId: "eval.text",
      itemIndex: 56,
      origins: [
        origin(
          Array.from({ length: 200 }, (_, index) => `i${index}`),
          null,
        ),
      ],
      cards: [],
    });
    expect(plan?.rerun).toEqual({ from: 58, to: 200 });
    if (!plan) throw new Error("no plan");
    expect(removeFromListConfirm(plan, "Evaluate text").body).toContain(
      "Pages 58–200 will be run again.",
    );
    expect(isIndexSensitive("mistral.ocr")).toBe(false);
  });

  it("leaves the range out of an ordinary step's confirm", () => {
    const plan = planRemoveFromList({
      nodeId: "read",
      operatorId: "mistral.ocr",
      itemIndex: 0,
      origins: [origin(["a", "b"], null)],
      cards: [],
    });
    if (!plan) throw new Error("no plan");
    const words = removeFromListConfirm(plan, "Read document");
    expect(words.title).toBe("Remove page 1 from the list?");
    expect(words.body).not.toContain("run again");
  });
});
