import { describe, expect, it } from "vitest";

import { placeSharedInputs } from "./input-roles";
import {
  DEFAULT_LAYOUT_PARAMS,
  layoutEdge,
  layoutItem,
  type LayoutEdge,
  type LayoutItem,
} from "./model";

function place(items: LayoutItem[], edges: LayoutEdge[], tuckProviders = true) {
  const points = new Map(
    items.map((item) => [item.id, { col: item.origCol, row: item.origRow }]),
  );
  placeSharedInputs(points, items, edges, {
    ...DEFAULT_LAYOUT_PARAMS,
    tuckProviders,
  });
  return points;
}

const reference = layoutItem({
  id: "reference",
  kind: "card",
  widthCells: 8,
  heightCells: 6,
});
const provider = layoutItem({
  ...reference,
  id: "provider",
  kind: "node",
  serviceProvider: true,
});
const step = layoutItem({
  id: "step",
  kind: "node",
  widthCells: 8,
  heightCells: 6,
  origCol: 12,
  origRow: 30,
});
const readers = [20, 40].map((origRow) =>
  layoutItem({ ...step, id: "reader-" + origRow, origCol: 24, origRow }),
);
const data = readers.map(({ id }) =>
  layoutEdge({ sourceId: step.id, targetId: id }),
);
const references = readers.map(({ id }) =>
  layoutEdge({ sourceId: reference.id, targetId: id, kind: "origin" }),
);
const services = readers.map(({ id }) =>
  layoutEdge({ sourceId: provider.id, targetId: id }),
);

describe("shared inputs within one flow", () => {
  it("leaves a shared reference at the step it also supplies as a primary input", () => {
    const source = layoutEdge({
      sourceId: reference.id,
      targetId: step.id,
      kind: "origin",
    });
    const items = [reference, step, ...readers];

    const points = place(items, [...data, ...references, source]);

    expect(points.get(reference.id)).toEqual({ col: 0, row: 0 });
  });

  it("puts a reference used only for comparison between its readers", () => {
    const items = [reference, step, ...readers];

    const points = place(items, [...data, ...references]);

    expect(points.get(reference.id)).toEqual({ col: 0, row: 30 });
  });

  it("preserves the position of a provider with its own upstream dependency", () => {
    const config = layoutItem({ ...step, id: "config", origCol: -12 });
    const configInput = layoutEdge({
      sourceId: config.id,
      targetId: provider.id,
    });

    const points = place(
      [config, provider, step, ...readers],
      [configInput, ...data, ...services],
    );

    expect(points.get(provider.id)).toEqual({ col: 0, row: 0 });
  });

  it("keeps the existing gap when a step occupies the preferred row", () => {
    const obstacle = layoutItem({ ...step, id: "obstacle", origCol: 0 });

    const points = place(
      [provider, obstacle, step, ...readers],
      [...data, ...services],
    );

    expect(points.get(provider.id)).toEqual({ col: 0, row: 38 });
  });

  it("respects the provider preference even for shared services", () => {
    const items = [provider, step, ...readers];

    const points = place(items, [...data, ...services], false);

    expect(points.get(provider.id)).toEqual({ col: 0, row: 0 });
  });
});
