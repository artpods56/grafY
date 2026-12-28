// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, assert, expect, it, vi } from "vitest";

import {
  applyGraphCommandNormalized,
  type AuthoredGraphDocument,
} from "../../authoring/graph-document";
import { nodeSpecFixture } from "../../test-fixtures";
import {
  bindableRegistry,
  configEdge,
  configOrigin,
  fixtureDocument,
  fixtureNode,
  fixturePort,
  textSourceSpec,
} from "../cell-config-fixtures.test-support";
import { buildOperatorCardsAndSurfaces } from "../cell-operator-adapter";
import {
  CellCollectionCard,
  type CellCollectionCardProps,
} from "./CellArtifactCard";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const collect = nodeSpecFixture({
  operator_id: "sequence.collect",
  inputs: [fixturePort("items", { instance_plugs: true, variadic: true })],
});
const registry = { ...bindableRegistry, nodes: [collect, textSourceSpec] };
let root: ReturnType<typeof createRoot>;

afterEach(() => {
  React.act(() => root.unmount());
  document.body.replaceChildren();
});

function mount(
  ids: readonly string[],
  mode: "editable" | "passive" | "read-only" = "editable",
) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  const onKeyDown = vi.fn();
  const onPointerDown = vi.fn();
  const onRemoveMember = vi.fn();
  const onReorderPlug =
    vi.fn<NonNullable<CellCollectionCardProps["onReorderPlug"]>>();
  const collection = {
    ...fixtureNode("list", collect),
    input_plugs: ids.map((id) => ({ id, port: "items" })),
  };
  const graph: AuthoredGraphDocument = {
    ...fixtureDocument(
      [collection, fixtureNode("notes", textSourceSpec)],
      ids.includes("b")
        ? [{ ...configEdge("list", "items"), to_port: "items", to_plug: "b" }]
        : [],
    ),
    origins: ids
      .filter((id) => id === "a" || id === "c")
      .map((id) => ({
        ...configOrigin("list", id),
        to_port: "items",
        to_plug: id,
      })),
  };

  function render(next: AuthoredGraphDocument) {
    const { cards, surfaces } = buildOperatorCardsAndSurfaces(next, registry);
    const surface = surfaces.get("list");
    assert(surface?.kind === "collection");
    React.act(() => {
      root.render(
        <div onKeyDown={onKeyDown} onPointerDown={onPointerDown}>
          <CellCollectionCard
            card={cards[0]!}
            surface={surface}
            passive={mode === "passive"}
            onReorderPlug={mode === "read-only" ? undefined : onReorderPlug}
            onRemoveMember={mode === "read-only" ? undefined : onRemoveMember}
          />
        </div>,
      );
    });
  }
  render(graph);
  return {
    graph,
    render,
    onReorderPlug,
    onKeyDown,
    onPointerDown,
    onRemoveMember,
  };
}

function button(id: string, action: "up" | "down" | "Remove") {
  const selector =
    action === "Remove"
      ? '[aria-label^="Remove "]'
      : `[aria-label$=" ${action}"]`;
  const control = document.querySelector<HTMLButtonElement>(
    `[data-collection-member="${id}"] button${selector}`,
  );
  assert(control);
  return control;
}

it("moves a member to the middle, retaining focus and announcing only the committed row", () => {
  const { graph, render, onReorderPlug } = mount(["a", "b", "c", "spare"]);
  const down = button("a", "down");
  const status = document.querySelector('[aria-live="polite"]');

  React.act(() => down.click());

  expect(onReorderPlug).toHaveBeenCalledWith("list", "items", "a", 1);
  expect(status?.textContent).toBe("");

  const [node_id, port, plug_id, to_index] = onReorderPlug.mock.calls[0]!;
  const next = applyGraphCommandNormalized(graph, {
    kind: "reorder_input_plug",
    node_id,
    port,
    plug_id,
    to_index,
  });
  render(next);

  expect(document.activeElement).toBe(down);
  expect(status?.textContent).toMatch(/#1 to position 2 of 3$/);
  expect(button("b", "up").disabled).toBe(true);
  expect(button("c", "down").disabled).toBe(true);
  expect(down.disabled).toBe(false);
  expect(
    document.querySelector("[data-collection-spare-plug] button"),
  ).toBeNull();
  expect(next.nodes[0]?.input_plugs.map((plug) => plug.id)).toEqual([
    "b",
    "a",
    "c",
    "spare",
  ]);
});

it.each([
  {
    key: "ArrowUp",
    target: 1,
    expected: ["first", "b", "a", "gap", "gap2", "gap3", "c", "tail"],
    row: 1,
    focus: "down",
  },
  {
    key: "ArrowDown",
    target: 6,
    expected: ["first", "a", "gap", "gap2", "gap3", "c", "b", "tail"],
    row: 3,
    focus: "up",
  },
] as const)(
  "moves across empty plugs with Alt+$key and focuses the enabled direction",
  ({ key, target, expected, row, focus }) => {
    const { graph, render, onReorderPlug, onKeyDown } = mount([
      "first",
      "a",
      "gap",
      "gap2",
      "b",
      "gap3",
      "c",
      "tail",
    ]);
    const remove = button("b", "Remove");
    const event = new KeyboardEvent("keydown", {
      key,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    remove.focus();

    React.act(() => {
      remove.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onReorderPlug).toHaveBeenCalledWith("list", "items", "b", target);

    const [node_id, port, plug_id, to_index] = onReorderPlug.mock.calls[0]!;
    const next = applyGraphCommandNormalized(graph, {
      kind: "reorder_input_plug",
      node_id,
      port,
      plug_id,
      to_index,
    });
    render(next);

    expect(next.nodes[0]?.input_plugs.map((plug) => plug.id)).toEqual(expected);
    expect(document.activeElement).toBe(button("b", focus));
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe(
      `Moved Notes → Text #2 to position ${row} of 3`,
    );
    const spare = document.querySelector<HTMLElement>(
      "[data-collection-spare-plug]",
    );
    expect(spare?.dataset.inputPlugId).toBe("first");
    expect(spare?.style.top).toBe("104px");
    expect(spare?.style.height).toBe("25px");
  },
);

it("does not claim a later remote move after a declined move", () => {
  const { graph, render, onReorderPlug } = mount([
    "a",
    "gap",
    "b",
    "c",
    "tail",
  ]);
  const other = button("c", "Remove");
  onReorderPlug.mockReturnValue(false);

  React.act(() => button("a", "down").click());
  other.focus();
  render(
    applyGraphCommandNormalized(graph, {
      kind: "reorder_input_plug",
      node_id: "list",
      port: "items",
      plug_id: "a",
      to_index: 2,
    }),
  );

  expect(onReorderPlug).toHaveBeenCalledWith("list", "items", "a", 2);
  expect(document.activeElement).toBe(other);
  expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe("");
});

it("keeps pointer presses, canvas keys and out-of-range moves on the buttons", () => {
  const { onPointerDown, onKeyDown, onReorderPlug, onRemoveMember } = mount([
    "a",
    "b",
    "tail",
  ]);
  const down = button("a", "down");

  down.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  for (const key of ["Delete", "f", "ArrowUp"]) {
    down.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        altKey: key === "ArrowUp",
      }),
    );
  }
  React.act(() => button("b", "Remove").click());

  expect(onPointerDown).not.toHaveBeenCalled();
  expect(onKeyDown).not.toHaveBeenCalled();
  expect(onReorderPlug).not.toHaveBeenCalled();
  expect(onRemoveMember).toHaveBeenCalledWith("list", "b");
});

it.each([
  { mode: "read-only", ids: ["a", "b", "tail"] },
  { mode: "passive", ids: ["a", "b", "tail"] },
  { mode: "editable", ids: ["gap", "a", "tail"] },
  { mode: "editable", ids: ["tail"] },
] as const)("hides movement controls for $mode with $ids", ({ mode, ids }) => {
  mount(ids, mode);

  expect(
    document.querySelector(
      '[data-collection-member] button[aria-label^="Move "]',
    ),
  ).toBeNull();
  expect(
    document.querySelector('[data-collection-member] [draggable="true"]'),
  ).toBeNull();
  expect(document.querySelector('[aria-live="polite"]')).toBeNull();
  expect(document.querySelector("[data-collection-spare-plug]")).not.toBeNull();
});

function row(id: string) {
  const element = document.querySelector<HTMLElement>(
    `[data-collection-member="${id}"]`,
  );
  assert(element);
  return element;
}

function handle(id: string) {
  const element = row(id).querySelector<HTMLElement>('[draggable="true"]');
  assert(element);
  return element;
}

// jsdom has no DragEvent. Supply the native transfer fields the card uses.
function dragEvent(type: string, clientY = 0) {
  return Object.assign(
    new MouseEvent(type, { bubbles: true, cancelable: true, clientY }),
    { dataTransfer: { setData: vi.fn() } },
  );
}

it.each([
  {
    from: "a",
    target: "c",
    side: "below",
    y: 120,
    to: 5,
    expected: ["first", "gap", "b", "gap2", "c", "a", "tail"],
    position: 3,
    focus: "up",
  },
  {
    from: "c",
    target: "a",
    side: "above",
    y: 105,
    to: 1,
    expected: ["first", "c", "a", "gap", "b", "gap2", "tail"],
    position: 1,
    focus: "down",
  },
] as const)(
  "drags $from $side $target across multiple gaps",
  ({ from, target, side, y, to, expected, position, focus }) => {
    const { graph, render, onReorderPlug } = mount([
      "first",
      "a",
      "gap",
      "b",
      "gap2",
      "c",
      "tail",
    ]);
    const source = handle(from);
    const destination = row(target);
    vi.spyOn(destination, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 100, 250, 25),
    );
    const over = dragEvent("dragover", y);

    React.act(() => {
      source.dispatchEvent(dragEvent("dragstart"));
    });
    React.act(() => {
      destination.dispatchEvent(over);
    });

    expect(over.defaultPrevented).toBe(true);
    expect(destination.dataset.collectionInsert).toBe(side);
    expect(onReorderPlug).not.toHaveBeenCalled();

    React.act(() => {
      destination.dispatchEvent(dragEvent("drop", y));
    });
    React.act(() => {
      source.dispatchEvent(dragEvent("dragend"));
    });

    expect(destination.dataset.collectionInsert).toBeUndefined();
    expect(onReorderPlug.mock.calls).toEqual([["list", "items", from, to]]);
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe(
      "",
    );

    const [node_id, port, plug_id, to_index] = onReorderPlug.mock.calls[0]!;
    const next = applyGraphCommandNormalized(graph, {
      kind: "reorder_input_plug",
      node_id,
      port,
      plug_id,
      to_index,
    });
    render(next);

    expect(next.nodes[0]?.input_plugs.map((plug) => plug.id)).toEqual(expected);
    expect(next.edges).toEqual(graph.edges);
    expect(next.origins).toEqual(graph.origins);
    expect(document.activeElement).toBe(button(from, focus));
    expect(
      document.querySelector('[aria-live="polite"]')?.textContent,
    ).toContain(`to position ${position} of 3`);
  },
);

it("clears insertion on leave and ignores drops on the spare or after cancellation", () => {
  const { onReorderPlug } = mount(["a", "gap", "b", "c", "tail"]);
  const source = handle("a");
  const destination = row("c");
  const spare = document.querySelector<HTMLElement>(
    "[data-collection-spare-plug]",
  )!;
  const overSpare = dragEvent("dragover");
  const externalDrop = dragEvent("drop");

  React.act(() => {
    source.dispatchEvent(dragEvent("dragstart"));
  });
  React.act(() => {
    destination.dispatchEvent(dragEvent("dragover"));
  });
  React.act(() => {
    destination.dispatchEvent(dragEvent("dragleave"));
  });
  React.act(() => {
    spare.dispatchEvent(overSpare);
    spare.dispatchEvent(dragEvent("drop"));
  });

  expect(destination.dataset.collectionInsert).toBeUndefined();
  expect(spare.querySelector('[draggable="true"]')).toBeNull();
  expect(overSpare.defaultPrevented).toBe(false);

  React.act(() => {
    destination.dispatchEvent(dragEvent("dragover"));
  });
  React.act(() => {
    source.dispatchEvent(dragEvent("dragend"));
  });
  React.act(() => {
    destination.dispatchEvent(externalDrop);
  });

  expect(destination.dataset.collectionInsert).toBeUndefined();
  expect(externalDrop.defaultPrevented).toBe(false);
  expect(onReorderPlug).not.toHaveBeenCalled();
});

it("reserves only primary mouse presses on the handle for reordering", () => {
  const { onPointerDown } = mount(["a", "b", "tail"]);
  const grip = handle("a");

  // The jsdom PointerEvent shim only reads MouseEvent fields.
  const mouse = Object.assign(
    new PointerEvent("pointerdown", { bubbles: true }),
    { pointerType: "mouse" },
  );
  const touch = Object.assign(
    new PointerEvent("pointerdown", { bubbles: true }),
    { pointerType: "touch" },
  );

  grip.dispatchEvent(mouse);

  expect(onPointerDown).not.toHaveBeenCalled();

  grip.dispatchEvent(touch);
  row("a").dispatchEvent(mouse);

  expect(onPointerDown).toHaveBeenCalledTimes(2);
});

it("cancels a drag if a remote edit replaces the source row", () => {
  const { graph, render, onReorderPlug } = mount([
    "a",
    "gap",
    "b",
    "c",
    "tail",
  ]);
  const source = handle("b");
  const destination = row("c");
  const drop = dragEvent("drop");

  React.act(() => {
    source.dispatchEvent(dragEvent("dragstart"));
  });
  React.act(() => {
    destination.dispatchEvent(dragEvent("dragover"));
  });

  expect(destination.dataset.collectionInsert).toBe("below");

  render({ ...graph, edges: [] });
  React.act(() => {
    destination.dispatchEvent(drop);
  });

  expect(destination.dataset.collectionInsert).toBeUndefined();
  expect(drop.defaultPrevented).toBe(false);
  expect(onReorderPlug).not.toHaveBeenCalled();
});
