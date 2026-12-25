import { describe, expect, it, vi } from "vitest";
import * as model from "./cell-model";
import { detectCellDockedJoins } from "./cell-docking";
import {
  ATTACHMENT_HEIGHT_PX,
  ATTACHMENT_WIDTH_PX,
  solvePipeAttachmentAnchors,
} from "./cell-pipe-attachments";
import {
  cardWorldRect,
  portWorldCenter,
  type CellCardModel,
  type CellPipeModel,
  type CellPort,
  type RoutedCellPipe,
  type WorldPoint,
} from "./cell-model";
import { routeCellGraph } from "./cell-router";

const output: CellPort = {
  id: "out",
  name: "Result",
  direction: "output",
  artifactTypeId: "result",
  rowOffset: 3,
  shape: "one",
};
const input: CellPort = { ...output, id: "in", direction: "input" };
const source: CellCardModel = {
  id: "source",
  title: "Source",
  subtitle: "",
  col: 0,
  row: 0,
  widthCells: 4,
  heightCells: 6,
  ports: [output],
};
const target: CellCardModel = {
  ...source,
  id: "target",
  col: 28,
  ports: [input],
};
const obstacle: CellCardModel = {
  ...source,
  id: "obstacle",
  col: 14,
  ports: [],
};
const pipe: CellPipeModel = {
  id: "pipe",
  sourceCardId: source.id,
  sourcePortId: output.id,
  targetCardId: target.id,
  targetPortId: input.id,
  projectionLabel: "field.name",
};
const resolveColor = (type: string) => `color:${type}`;
const baseParams = {
  cards: [source, target],
  dockedJoins: [],
  resolveColor,
};

function routed(id: string, points: WorldPoint[]): RoutedCellPipe {
  return {
    id,
    points,
    cellPath: [],
    sourceExit: "right",
    targetExit: "left",
    depth: 0,
  };
}

describe("solvePipeAttachmentAnchors", () => {
  it.each([{ pipes: [] }, { pipes: [pipe] }])(
    "skips card geometry when no pipe needs a pill ($pipes.length pipes)",
    ({ pipes }) => {
      const measure = vi.spyOn(model, "cardWorldRect");
      try {
        const attachments = solvePipeAttachmentAnchors({
          ...baseParams,
          pipes,
          routedPipes: new Map(),
          activePipeIds: new Set(),
        });

        expect(attachments).toEqual([]);
        expect(measure).not.toHaveBeenCalled();
      } finally {
        measure.mockRestore();
      }
    },
  );

  it("hides labeled pipes until they are active and includes blank pills on request", () => {
    const unlabeled = { ...pipe, id: "unlabeled", projectionLabel: null };
    const conversion = {
      ...pipe,
      id: "converted",
      projectionLabel: "",
      conversionLabel: "2 conv",
    };
    const points = [
      portWorldCenter(source, output),
      portWorldCenter(target, input),
    ];
    const params = {
      ...baseParams,
      pipes: [unlabeled, conversion],
      routedPipes: new Map([
        [unlabeled.id, routed(unlabeled.id, points)],
        [conversion.id, routed(conversion.id, points)],
      ]),
    };

    // A label alone no longer claims canvas space: nothing is active.
    expect(solvePipeAttachmentAnchors(params)).toEqual([]);
    // Interest in a pipe reveals its pill, labels and all.
    expect(
      solvePipeAttachmentAnchors({
        ...params,
        activePipeIds: new Set([conversion.id]),
      }),
    ).toEqual([
      {
        pipeId: "converted",
        anchor: { x: 400, y: 87.5 },
        segmentOrientation: "horizontal",
        widthCells: 6,
        heightCells: 1,
        label: "2 conv",
        conversionLabel: "2 conv",
        color: "color:result",
        enabled: true,
        isDocked: false,
      },
    ]);
    expect(
      solvePipeAttachmentAnchors({
        ...params,
        activePipeIds: new Set([conversion.id, unlabeled.id]),
      }).map(({ pipeId, label }) => [pipeId, label]),
    ).toEqual([
      ["converted", "2 conv"],
      ["unlabeled", ""],
    ]);
    expect(
      solvePipeAttachmentAnchors({ ...params, includeAll: true }).map(
        ({ pipeId, label }) => [pipeId, label],
      ),
    ).toEqual([
      ["converted", "2 conv"],
      ["unlabeled", ""],
    ]);
  });

  it("carries the pipe's remove wording onto its pill", () => {
    const graph = {
      cards: [source, { ...target, col: 4 }],
      pipes: [
        { ...pipe, removeLabel: "Unlink (keep snapshot)" },
        { ...pipe, id: "plain", sourcePortId: "missing" },
      ],
    };
    const { dockedJoins } = detectCellDockedJoins(graph, () => "seam-color");
    const attachments = solvePipeAttachmentAnchors({
      ...graph,
      routedPipes: new Map(),
      dockedJoins,
      resolveColor,
      includeAll: true,
    });
    expect(attachments[0]?.removeLabel).toBe("Unlink (keep snapshot)");
    expect(
      attachments.every((a) => a.pipeId !== "plain" || !("removeLabel" in a)),
    ).toBe(true);
  });

  it("anchors a docked pill on the seam and preserves its join color", () => {
    const graph = {
      cards: [source, { ...target, col: 4 }],
      pipes: [{ ...pipe, conversionLabel: "1 conv", enabled: false }],
    };
    const { dockedJoins } = detectCellDockedJoins(graph, () => "seam-color");

    expect(
      solvePipeAttachmentAnchors({
        ...graph,
        routedPipes: new Map(),
        dockedJoins,
        resolveColor,
      }),
    ).toEqual([
      {
        pipeId: "pipe",
        anchor: { x: 100, y: 87.5 },
        segmentOrientation: "horizontal",
        widthCells: 6,
        heightCells: 1,
        label: "field.name",
        conversionLabel: "1 conv",
        color: "seam-color",
        enabled: false,
        isDocked: true,
      },
    ]);
  });

  it("places the pill clear of cards and endpoint wells on a real routed graph", () => {
    const graph = { cards: [source, obstacle, target], pipes: [pipe] };
    const { pipes: routedPipes } = routeCellGraph(graph, {
      exits: "side",
      underCards: "avoid",
      depth: false,
    });

    const attachments = solvePipeAttachmentAnchors({
      ...baseParams,
      ...graph,
      routedPipes,
      activePipeIds: new Set([pipe.id]),
    });
    expect(attachments).toHaveLength(1);
    const [attachment] = attachments;
    if (!attachment) throw new Error("Expected a routed pill");
    expect(attachment.segmentOrientation).toBe("horizontal");

    const { x, y } = attachment.anchor;
    const halfWidth = ATTACHMENT_WIDTH_PX / 2;
    const halfHeight = ATTACHMENT_HEIGHT_PX / 2;
    for (const card of graph.cards) {
      const rect = cardWorldRect(card);
      expect(
        x + halfWidth <= rect.x ||
          x - halfWidth >= rect.x + rect.width ||
          y + halfHeight <= rect.y ||
          y - halfHeight >= rect.y + rect.height,
      ).toBe(true);
    }
    for (const port of [
      portWorldCenter(source, output),
      portWorldCenter(target, input),
    ]) {
      const dx = Math.max(0, Math.abs(x - port.x) - halfWidth);
      const dy = Math.max(0, Math.abs(y - port.y) - halfHeight);
      expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(37.5);
    }
  });

  it("uses a clear quarter point when a long segment's midpoint is covered", () => {
    const route = routed(pipe.id, [
      portWorldCenter(source, output),
      portWorldCenter(target, input),
    ]);

    expect(
      solvePipeAttachmentAnchors({
        ...baseParams,
        cards: [source, obstacle, target],
        pipes: [pipe],
        routedPipes: new Map([[pipe.id, route]]),
        activePipeIds: new Set([pipe.id]),
      }),
    ).toMatchObject([
      { anchor: { x: 256.25, y: 87.5 }, segmentOrientation: "horizontal" },
    ]);
  });

  it("keeps a vertical fallback and skips routes without a nonzero segment", () => {
    const start = { x: 125, y: 75 };
    const end = { x: 125, y: 125 };
    const collapsed = { ...pipe, id: "collapsed" };

    expect(
      solvePipeAttachmentAnchors({
        ...baseParams,
        pipes: [collapsed, pipe],
        routedPipes: new Map([
          [collapsed.id, routed(collapsed.id, [start, start])],
          [pipe.id, routed(pipe.id, [start, start, end])],
        ]),
        activePipeIds: new Set([pipe.id]),
      }),
    ).toMatchObject([
      {
        pipeId: "pipe",
        anchor: { x: 125, y: 100 },
        segmentOrientation: "vertical",
      },
    ]);
  });

  it("separates parallel pills by pipe ID regardless of input order", () => {
    const first = { ...pipe, id: "a" };
    const second = { ...pipe, id: "b" };
    const routedPipes = new Map([
      [
        first.id,
        routed(first.id, [
          { x: 125, y: 75 },
          { x: 675, y: 75 },
        ]),
      ],
      [
        second.id,
        routed(second.id, [
          { x: 125, y: 89 },
          { x: 675, y: 89 },
        ]),
      ],
    ]);
    const expected = [
      { pipeId: "a", anchor: { x: 400, y: 75 } },
      // A 25px pill clears its neighbour 28px across.
      { pipeId: "b", anchor: { x: 400, y: 117 } },
    ];

    for (const pipes of [
      [first, second],
      [second, first],
    ]) {
      expect(
        solvePipeAttachmentAnchors({
          ...baseParams,
          pipes,
          routedPipes,
          activePipeIds: new Set([first.id, second.id]),
        }),
      ).toMatchObject(expected);
    }
  });

  it("shows attention states by default and informative labels for active pipes", () => {
    const start = { x: 125, y: 75 };
    const end = { x: 675, y: 75 };
    const mapped: CellPipeModel = {
      ...pipe,
      id: "mapped",
      projectionLabel: null,
      collectionMode: "map",
    };
    const disabled: CellPipeModel = {
      ...pipe,
      id: "disabled",
      projectionLabel: null,
      enabled: false,
    };
    const incompatible: CellPipeModel = {
      ...pipe,
      id: "incompatible",
      projectionLabel: null,
      incompatible: true,
    };
    const hovered: CellPipeModel = {
      ...pipe,
      id: "hovered",
      projectionLabel: null,
      sourcePortLabel: "text_out",
    };
    const routedPipes = new Map([
      [mapped.id, routed(mapped.id, [start, end])],
      [disabled.id, routed(disabled.id, [start, end])],
      [incompatible.id, routed(incompatible.id, [start, end])],
      [hovered.id, routed(hovered.id, [start, end])],
    ]);
    const summarize = (
      attachments: readonly ReturnType<
        typeof solvePipeAttachmentAnchors
      >[number][],
    ) =>
      attachments.map(({ pipeId, label, enabled }) => ({
        pipeId,
        label,
        enabled,
      }));

    // Attention states stay visible without interest in the pipe.
    expect(
      summarize(
        solvePipeAttachmentAnchors({
          ...baseParams,
          pipes: [mapped, disabled, incompatible, hovered],
          routedPipes,
        }),
      ),
    ).toEqual([
      { pipeId: "disabled", label: "Disabled", enabled: false },
      { pipeId: "incompatible", label: "Incompatible", enabled: true },
    ]);

    // Interest reveals the informative labels, each item included.
    expect(
      summarize(
        solvePipeAttachmentAnchors({
          ...baseParams,
          pipes: [mapped, disabled, incompatible, hovered],
          routedPipes,
          activePipeIds: new Set(["hovered", "mapped"]),
        }),
      ),
    ).toEqual([
      { pipeId: "disabled", label: "Disabled", enabled: false },
      { pipeId: "hovered", label: "text_out", enabled: true },
      { pipeId: "incompatible", label: "Incompatible", enabled: true },
      { pipeId: "mapped", label: "each item", enabled: true },
    ]);

    // A value held for a step in a Graph says what a call does with it.
    const held = { ...hovered, sourcePortLabel: "artifact" };
    const roleLabel = (originRole: "constant" | "example") =>
      solvePipeAttachmentAnchors({
        ...baseParams,
        pipes: [{ ...held, originRole }],
        routedPipes,
        activePipeIds: new Set([held.id]),
      })[0]?.label;
    expect(roleLabel("constant")).toBe("Constant");
    expect(roleLabel("example")).toBe("Example");
  });
});
