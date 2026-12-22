import { describe, expect, it, vi } from "vitest";

import type {
  AnnotationColorToken,
  CellConfigFieldSpec,
  CellInstancePlugItem,
  OperatorCardSurfaceData,
} from "./cell-contracts";
import {
  annotationColorVars,
  cardPreviewMode,
  cardNearViewport,
  cardPictureEdge,
  computeOperatorCardLayout,
  countConfigShelfCells,
} from "./cell-card-geometry";
import { CELL_SIZE, type CellCardModel } from "./cell-model";

// The compiled tokens are `var(--…)` references; the suite-wide mock in
// vitest.setup.ts carries only two hex values, which would hide both a hue
// mix-up and a literal leaking into the output.
vi.mock("@/lib/stylex/tokens.stylex", () => ({
  tokens: new Proxy({}, { get: (_target, name) => `var(--${String(name)})` }),
}));

function field(
  id: string,
  overrides: Partial<CellConfigFieldSpec> = {},
): CellConfigFieldSpec {
  return { id, label: id, kind: "text", value: "", ...overrides };
}

function plug(plugId: string): CellInstancePlugItem {
  return { plugId, label: plugId, connected: false };
}

const card: CellCardModel = {
  id: "op",
  title: "Operator",
  subtitle: "op.kind",
  kind: "operator",
  col: 0,
  row: 0,
  widthCells: 12,
  heightCells: 4,
  ports: [
    {
      id: "in-a",
      name: "a",
      direction: "input",
      rowOffset: 2,
      artifactTypeId: "scalar.text@1",
      shape: "one",
    },
    {
      id: "out-b",
      name: "b",
      direction: "output",
      rowOffset: 4,
      artifactTypeId: "scalar.text@1",
      shape: "one",
    },
    {
      id: "pages:0",
      name: "pages",
      direction: "input",
      rowOffset: 6,
      artifactTypeId: "image.raster@1",
      shape: "one",
    },
  ],
};

function surfaceWithPlugs(count: number): OperatorCardSurfaceData {
  return {
    kind: "operator",
    instancePlugGroups: [
      {
        portName: "pages",
        title: "Pages",
        artifactTypeId: "image.raster@1",
        shape: "one",
        startRowOffset: 6,
        plugs: Array.from({ length: count }, (_, index) =>
          plug(`pages:${index}`),
        ),
        canAdd: true,
      },
    ],
    configFields: [field("mode")],
  };
}

describe("countConfigShelfCells", () => {
  it("takes no rows without fields", () => {
    expect(countConfigShelfCells([])).toBe(0);
  });

  it("pairs two adjacent half-width fields on one shelf", () => {
    expect(
      countConfigShelfCells([field("a", { span: 1 }), field("b", { span: 1 })]),
    ).toBe(1);
  });

  it("flushes a lone half-width field before a full-width one", () => {
    // One dense row, one cell, for the lone half shelf and one for the full
    // shelf; a third full-width row takes a third cell.
    expect(
      countConfigShelfCells([field("a", { span: 1 }), field("b", { span: 2 })]),
    ).toBe(2);
    expect(
      countConfigShelfCells([
        field("a", { span: 1 }),
        field("b", { span: 2 }),
        field("c"),
      ]),
    ).toBe(3);
    expect(
      countConfigShelfCells([
        field("a", { span: 1 }),
        field("b", { span: 1 }),
        field("c"),
      ]),
    ).toBe(2);
  });

  it("gives a multiline field's three dense rows three cells", () => {
    expect(
      countConfigShelfCells([field("prompt", { kind: "multiline" })]),
    ).toBe(3);
  });
});

describe("computeOperatorCardLayout", () => {
  it("centres every regular port on its cell row", () => {
    const plan = computeOperatorCardLayout(card, { kind: "operator" });
    expect(plan.portYOffsets["in-a"]).toBe(2.5 * CELL_SIZE);
    expect(plan.portYOffsets["out-b"]).toBe(4.5 * CELL_SIZE);
    expect(plan.portBand).toEqual({ startRow: 1, heightCells: 6 });
    expect(plan.headerRow).toBe(0);
    expect(plan.plugBand).toBeNull();
    // The last port's row, then one empty row for the plate's bottom inset.
    expect(plan.totalHeightCells).toBe(8);
  });

  it("leaves instance plug ports out of the regular port band", () => {
    const plan = computeOperatorCardLayout(card, surfaceWithPlugs(2));
    expect(plan.portBand).toEqual({ startRow: 1, heightCells: 4 });
    // Plugs on rows 6 and 7, the "Add" row on 8.
    expect(plan.plugBand).toEqual({ startRow: 6, heightCells: 3 });
    // One empty row between bands, and one under the config shelves.
    expect(plan.configBand).toEqual({ startRow: 10, heightCells: 1 });
    expect(plan.totalHeightCells).toBe(12);
    expect(plan.portYOffsets["pages:1"]).toBe(7.5 * CELL_SIZE);
  });

  it("adds a plug as one port pitch without moving anything above it", () => {
    const before = computeOperatorCardLayout(card, surfaceWithPlugs(2));
    const after = computeOperatorCardLayout(card, surfaceWithPlugs(3));

    expect(after.configBand?.startRow).toBe(
      (before.configBand?.startRow ?? 0) + 1,
    );
    expect(after.totalHeightCells).toBe(before.totalHeightCells + 1);
    expect(after.portBand).toEqual(before.portBand);
    expect(after.portYOffsets["in-a"]).toBe(before.portYOffsets["in-a"]);
    expect(after.portYOffsets["out-b"]).toBe(before.portYOffsets["out-b"]);
    expect(after.portYOffsets["pages:2"]).toBe(8.5 * CELL_SIZE);
  });

  it("collapses the appendix to two rows and keeps four rows at least open", () => {
    const appendix = {
      title: "Last run",
      kindBadge: "table",
      heightCells: 4,
      summaryText: "12 rows",
    };
    const open = computeOperatorCardLayout(card, {
      kind: "operator",
      appendix,
    });
    const collapsed = computeOperatorCardLayout(card, {
      kind: "operator",
      appendix: { ...appendix, collapsed: true },
    });
    const short = computeOperatorCardLayout(card, {
      kind: "operator",
      appendix: { ...appendix, heightCells: 1 },
    });
    const singleOutput = computeOperatorCardLayout(card, {
      kind: "operator",
      appendix: {
        ...appendix,
        kind: "output",
        heightCells: 3,
        outputs: [
          {
            port: "text",
            label: "Text",
            count: 1,
            kind: "single",
            typeLabel: "Text",
            artifactIds: ["art-1"],
          },
        ],
      },
    });

    // An appendix closes the card itself: no empty row under it.
    expect(open.appendixBand).toEqual({ startRow: 8, heightCells: 4 });
    expect(open.totalHeightCells).toBe(12);
    expect(collapsed.appendixBand).toEqual({ startRow: 8, heightCells: 2 });
    expect(collapsed.totalHeightCells).toBe(10);
    expect(short.appendixBand?.heightCells).toBe(4);
    expect(singleOutput.appendixBand).toEqual({ startRow: 8, heightCells: 3 });
    expect(singleOutput.totalHeightCells).toBe(11);
  });

  it("never shrinks below the model's own height", () => {
    const plan = computeOperatorCardLayout(
      { ...card, ports: [], heightCells: 19 },
      { kind: "operator" },
    );
    expect(plan.totalHeightCells).toBe(19);
  });

  it("starts the area after ports and puts settings immediately underneath", () => {
    const surface: OperatorCardSurfaceData = {
      kind: "operator",
      areaPreview: {
        workspaceId: "ws",
        input: { kind: "none" },
        page: 0,
        window: null,
        boundFields: [],
        bandCells: 12,
      },
      configFields: [field("page")],
    };
    const ports = card.ports.map((port) => ({ ...port, rowOffset: 1 }));

    const plan = computeOperatorCardLayout({ ...card, ports }, surface);

    expect(plan.areaBand).toEqual({ startRow: 3, heightCells: 12 });
    expect(plan.configBand?.startRow).toBe(15);
  });
});

describe("annotationColorVars", () => {
  const colors: AnnotationColorToken[] = [
    "slate",
    "blue",
    "emerald",
    "amber",
    "violet",
    "rose",
  ];

  it("gives each colour its own theme-aware values with no hex literal", () => {
    const seen = new Set<string>();
    for (const color of colors) {
      const vars = annotationColorVars(color);
      for (const value of [vars.border, vars.fill, vars.text]) {
        expect(value).not.toMatch(/#/);
        expect(value).toMatch(/^light-dark\(/);
        expect(value).not.toContain("undefined");
        seen.add(value);
      }
    }
    expect(seen.size).toBe(colors.length * 3);
  });
});

describe("cardNearViewport", () => {
  // A 40x24 cell card (1000x600 px) at the canvas origin.
  const card = { col: 0, row: 0, widthCells: 40, heightCells: 24 };
  const viewSize = { width: 1000, height: 600 };

  it("keeps every card live while the canvas size is unknown", () => {
    expect(
      cardNearViewport(card, { x: 0, y: 0, zoom: 1 }, { width: 0, height: 0 }),
    ).toBe(true);
  });

  it("sees a card inside the viewport", () => {
    expect(cardNearViewport(card, { x: 0, y: 0, zoom: 1 }, viewSize)).toBe(
      true,
    );
  });

  it("sees a card inside the cull margin beyond the viewport", () => {
    // 1200 px right of the origin: past the 1000 px view, inside its
    // half-view 500 px margin.
    const offscreen = { col: 48, row: 0, widthCells: 8, heightCells: 8 };
    expect(cardNearViewport(offscreen, { x: 0, y: 0, zoom: 1 }, viewSize)).toBe(
      true,
    );
  });

  it("culls a card beyond the cull margin", () => {
    // 5000 px right of the origin: past the view and its 500 px margin.
    const far = { col: 200, row: 0, widthCells: 8, heightCells: 8 };
    expect(cardNearViewport(far, { x: 0, y: 0, zoom: 1 }, viewSize)).toBe(
      false,
    );
  });

  it("follows a pan: the same far card becomes near after the view moves to it", () => {
    const far = { col: 200, row: 0, widthCells: 8, heightCells: 8 };
    expect(cardNearViewport(far, { x: 0, y: 0, zoom: 1 }, viewSize)).toBe(
      false,
    );
    expect(cardNearViewport(far, { x: -5000, y: 0, zoom: 1 }, viewSize)).toBe(
      true,
    );
  });

  it("covers more world per view at a lower zoom", () => {
    // Zoom 0.5 shows 2000 px of world in the same 1000 px view, with a
    // 1000 px margin: a card at 2500 px is near again.
    const distant = { col: 100, row: 0, widthCells: 8, heightCells: 8 };
    expect(cardNearViewport(distant, { x: 0, y: 0, zoom: 1 }, viewSize)).toBe(
      false,
    );
    expect(cardNearViewport(distant, { x: 0, y: 0, zoom: 0.5 }, viewSize)).toBe(
      true,
    );
    const farther = { col: 160, row: 0, widthCells: 8, heightCells: 8 };
    expect(cardNearViewport(farther, { x: 0, y: 0, zoom: 0.5 }, viewSize)).toBe(
      false,
    );
  });

  it("culls vertically as well", () => {
    const below = { col: 0, row: 200, widthCells: 8, heightCells: 8 };
    expect(cardNearViewport(below, { x: 0, y: 0, zoom: 1 }, viewSize)).toBe(
      false,
    );
    expect(cardNearViewport(below, { x: 0, y: -5000, zoom: 1 }, viewSize)).toBe(
      true,
    );
  });
});

describe("cardPreviewMode", () => {
  const card = { col: 0, row: 0, widthCells: 18, heightCells: 12 };
  const viewSize = { width: 1000, height: 600 };
  const idle = {
    focused: false,
    soleSelected: false,
    editing: false,
    linked: false,
  };

  it("settles a card near the viewport that nobody is working on", () => {
    expect(cardPreviewMode(card, idle, { x: 0, y: 0, zoom: 1 }, viewSize)).toBe(
      "settled",
    );
  });

  it("goes live only for its closed list of reasons, wherever the card is", () => {
    for (const engagement of [
      { ...idle, focused: true },
      { ...idle, editing: true },
      { ...idle, linked: true },
    ]) {
      expect(
        cardPreviewMode(
          // 5000 px away and shrunken by a 0.15 zoom: geometry says no.
          { col: 200, row: 0, widthCells: 10, heightCells: 8 },
          engagement,
          { x: 0, y: 0, zoom: 0.15 },
          viewSize,
        ),
      ).toBe("live");
    }
  });

  it("never mounts or tears down a viewer across a zoom gesture", () => {
    for (const widthCells of [10, 18, 24]) {
      for (const zoom of [1.25, 1, 0.67, 0.66, 0.5, 0.15, 0.5, 1.25]) {
        expect(
          cardPreviewMode(
            { ...card, widthCells },
            idle,
            { x: 0, y: 0, zoom },
            viewSize,
          ),
        ).toBe("settled");
        expect(
          cardPreviewMode(
            { ...card, widthCells },
            { ...idle, soleSelected: true },
            { x: 0, y: 0, zoom },
            viewSize,
          ),
        ).toBe("selected");
      }
    }
  });

  it("is offscreen far outside the viewport", () => {
    expect(
      cardPreviewMode(card, idle, { x: -5000, y: 0, zoom: 1 }, viewSize),
    ).toBe("offscreen");
  });

  it("counts nothing as on screen before the canvas has measured itself", () => {
    expect(
      cardPreviewMode(
        card,
        idle,
        { x: 0, y: 0, zoom: 1 },
        { width: 0, height: 0 },
      ),
    ).toBe("offscreen");
    expect(
      cardPreviewMode(
        card,
        { ...idle, soleSelected: true },
        { x: 0, y: 0, zoom: 1 },
        { width: 0, height: 0 },
      ),
    ).toBe("selected");
  });
});

describe("cardPictureEdge", () => {
  // 20 cells are 500px at 100%.
  const card = { widthCells: 20, heightCells: 10 };

  it.each([
    [0.15, 2, 256],
    [1, 1, 512],
    [1, 2, 1024],
    [4, 2, 1024],
  ])("at zoom %s on a %sx display is %s", (zoom, pixelRatio, edge) => {
    expect(cardPictureEdge(card, zoom, pixelRatio)).toBe(edge);
  });
});
