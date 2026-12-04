// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SelectionBar, type SelectionBarProps } from "./SelectionBar";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.replaceChildren();
});

function props(overrides: Partial<SelectionBarProps> = {}): SelectionBarProps {
  return {
    selectedNodeCount: 2,
    authoringEnabled: true,
    collectionMode: true,
    collectionSourceCount: 0,
    collectionDisabledReason: null,
    collectsIntoSequence: false,
    sequenceValuesKnown: false,
    sequenceArtifactCount: 0,
    groupingDisabledReason: null,
    onCollect: vi.fn(),
    connectCardId: null,
    onConnect: vi.fn(),
    selectedForegroundCount: 0,
    canTidySelection: false,
    onTidySelection: vi.fn(),
    ...overrides,
  };
}

async function render(barProps: SelectionBarProps) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<SelectionBar {...barProps} />));
  const button = (text: string) =>
    [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === text,
    ) as HTMLButtonElement | undefined;
  return { container, button };
}

describe("SelectionBar", () => {
  it("draws nothing when no selection action applies", async () => {
    const { container } = await render(props());
    expect(container.innerHTML).toBe("");
  });

  it("is canvas chrome that keeps its pointer from the canvas", async () => {
    const { container } = await render(
      props({ selectedForegroundCount: 2, canTidySelection: true }),
    );
    const bar = container.firstElementChild as HTMLElement;
    expect(bar.getAttribute("data-cell-canvas-chrome")).toBe("true");
    expect(bar.getAttribute("data-canvas-fit-clearance")).toBe("true");
    expect(bar.textContent).toContain("2 selected");
    const outer = vi.fn();
    document.body.addEventListener("pointerdown", outer);
    bar.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(outer).not.toHaveBeenCalled();
  });

  it("collects two or more sources into a collection", async () => {
    const barProps = props({ collectionSourceCount: 3 });
    const { button } = await render(barProps);
    const collect = button("Collect")!;
    expect(collect.title).toBe(
      "Collect 3 selected artifacts into one collection",
    );
    await act(async () => collect.click());
    expect(barProps.onCollect).toHaveBeenCalledTimes(1);
  });

  it("explains why a collection cannot be made", async () => {
    const { button } = await render(
      props({
        collectionSourceCount: 2,
        collectionDisabledReason: "Select only artifacts to collect.",
      }),
    );
    expect(button("Collect")!.disabled).toBe(true);
    expect(button("Collect")!.title).toBe("Select only artifacts to collect.");
  });

  it("collects into a sequence without the collection operator", async () => {
    const one = await render(
      props({
        collectionMode: false,
        collectsIntoSequence: true,
        sequenceValuesKnown: true,
        sequenceArtifactCount: 1,
      }),
    );
    expect(one.button("Collect")!.title).toBe(
      "Put this artifact in a sequence",
    );
    const unknown = await render(
      props({ collectionMode: false, collectsIntoSequence: true }),
    );
    expect(unknown.button("Collect")!.disabled).toBe(true);
    expect(unknown.button("Collect")!.title).toBe(
      "Select artifacts of the same type to collect",
    );
  });

  it("offers Connect for the one card a phone selected", async () => {
    const barProps = props({ connectCardId: "card-1" });
    const { button } = await render(barProps);
    await act(async () => button("Connect")!.click());
    expect(barProps.onConnect).toHaveBeenCalledWith("card-1");
    expect(button("Tidy up")).toBeUndefined();
  });

  it("tidies two or more selected cards", async () => {
    const barProps = props({ selectedForegroundCount: 2 });
    const { button } = await render(barProps);
    expect(button("Tidy up")!.disabled).toBe(true);
    const ready = props({ selectedForegroundCount: 2, canTidySelection: true });
    const enabled = await render(ready);
    await act(async () => enabled.button("Tidy up")!.click());
    expect(ready.onTidySelection).toHaveBeenCalledTimes(1);
  });
});
