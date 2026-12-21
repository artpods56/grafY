// @vitest-environment jsdom

import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { tokens } from "@/lib/stylex/tokens.stylex";
import {
  CellGlassStage,
  RecessedWell,
  type StagePipe,
  type StageWell,
} from "./cell-glass-stage";
import { DEFAULT_CELL_GLASS_LOOK } from "./cell-look";
import * as paths from "./pipe-path";
import { PIPE_FAMILIES } from "./pipe-visuals";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("@/lib/stylex/tokens.stylex", () => ({
  tokens: {
    colorBg: "light-dark(#F6F7F9, #0F1114)",
  },
}));

const viewport = { x: 12, y: 24, zoom: 1 };
const viewSize = { width: 800, height: 600 };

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

type StageProps = Partial<ComponentProps<typeof CellGlassStage>>;

function stage(overrides: StageProps) {
  return (
    <CellGlassStage
      viewport={viewport}
      viewSize={viewSize}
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
    />
  );
}

function markup(overrides: StageProps = {}): string {
  return renderToStaticMarkup(stage(overrides));
}

/** Resting depth planes set opacity. The moving plane does not. */
function restingBlurredPlanes(html: string): number {
  return (
    html.match(/class="boundedPlane pipes" style="[^"]*opacity:/g)?.length ?? 0
  );
}

function boundedPlanes(html: string, kind: "pipes" | "through"): string[] {
  return (
    html.match(
      new RegExp(`<div[^>]*class="boundedPlane ${kind}"[\\s\\S]*?</div>`, "g"),
    ) ?? []
  );
}

function throughPathD(html: string, clipId: string): string {
  const clip = html
    .split(`<clipPath id="${clipId}">`)[1]
    ?.split("</clipPath>")[0];
  expect(clip).toBeDefined();
  expect(clip?.match(/<path/g) ?? []).toHaveLength(1);
  expect(clip).not.toContain("<circle");
  return clip?.match(/d="([^"]*)"/)?.[1] ?? "";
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

  it("does not paint a selected route over the current hover", () => {
    const html = markup({
      restingPipes: [pipe("selected", 0), pipe("hovered", 0)],
      highlightedPipeIds: new Set(["hovered"]),
      wipedPipeId: "selected",
      wipedIntensity: 1,
    });
    expect(html).not.toContain('data-pipe-wipe="selected"');
    expect(html).toContain('data-cell-frost-veil="true"');
  });
});

describe("CellGlassStage through layer", () => {
  const holeToHole: StagePipe = {
    id: "p1",
    points: [
      { x: 30, y: 40 },
      { x: 60, y: 40 },
      { x: 60, y: 90 },
      { x: 110, y: 90 },
    ],
    color: "#59f",
    sequence: false,
    depth: 0,
  };
  const twoDiscPath =
    "M20 40a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z " +
    "M100 90a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z";

  it("draws one clip path with a disc at each pipe end", () => {
    const html = markup({ restingPipes: [holeToHole] });
    expect(html).toContain('id="cell-stage-through-resting"');
    expect(html).toContain('data-pipe-through="p1"');
    // The discs are the pipes' ends, cut exactly as the plates cut them.
    expect(throughPathD(html, "cell-stage-through-resting")).toBe(twoDiscPath);
  });

  it("bounds the through SVG and keeps its world transform and clip", () => {
    const html = markup({
      viewport: { x: 12, y: 24, zoom: 0.5 },
      restingPipes: [holeToHole],
    });
    const [plane] = boundedPlanes(html, "through");
    expect(plane).toContain('viewBox="-30 -30 860 660"');
    expect(plane).toContain('transform="translate(12 24) scale(0.5)"');
    expect(plane).toContain('clip-path="url(#cell-stage-through-resting)"');
    expect(plane).toContain(`d="${twoDiscPath}"`);
  });

  it("keeps a shared end in one disc subpath", () => {
    const shared: StagePipe = {
      ...holeToHole,
      id: "p2",
      points: [
        { x: 30, y: 40 },
        { x: 110, y: 90 },
      ],
    };
    const html = markup({ restingPipes: [holeToHole, shared] });
    expect(throughPathD(html, "cell-stage-through-resting")).toBe(twoDiscPath);
  });

  it("bores no through layer for gutter wells", () => {
    const html = markup({
      look: { ...DEFAULT_CELL_GLASS_LOOK, well: "recessed" },
      restingPipes: [holeToHole],
    });
    expect(html).not.toContain("data-pipe-through");
    expect(html).not.toContain("cell-stage-through");
  });

  it("draws the moving copy in its own plane while a card drags", () => {
    const html = markup({ movingPipes: [holeToHole] });
    expect(html).toContain('id="cell-stage-through-moving"');
    expect(html).toContain('data-pipe-through="p1"');
    expect(throughPathD(html, "cell-stage-through-moving")).toBe(twoDiscPath);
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

  it("bounds resting and moving blurred pipes and scales their blur", () => {
    const html = markup({
      viewport: { x: 12, y: 24, zoom: 0.5 },
      restingPipes: [pipe("resting", 0)],
      movingPipes: [pipe("moving", 0)],
    });
    const planes = boundedPlanes(html, "pipes");
    expect(planes).toHaveLength(2);
    for (const plane of planes) {
      expect(plane).toContain('viewBox="-30 -30 860 660"');
      expect(plane).toContain('transform="translate(12 24) scale(0.5)"');
      expect(plane).toContain("blur(1.5px)");
      expect(plane).not.toContain("translate3d");
    }
  });

  it("skips moving pipe and well planes when nothing is moving", () => {
    const idleHtml = markup();
    expect(idleHtml).not.toContain('class="boundedPlane pipes"');
    expect(idleHtml).not.toContain('class="plane movingOver"');

    const movingHtml = markup({
      look: { ...DEFAULT_CELL_GLASS_LOOK, well: "recessed" },
      movingPipes: [pipe("moving-1", 0)],
      movingWells: [well],
    });
    expect(movingHtml).toContain('class="boundedPlane pipes"');
    expect(movingHtml).toContain('data-pipe="moving-1"');
    expect(movingHtml).toContain('class="plane movingOver"');
  });
});

describe("CellGlassStage connection focus", () => {
  it("changes opacity immediately on both pipe planes while port glow still fades", () => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <>
        {stage({
          restingPipes: [pipe("focus", 0), pipe("other", 1)],
          highlightedPipeIds: new Set(["focus"]),
        })}
        <svg>
          <RecessedWell
            well={well}
            liquid
            design="glass-opus"
            prefix="test"
            glow
          />
        </svg>
      </>,
    );

    const dimmed = host.querySelectorAll('[data-pipe-tone="dimmed"]');
    expect(dimmed).toHaveLength(2);
    for (const layer of dimmed) {
      expect(layer.classList.contains("fade")).toBe(false);
      expect(layer.getAttribute("opacity")).toBe("0.32");
    }
    expect(host.querySelector('[data-port-glow="on"].fade')).toBeTruthy();
  });

  it.each(PIPE_FAMILIES)(
    "emphasises $label without routing or replacing hit paths",
    ({ value }) => {
      const host = document.createElement("div");
      const root = createRoot(host);
      const trace = vi.spyOn(paths, "pipePath");
      const props = {
        look: { ...DEFAULT_CELL_GLASS_LOOK, pipe: value },
        restingPipes: [
          pipe("focus", 1),
          { ...pipe("other", 0), sequence: true },
        ],
        onPipeSelect: vi.fn(),
      };
      try {
        act(() => root.render(stage(props)));
        const hit = host.querySelector('[data-pipe-hit="other"]')!;
        expect(hit).toBeTruthy();
        const before = hit.getAttribute("d");
        const inactive = host.querySelector('[data-pipe="other"]')!;
        expect(inactive.querySelector('[data-strands="2"]')).toBeTruthy();
        const ink = host.querySelector('[data-pipe="focus"] path')!;
        const width = Number(ink.getAttribute("stroke-width"));
        if (value === "curves" || value === "lines") {
          expect(host.innerHTML).not.toContain("blur(");
        }
        expect(trace).toHaveBeenCalled();
        trace.mockClear();
        act(() =>
          root.render(
            stage({
              ...props,
              highlightedPipeIds: new Set(["focus"]),
              wipedPipeId: "focus",
              wipedIntensity: 0.5,
            }),
          ),
        );
        expect(trace).not.toHaveBeenCalled();
        expect(host.querySelector('[data-pipe-hit="other"]')).toBe(hit);
        expect(hit.getAttribute("d")).toBe(before);
        expect(Number(ink.getAttribute("stroke-width"))).toBeGreaterThan(width);
        expect(inactive.getAttribute("opacity")).toBe("0.32");
        expect(
          host
            .querySelector('[data-pipe-through="other"]')
            ?.getAttribute("opacity"),
        ).toBe("0.32");
        expect(host.querySelector('[data-pipe-wipe="focus"]')).toBeTruthy();
        hit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(props.onPipeSelect).toHaveBeenCalledWith("other");
        act(() =>
          root.render(stage({ ...props, highlightedPipeIds: new Set() })),
        );
        expect(inactive.hasAttribute("opacity")).toBe(false);
      } finally {
        trace.mockRestore();
        act(() => root.unmount());
      }
    },
  );

  it("keeps isolated-out paths dim, unpickable and clear of the wipe", () => {
    const host = document.createElement("div");
    host.innerHTML = markup({
      restingPipes: [pipe("active", 0), pipe("muted", 0)],
      movingPipes: [{ ...pipe("moving", 2), disabled: true }],
      highlightedPipeIds: new Set(["active", "muted"]),
      mutedPipeIds: new Set(["muted", "moving"]),
      wipedPipeId: "muted",
      wipedIntensity: 1,
    });
    expect(host.querySelector('[data-pipe-hit="active"]')).toBeTruthy();
    expect(host.querySelector('[data-pipe-hit="muted"]')).toBeNull();
    expect(host.querySelector("[data-pipe-wipe]")).toBeNull();
    const muted = host.querySelectorAll('[data-pipe-tone="muted"]');
    expect(muted).toHaveLength(4);
    for (const layer of muted) {
      expect(Number(layer.getAttribute("opacity"))).toBeLessThanOrEqual(0.12);
      if (layer.getAttribute("data-pipe") === "moving") {
        expect(layer.getAttribute("stroke-dasharray")).toBe("7 5");
        expect(Number(layer.getAttribute("opacity"))).toBeCloseTo(
          0.12 * 0.76 * 0.45,
        );
      }
    }
  });
});
