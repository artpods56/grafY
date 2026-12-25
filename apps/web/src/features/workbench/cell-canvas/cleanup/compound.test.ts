import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { arrangeCompoundCanvas } from "./compound";
import { placeInFreeSpace } from "./free-space";
import {
  layoutEdge,
  layoutGroup,
  layoutItem,
  type LayoutEdge,
  type LayoutEdgeKind,
  type LayoutGroup,
  type LayoutItem,
  type LayoutItemKind,
  type LayoutResult,
} from "./model";

/** Core runs the same file: `libs/core/tests/unit/layout/test_compound_layout.py`. */
const FIXTURE = path.resolve(
  import.meta.dirname,
  "../../../../../../../libs/core/tests/unit/fixtures/compound_layout.json",
);

interface FixtureItem {
  readonly id: string;
  readonly kind: LayoutItemKind;
  readonly width_cells: number;
  readonly height_cells: number;
  readonly group_id?: string;
  readonly service_provider?: boolean;
  readonly orig_col?: number;
  readonly orig_row?: number;
  readonly pinned?: boolean;
}

interface FixtureEdge {
  readonly source_id: string;
  readonly target_id: string;
  readonly source_port_row?: number;
  readonly target_port_row?: number;
  readonly kind?: LayoutEdgeKind;
}

interface FixtureGroup {
  readonly id: string;
  readonly empty_col?: number;
  readonly empty_row?: number;
  readonly min_width_cells?: number;
  readonly min_height_cells?: number;
}

interface Expected {
  readonly positions: Readonly<Record<string, readonly number[]>>;
  readonly frames: Readonly<Record<string, readonly number[]>>;
}

interface FixtureCase {
  readonly name: string;
  readonly edges: readonly FixtureEdge[];
  readonly groups: readonly FixtureGroup[];
  readonly expected: Expected;
}

interface ArrangeCase extends FixtureCase {
  readonly items: readonly FixtureItem[];
  readonly scope_group_ids?: readonly string[];
}

interface PlaceCase extends FixtureCase {
  readonly existing: readonly FixtureItem[];
  readonly new_items: readonly FixtureItem[];
}

const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
  readonly arrange: readonly ArrangeCase[];
  readonly place: readonly PlaceCase[];
};

/** Leaves an omitted field out, so that the default is the one under test. */
function given<Value extends object>(value: Value): Value {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined),
  ) as Value;
}

function itemOf(item: FixtureItem): LayoutItem {
  return layoutItem(
    given({
      id: item.id,
      kind: item.kind,
      widthCells: item.width_cells,
      heightCells: item.height_cells,
      groupId: item.group_id,
      serviceProvider: item.service_provider,
      origCol: item.orig_col,
      origRow: item.orig_row,
      pinned: item.pinned,
    }),
  );
}

function edgeOf(edge: FixtureEdge): LayoutEdge {
  return layoutEdge(
    given({
      sourceId: edge.source_id,
      targetId: edge.target_id,
      sourcePortRow: edge.source_port_row,
      targetPortRow: edge.target_port_row,
      kind: edge.kind,
    }),
  );
}

function groupOf(group: FixtureGroup): LayoutGroup {
  return layoutGroup(
    given({
      id: group.id,
      emptyCol: group.empty_col,
      emptyRow: group.empty_row,
      minWidthCells: group.min_width_cells,
      minHeightCells: group.min_height_cells,
    }),
  );
}

function asExpected({ positions, frames }: LayoutResult): Expected {
  return {
    positions: Object.fromEntries(
      [...positions].map(([id, { col, row }]) => [id, [col, row]]),
    ),
    frames: Object.fromEntries(
      [...frames].map(([id, { col, row, width, height }]) => [
        id,
        [col, row, width, height],
      ]),
    ),
  };
}

describe("the layout fixture Core and the Web share", () => {
  it("has cases for both entry points", () => {
    expect(fixture.arrange.length).toBeGreaterThan(0);
    expect(fixture.place.length).toBeGreaterThan(0);
  });

  it.each(fixture.arrange)("arranges: $name", (entry) => {
    const result = arrangeCompoundCanvas(
      entry.items.map(itemOf),
      entry.edges.map(edgeOf),
      entry.groups.map(groupOf),
      undefined,
      entry.scope_group_ids
        ? { scopeGroupIds: new Set(entry.scope_group_ids) }
        : {},
    );

    expect(asExpected(result)).toStrictEqual(entry.expected);
  });

  it.each(fixture.place)("places: $name", (entry) => {
    const result = placeInFreeSpace(
      entry.existing.map(itemOf),
      entry.groups.map(groupOf),
      entry.new_items.map(itemOf),
      entry.edges.map(edgeOf),
    );

    expect(asExpected(result)).toStrictEqual(entry.expected);
  });

  it.each(fixture.arrange)(
    "arranges twice without a change: $name",
    (entry) => {
      const items = entry.items.map(itemOf);
      const edges = entry.edges.map(edgeOf);
      const groups = entry.groups.map(groupOf);
      const first = arrangeCompoundCanvas(items, edges, groups);

      const second = arrangeCompoundCanvas(
        items.map((item) => {
          const { col, row } = first.positions.get(item.id)!;
          return { ...item, origCol: col, origRow: row };
        }),
        edges,
        groups.map((group) => {
          const { col, row } = first.frames.get(group.id)!;
          return { ...group, emptyCol: col, emptyRow: row };
        }),
      );

      expect(asExpected(second)).toStrictEqual(asExpected(first));
    },
  );
});
