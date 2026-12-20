import { describe, expect, it } from "vitest";
import {
  CANVAS_LAB_CONNECTIONS,
  CANVAS_LAB_SECTIONS,
  DEFAULT_CANVAS_LAB,
  canvasLabChange,
  encodeCanvasLab,
  readCanvasLab,
} from "./canvas-lab";

describe("Canvas lab URLs", () => {
  it("round-trips every control in a stable order", () => {
    const settings = {
      material: "frost",
      well: "recessed",
      corners: "sharp",
      stackStyle: "deck",
      blur: 1.2,
      frost: 0.75,
      cardFill: 0.72,
      grid: false,
      pipe: "fibre",
      exits: "side",
      underCards: "avoid",
      depth: false,
      glide: "fly",
      glideMs: 420,
      stepEaseMs: 60,
      flyBeyond: 1.5,
    } satisfies typeof DEFAULT_CANVAS_LAB;
    const encoded = encodeCanvasLab(settings);
    expect(encoded).toBe(
      "1:glass:frost,well:recessed,corners:sharp,stack:deck,blur:1.2,frost:0.75,fill:72,grid:0,pipe:fibre,exits:side,under:avoid,depth:0,glide:fly,glidems:420,stepms:60,flyfar:1.5",
    );
    expect(readCanvasLab(encoded)).toEqual(settings);
  });

  it("keeps defaults for unknown values and clamps finite numbers", () => {
    const overrides =
      "1:future:3,well:drilled,grid:false,depth:0,blur:99,frost:-1,fill:0";
    expect(readCanvasLab(overrides)).toEqual({
      ...DEFAULT_CANVAS_LAB,
      depth: false,
      blur: 12,
      frost: 0,
      cardFill: 0.2,
    });
    expect(readCanvasLab("2:well:punched")).toEqual(DEFAULT_CANVAS_LAB);
    expect(
      readCanvasLab("1:blur:,frost:Infinity,fill:0x80,well:flat:invalid"),
    ).toEqual(DEFAULT_CANVAS_LAB);
  });

  it("ships Glass with free routing and keeps Fibre links working", () => {
    expect(DEFAULT_CANVAS_LAB.pipe).toBe("glass");
    expect(DEFAULT_CANVAS_LAB.underCards).toBe("free");
    expect(readCanvasLab("1:pipe:fibre").pipe).toBe("fibre");
  });

  it.each(["lines", "curves"])(
    "selects Avoid with %s and accepts manual overrides",
    (pipe) => {
      const [style, routing] = CANVAS_LAB_CONNECTIONS;
      expect(style?.key).toBe("pipe");
      expect(routing?.key).toBe("under");
      const selected = {
        ...DEFAULT_CANVAS_LAB,
        ...canvasLabChange(style!, pipe),
      };
      const url = `1:pipe:${pipe},under:avoid`;
      expect(encodeCanvasLab(selected)).toBe(url);
      expect(readCanvasLab(url)).toEqual(selected);
      for (const value of ["free", "gaps"]) {
        const manual = { ...selected, ...canvasLabChange(routing!, value) };
        expect(manual.underCards).toBe(value);
        expect(readCanvasLab(encodeCanvasLab(manual))).toEqual(manual);
      }
      expect(readCanvasLab("1")).toEqual(DEFAULT_CANVAS_LAB);
    },
  );

  it("offers a single control for each setting in the lab", () => {
    const controls = [
      ...CANVAS_LAB_CONNECTIONS,
      ...CANVAS_LAB_SECTIONS.flatMap((section) => section.controls),
    ];
    expect(controls).toHaveLength(Object.keys(DEFAULT_CANVAS_LAB).length);
    expect(new Set(controls.map((control) => control.key)).size).toBe(
      controls.length,
    );
  });

  it("uses the saved grid preference until the URL overrides it", () => {
    const saved = { ...DEFAULT_CANVAS_LAB, grid: false };
    expect(readCanvasLab("1", saved).grid).toBe(false);
    const explicit = encodeCanvasLab({ ...saved, grid: true }, saved);
    expect(explicit).toBe("1:grid:1");
    expect(readCanvasLab(explicit, saved).grid).toBe(true);
  });
});
