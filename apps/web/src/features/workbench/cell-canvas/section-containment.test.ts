import { describe, expect, it } from "vitest";

import type { AnnotationVariant, CellCardSurfaceData } from "./cell-contracts";
import { withSectionMembers } from "./section-containment";

function annotation(
  variant: AnnotationVariant,
  memberIds: readonly string[] = [],
): CellCardSurfaceData {
  return {
    kind: "annotation",
    variant,
    memberIds,
    color: "slate",
    title: "",
    bodyText: "",
    layer: "under-cards",
  };
}

const NODE = { kind: "operator" } as unknown as CellCardSurfaceData;

const surfaces = {
  section: annotation("section", ["node", "note"]),
  empty: annotation("section", []),
  note: annotation("note"),
  node: NODE,
  other: NODE,
};
const cards = Object.keys(surfaces).map((id) => ({ id }));

const moving = (
  ids: readonly string[],
  scene: Readonly<Record<string, CellCardSurfaceData>> = surfaces,
) => [...withSectionMembers(new Set(ids), cards, scene)].sort();

describe("section membership", () => {
  it("adds a moving section's cards and notes to the moving set", () => {
    expect(moving(["section"])).toEqual(["node", "note", "section"]);
  });

  it("keeps the rest of the selection beside the members", () => {
    expect(moving(["section", "other"])).toEqual([
      "node",
      "note",
      "other",
      "section",
    ]);
  });

  it("moves an empty section by itself", () => {
    expect(moving(["empty"])).toEqual(["empty"]);
  });

  it("does not carry the section when only a member moves", () => {
    expect(moving(["node"])).toEqual(["node"]);
  });

  it("skips members missing from this canvas and never carries another frame", () => {
    const scene = {
      ...surfaces,
      section: annotation("section", ["node", "missing", "empty"]),
    };

    expect(moving(["section"], scene)).toEqual(["node", "section"]);
  });
});
