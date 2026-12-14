import { expect, it } from "vitest";
import { lookupMapOptions } from "./lookup-map-options";
import type { SplitNode } from "./stage-types";

it("distinguishes copies by their position, even when opened in reverse order", () => {
  const leaf = (paneId: string): SplitNode => ({ kind: "leaf", paneId });
  const root: SplitNode = {
    kind: "split",
    id: "a",
    axis: "row",
    ratio: 0.5,
    first: leaf("review"),
    second: {
      kind: "split",
      id: "b",
      axis: "col",
      ratio: 0.5,
      first: leaf("top"),
      second: leaf("bottom"),
    },
  };
  const maps = [
    { id: "bottom", title: "Compose map" },
    { id: "top", title: "Compose map" },
  ];
  expect(lookupMapOptions(root, maps)).toEqual([
    { id: "bottom", title: "Bottom · Compose map" },
    { id: "top", title: "Top · Compose map" },
  ]);
  expect(lookupMapOptions(root, maps.slice(1))).toEqual(maps.slice(1));
});
