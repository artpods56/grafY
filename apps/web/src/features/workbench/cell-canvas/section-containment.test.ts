import { describe, expect, it } from "vitest";

import type { AnnotationVariant, CellCardSurfaceData } from "./cell-contracts";
import {
  clearOfSectionEdges,
  growSectionsToFit,
  resolveSectionMembership,
  sectionMemberIds,
  sectionMinimumSize,
  withSectionMembers,
} from "./section-containment";

type Placed = {
  id: string;
  col: number;
  row: number;
  widthCells: number;
  heightCells: number;
};

function place(
  id: string,
  col: number,
  row: number,
  widthCells: number,
  heightCells: number,
): Placed {
  return { id, col, row, widthCells, heightCells };
}

function annotation(
  variant: AnnotationVariant,
  memberIds?: readonly string[],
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
  section: annotation("section"),
  inner: annotation("section"),
  note: annotation("note"),
  node: NODE,
  other: NODE,
};

describe("reading old sections as named graphs", () => {
  it("reserves explicit members, honours empty lists and assigns a card at most once", () => {
    const cards = [
      place("section", 0, 0, 40, 30),
      place("inner", 2, 2, 20, 12),
      place("empty", 2, 2, 15, 10),
      place("named", 60, 0, 10, 10),
      place("node", 4, 4, 6, 4),
      place("note", 4, 8, 8, 2),
      place("other", 24, 8, 4, 4),
      // Exactly on the border was outside in the old centre rule.
      place("edge", 38, 8, 4, 4),
    ];
    const mixed = {
      ...surfaces,
      empty: annotation("section", []),
      named: annotation("section", ["node", "missing", "section", "node"]),
    };
    const members = resolveSectionMembership(cards, mixed);
    expect(members.get("section")).toEqual(["other"]);
    expect(members.get("inner")).toEqual(["note"]);
    expect(members.get("named")).toEqual(["node"]);
    expect(members.get("empty")).toEqual([]);
    expect(members.size).toBe(4);
    expect([...sectionMemberIds("named", cards, mixed)]).toEqual(["node"]);
    expect([...sectionMemberIds("empty", cards, mixed)]).toEqual([]);
    expect([...sectionMemberIds("inner", cards, mixed)]).toEqual(["note"]);
  });

  it("breaks ties by id independently of document order", () => {
    const cards = [
      place("section", 0, 0, 12, 12),
      place("inner", 2, 2, 12, 12),
      place("node", 4, 4, 6, 4),
    ];
    for (const order of [cards, [...cards].reverse()]) {
      const members = resolveSectionMembership(order, surfaces);
      expect(members.get("inner")).toEqual(["node"]);
      expect(members.get("section")).toEqual([]);
    }
  });
});

describe("section membership", () => {
  it("holds the cards whose centre is inside, and a note too", () => {
    const cards = [
      place("section", 0, 0, 20, 12),
      place("node", 2, 2, 6, 4),
      place("other", 30, 2, 6, 4),
      place("note", 15, 8, 8, 2),
    ];
    expect([...sectionMemberIds("section", cards, surfaces)].sort()).toEqual([
      "node",
      "note",
    ]);
  });

  it("carries what a nested section holds, and never holds itself", () => {
    const cards = [
      place("section", 0, 0, 40, 20),
      place("inner", 2, 2, 20, 10),
      place("node", 4, 4, 6, 4),
    ];
    expect([...sectionMemberIds("section", cards, surfaces)].sort()).toEqual([
      "inner",
      "node",
    ]);
    expect([...sectionMemberIds("inner", cards, surfaces)]).toEqual(["node"]);
  });

  it("lets only the larger of two concentric sections hold the other", () => {
    const cards = [
      place("section", 0, 0, 20, 20),
      place("inner", 5, 5, 10, 10),
    ];
    expect([...sectionMemberIds("inner", cards, surfaces)]).toEqual([]);
  });

  it("adds a moving section's members to the moving set", () => {
    const cards = [
      place("section", 0, 0, 20, 12),
      place("node", 2, 2, 6, 4),
      place("other", 30, 2, 6, 4),
    ];
    expect(
      [...withSectionMembers(new Set(["section"]), cards, surfaces)].sort(),
    ).toEqual(["node", "section"]);
    expect([
      ...withSectionMembers(new Set(["other"]), cards, surfaces),
    ]).toEqual(["other"]);
  });
});

describe("growing a section around a card", () => {
  it("never grows or establishes a resize floor from geometry for explicit membership", () => {
    const cards = [place("section", 0, 0, 20, 12), place("node", 14, 3, 8, 4)];
    for (const ids of [[], ["node"]]) {
      const named = { ...surfaces, section: annotation("section", ids) };
      expect(growSectionsToFit(cards, named).size).toBe(0);
      expect(sectionMinimumSize(cards[0]!, cards, named)).toBeNull();
    }
  });

  it("takes in a card whose centre is inside but whose body hangs over the edge", () => {
    // Centre of the card is at col 18, inside a section that ends at col 20.
    const cards = [place("section", 0, 0, 20, 12), place("node", 14, 3, 8, 4)];
    const grown = growSectionsToFit(cards, surfaces);
    expect(grown.get("section")).toEqual({
      col: 0,
      row: 0,
      widthCells: 23,
      heightCells: 12,
    });
  });

  it("grows toward the left and top as well", () => {
    // Centre (11, 11) is inside; the body reaches to col 7 and row 9.
    const cards = [place("section", 10, 10, 20, 12), place("node", 7, 9, 8, 4)];
    expect(growSectionsToFit(cards, surfaces).get("section")).toEqual({
      col: 6,
      row: 8,
      widthCells: 24,
      heightCells: 14,
    });
  });

  it("leaves a section alone when every card is wholly in or wholly out", () => {
    const cards = [
      place("section", 0, 0, 20, 12),
      place("node", 2, 2, 6, 4),
      place("other", 30, 2, 6, 4),
    ];
    expect(growSectionsToFit(cards, surfaces).size).toBe(0);
  });

  it("does not grow around a card whose centre is outside", () => {
    // The card overlaps the edge but its centre is outside.
    const cards = [place("section", 0, 0, 20, 12), place("node", 18, 3, 8, 4)];
    expect(growSectionsToFit(cards, surfaces).size).toBe(0);
  });

  it("does not grow for a note that straddles the edge", () => {
    const cards = [place("section", 0, 0, 20, 12), place("note", 14, 3, 12, 2)];
    expect(growSectionsToFit(cards, surfaces).size).toBe(0);
  });

  it("keeps growing when the bigger section now holds a neighbour's centre", () => {
    const cards = [
      place("section", 0, 0, 20, 12),
      place("node", 14, 3, 8, 4),
      // Its centre (col 21) is outside until the section has grown to col 23.
      place("other", 18, 6, 6, 4),
    ];
    const grown = growSectionsToFit(cards, surfaces).get("section");
    expect(grown).toEqual({ col: 0, row: 0, widthCells: 25, heightCells: 12 });
  });

  it("grows an outer section around an inner one that hangs over its edge", () => {
    const cards = [
      place("section", 0, 0, 30, 20),
      place("inner", 20, 2, 16, 10),
    ];
    expect(growSectionsToFit(cards, surfaces).get("section")).toEqual({
      col: 0,
      row: 0,
      widthCells: 37,
      heightCells: 20,
    });
  });
});

describe("the smallest a section may be", () => {
  it("stops at the cards it holds, with a cell of air", () => {
    const cards = [
      place("section", 0, 0, 30, 20),
      place("node", 2, 2, 6, 4),
      place("other", 10, 8, 6, 4),
    ];
    expect(sectionMinimumSize(cards[0]!, cards, surfaces)).toEqual({
      widthCells: 17,
      heightCells: 13,
    });
  });

  it("keeps the size of a section already tight against a card", () => {
    const cards = [place("section", 0, 0, 10, 8), place("node", 2, 2, 8, 4)];
    expect(sectionMinimumSize(cards[0]!, cards, surfaces)).toEqual({
      widthCells: 10,
      heightCells: 7,
    });
  });

  it("has no floor for an empty section", () => {
    const cards = [place("section", 0, 0, 30, 20)];
    expect(sectionMinimumSize(cards[0]!, cards, surfaces)).toBeNull();
  });
});

describe("clearing a section's edge", () => {
  const section = { col: 10, row: 10, widthCells: 20, heightCells: 12 };

  it("pushes a card whose centre is outside to the nearest side", () => {
    // Overlaps the left edge by two cells, centre outside on the left.
    const card = { col: 4, row: 12, widthCells: 8, heightCells: 4 };
    expect(clearOfSectionEdges(card, [section])).toEqual({ col: -2, row: 0 });
  });

  it("leaves a card whose centre is inside for the section to grow around", () => {
    const card = { col: 24, row: 12, widthCells: 8, heightCells: 4 };
    expect(clearOfSectionEdges(card, [section])).toEqual({ col: 0, row: 0 });
  });

  it("leaves a card that does not touch the section", () => {
    const card = { col: 0, row: 0, widthCells: 4, heightCells: 4 };
    expect(clearOfSectionEdges(card, [section])).toEqual({ col: 0, row: 0 });
  });

  it("leaves a card that wholly covers a section", () => {
    const card = { col: 0, row: 0, widthCells: 60, heightCells: 40 };
    expect(clearOfSectionEdges(card, [section])).toEqual({ col: 0, row: 0 });
  });
});
