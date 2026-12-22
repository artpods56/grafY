import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { nextPassiveInterior, zoomOpticsStyle } from "./zoom-lod";

describe("nextPassiveInterior", () => {
  it.each([
    [false, 0.5, false],
    [false, 0.499, true],
    [true, 0.5, true],
    [true, 0.539, true],
    [true, 0.54, false],
  ] as const)("from %s at zoom %s is %s", (passive, zoom, expected) => {
    const next = nextPassiveInterior(passive, zoom);

    expect(next).toBe(expected);
  });
});

describe("zoomOpticsStyle", () => {
  it.each([
    [0.15, 0, 0, 0, 0],
    [0.18, 0, 0, 0.12, 0],
    [0.22, 0, 0, 0.63, 0],
    [0.25, 0, 0.13, 1, 0],
    [0.35, 0, 0.57, 1, 0.17],
    [0.45, 0.29, 1, 1, 0.5],
    [0.525, 0.5, 1, 1, 0.75],
    [0.6, 0.71, 1, 1, 1],
    [0.7, 1, 1, 1, 1],
    [2, 1, 1, 1, 1],
  ])(
    "fades type and hairlines at zoom %s",
    (zoom, micro, title, headline, hairline) => {
      const style = zoomOpticsStyle(zoom);

      expect(style).toEqual({
        "--cell-micro-text-opacity": micro,
        "--cell-title-opacity": title,
        "--cell-headline-opacity": headline,
        "--cell-hairline-opacity": hairline,
      });
    },
  );
});

describe("zoom fade readers", () => {
  it("are solid off the canvas, where the properties are unset", () => {
    const root = join(process.cwd(), "src");
    const sources = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((path) => /\.tsx?$/.test(path) && !path.includes(".test."))
      .map((path) => readFileSync(join(root, path), "utf8"));

    const reads = sources.flatMap(
      (source) => source.match(/var\(--cell-[a-z-]+-opacity[^)]*\)/g) ?? [],
    );

    expect(reads.length).toBeGreaterThan(0);
    expect(reads.filter((read) => !read.endsWith(", 1)"))).toEqual([]);
  });
});
