// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CellInstancePlugGroup } from "../cell-contracts";
import type { CellCardModel } from "../cell-model";
import { CellOperatorCard } from "./CellOperatorCard";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const card: CellCardModel = {
  id: "map",
  kind: "operator",
  title: "Compose map",
  subtitle: "gis.map.compose",
  col: 0,
  row: 0,
  widthCells: 12,
  heightCells: 8,
  ports: [],
};
const group: CellInstancePlugGroup = {
  portName: "layers",
  title: "Layers",
  artifactTypeId: "geo.layer",
  shape: "one",
  startRowOffset: 2,
  canAdd: true,
  plugs: ["base", "roads", "labels"].map((plugId, index) => ({
    plugId,
    label: `Layers #${index + 1}`,
    connected: true,
    connectionMeta: plugId,
    connectionMetaTitle: `${plugId} · Vector map layer → Layer`,
  })),
};

let root: ReturnType<typeof createRoot>;

afterEach(() => {
  React.act(() => root.unmount());
  document.body.replaceChildren();
});

function mount() {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  const onReorderPlug = vi.fn();
  const onKeyDown = vi.fn();
  const onPointerDown = vi.fn();
  const render = (plugs: CellInstancePlugGroup["plugs"]) => {
    React.act(() => {
      root.render(
        <div onKeyDown={onKeyDown} onPointerDown={onPointerDown}>
          <CellOperatorCard
            card={card}
            surface={{
              kind: "operator",
              instancePlugGroups: [
                {
                  ...group,
                  plugs: plugs.map((plug, index) => ({
                    ...plug,
                    label: `Layers #${index + 1}`,
                  })),
                },
              ],
            }}
            onReorderPlug={onReorderPlug}
            onRemovePlug={vi.fn()}
            onAddPlug={vi.fn()}
          />
        </div>,
      );
    });
  };
  render(group.plugs);
  return { render, onReorderPlug, onKeyDown, onPointerDown };
}

function button(label: string) {
  const control = document.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
  if (!control) throw new Error(`Missing button ${label}`);
  return control;
}

describe("Operator plug controls", () => {
  it("disables only moves past the first or last plug", () => {
    mount();

    expect(button("Move Layers #1 up").disabled).toBe(true);
    expect(button("Move Layers #1 down").disabled).toBe(false);
    expect(button("Move Layers #2 up").disabled).toBe(false);
    expect(button("Move Layers #2 down").disabled).toBe(false);
    expect(button("Move Layers #3 up").disabled).toBe(false);
    expect(button("Move Layers #3 down").disabled).toBe(true);
  });

  it("keeps the same direction focused mid-list and announces the committed position", () => {
    const { render, onReorderPlug } = mount();
    const down = button("Move Layers #1 down");
    const [base, roads, labels] = group.plugs;
    const status = document.querySelector('[aria-live="polite"]');

    React.act(() => down.click());

    expect(onReorderPlug).toHaveBeenCalledWith("map", "layers", "base", 1);
    expect(status?.textContent).toBe("");

    render([roads!, base!, labels!]);

    expect(document.activeElement).toBe(down);
    expect(down.getAttribute("aria-label")).toBe("Move Layers #2 down");
    expect(status?.textContent).toBe("Moved Layers #1 to position 2 of 3");
    expect(
      down
        .closest("[data-instance-plug-row]")
        ?.getAttribute("data-instance-plug-row"),
    ).toBe("base");
  });

  it.each([
    { key: "ArrowUp", to: 0, opposite: "down" },
    { key: "ArrowDown", to: 2, opposite: "up" },
  ])(
    "moves with Alt+$key and focuses the enabled direction at the boundary",
    ({ key, to, opposite }) => {
      const { render, onReorderPlug, onKeyDown } = mount();
      const remove = button("Remove Layers #2");
      const event = new KeyboardEvent("keydown", {
        key,
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      const moved = [...group.plugs];
      moved.splice(to, 0, ...moved.splice(1, 1));
      remove.focus();

      React.act(() => {
        remove.dispatchEvent(event);
      });

      expect(event.defaultPrevented).toBe(true);
      expect(onKeyDown).not.toHaveBeenCalled();
      expect(onReorderPlug).toHaveBeenCalledWith("map", "layers", "roads", to);

      render(moved);

      expect(document.activeElement).toBe(
        button(`Move Layers #${to + 1} ${opposite}`),
      );
      expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe(
        `Moved Layers #2 to position ${to + 1} of 3`,
      );
    },
  );

  it("keeps canvas shortcuts, composing keys and out-of-range moves on the controls", () => {
    const { onReorderPlug, onKeyDown } = mount();
    const down = button("Move Layers #1 down");

    for (const init of [
      { key: "Delete" },
      { key: "f" },
      { key: "ArrowDown", altKey: true, isComposing: true },
      { key: "ArrowUp", altKey: true },
    ]) {
      down.dispatchEvent(
        new KeyboardEvent("keydown", { ...init, bubbles: true }),
      );
    }

    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onReorderPlug).not.toHaveBeenCalled();
  });

  it("keeps pointer presses on the button and leaves the row background open", () => {
    const { onPointerDown } = mount();
    const down = button("Move Layers #1 down");
    const row = down.closest("[data-instance-plug-row]")!;

    down.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));

    expect(onPointerDown).not.toHaveBeenCalled();

    row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));

    expect(onPointerDown).toHaveBeenCalledTimes(1);
  });

  it("shows a compact source name with the full output in its tooltip", () => {
    mount();

    const source = document.querySelector(
      '[title="base · Vector map layer → Layer"]',
    );

    expect(source?.textContent).toBe("base");
  });

  it("clears pending focus and announcement when a reorder is declined", () => {
    const { render, onReorderPlug } = mount();
    const down = button("Move Layers #1 down");
    const other = button("Remove Layers #3");
    const [base, roads, labels] = group.plugs;
    const status = document.querySelector('[aria-live="polite"]');
    onReorderPlug.mockReturnValue(false);

    React.act(() => down.click());
    other.focus();
    render([roads!, base!, labels!]);

    expect(onReorderPlug).toHaveBeenCalledWith("map", "layers", "base", 1);
    expect(document.activeElement).toBe(other);
    expect(status?.textContent).toBe("");
  });
});
