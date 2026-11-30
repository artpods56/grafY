import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { tokens } from "@/lib/stylex/tokens.stylex";
import {
  CellGlassStage,
  type StagePipe,
  type StageWell,
} from "./cell-glass-stage";
import { DEFAULT_CELL_GLASS_LOOK } from "./cell-look";

vi.mock("@/lib/stylex/tokens.stylex", () => ({
  tokens: {
    colorBg: "light-dark(#F6F7F9, #0F1114)",
  },
}));

const viewport = { x: 12, y: 24, zoom: 1 };

const well: StageWell = {
  key: "well-1",
  centre: { x: 40, y: 50 },
  exit: "right",
  pipeColor: "#59f",
  portColor: "#def",
  portSequence: false,
  pipeTwin: false,
};

function pipe(id: string, depth: number): StagePipe {
  return {
    id,
    points: [
      { x: 0, y: 0 },
      { x: 80, y: 0 },
      { x: 80, y: 40 },
    ],
    color: "#59f",
    sequence: false,
    depth,
  };
}

function markup(
  overrides: Partial<ComponentProps<typeof CellGlassStage>> = {},
): string {
  return renderToStaticMarkup(
    <CellGlassStage
      viewport={viewport}
      look={DEFAULT_CELL_GLASS_LOOK}
      restingPipes={[]}
      restingWells={[]}
      movingPipes={[]}
      movingWells={[]}
      wipedPipeId={null}
      wipedIntensity={0}
      cellSize={25}
      dragging={false}
      {...overrides}
    />,
  );
}

/** Resting depth planes set opacity. The moving plane does not. */
function restingBlurredPlanes(html: string): number {
  return html.match(/class="plane pipes" style="[^"]*opacity:/g)?.length ?? 0;
}

describe("CellGlassStage frost sheet", () => {
  it("paints a viewport veil and no sheet masks when nothing is cut out", () => {
    const html = markup();
    expect(html).not.toContain("cell-stage-frost");
    expect(html).not.toContain("cell-stage-clear");
    expect(html).toContain('data-cell-frost-veil="true"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain(`background-color:${tokens.colorBg}`);
    expect(html).toContain("opacity:0.5");
    expect(html).toContain('class="veil glass"');
  });

  it("keeps the veil when punched ports still hand the stage their wells", () => {
    const html = markup({ restingWells: [well] });
    expect(html).not.toContain("cell-stage-frost");
    expect(html).not.toContain("cell-stage-clear");
    expect(html).toContain('data-cell-frost-veil="true"');
  });

  it("draws nothing for a clear sheet", () => {
    const html = markup({
      look: { ...DEFAULT_CELL_GLASS_LOOK, frost: 0 },
    });
    expect(html).not.toContain("cell-stage-frost");
    expect(html).not.toContain("data-cell-frost-veil");
  });

  it("keeps the masked sheet when a well is bored", () => {
    for (const wellStyle of ["recessed", "flat"] as const) {
      const html = markup({
        look: { ...DEFAULT_CELL_GLASS_LOOK, well: wellStyle },
        restingWells: [well],
      });
      expect(html, wellStyle).toContain('id="cell-stage-frost"');
      expect(html, wellStyle).toContain('id="cell-stage-clear"');
      expect(html, wellStyle).toContain('mask="url(#cell-stage-frost)"');
      expect(html, wellStyle).toContain('fill-opacity="0.5"');
      expect(html, wellStyle).not.toContain("data-cell-frost-veil");
    }
  });

  it("keeps the masked sheet while a pipe is being wiped", () => {
    const html = markup({
      restingPipes: [pipe("pipe-1", 0)],
      wipedPipeId: "pipe-1",
      wipedIntensity: 1,
    });
    expect(html).toContain('id="cell-stage-frost"');
    expect(html).toContain('id="cell-stage-clear"');
    expect(html).not.toContain("data-cell-frost-veil");
  });

  it("returns to the veil when the wipe intensity is zero", () => {
    const html = markup({
      restingPipes: [pipe("pipe-1", 0)],
      wipedPipeId: "pipe-1",
      wipedIntensity: 0,
    });
    expect(html).not.toContain("cell-stage-frost");
    expect(html).toContain('data-cell-frost-veil="true"');
  });
});

describe("CellGlassStage pipe layers", () => {
  it("does not mount a blurred plane for an empty depth", () => {
    const html = markup();
    expect(restingBlurredPlanes(html)).toBe(0);
  });

  it("mounts only the depths that hold pipes", () => {
    const html = markup({ restingPipes: [pipe("deep", 2)] });
    expect(restingBlurredPlanes(html)).toBe(1);
    expect(html).toContain("brightness(0.88)");
    expect(html).not.toContain("brightness(0.94)");
    expect(html).toContain('data-pipe="deep"');
  });

  it("mounts every occupied depth", () => {
    const html = markup({
      restingPipes: [pipe("a", 0), pipe("b", 1), pipe("c", 2)],
    });
    expect(restingBlurredPlanes(html)).toBe(3);
  });

  it("skips moving pipe and well planes when nothing is moving", () => {
    const idleHtml = markup();
    expect(idleHtml).not.toContain('class="plane pipes"');
    expect(idleHtml).not.toContain('class="plane movingOver"');

    const movingHtml = markup({
      look: { ...DEFAULT_CELL_GLASS_LOOK, well: "recessed" },
      movingPipes: [pipe("moving-1", 0)],
      movingWells: [well],
    });
    expect(movingHtml).toContain('class="plane pipes"');
    expect(movingHtml).toContain('data-pipe="moving-1"');
    expect(movingHtml).toContain('class="plane movingOver"');
  });
});
