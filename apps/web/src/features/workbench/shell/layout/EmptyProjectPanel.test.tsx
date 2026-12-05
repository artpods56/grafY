// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EmptyProjectPanel } from "./EmptyProjectPanel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.replaceChildren();
});

async function render(canAdd: boolean) {
  const onAddGraph = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(<EmptyProjectPanel canAdd={canAdd} onAddGraph={onAddGraph} />);
  });
  const button = container.querySelector("button")!;
  return { container, button, onAddGraph };
}

describe("EmptyProjectPanel", () => {
  it("says the Project holds no Graphs and offers to add one", async () => {
    const { container, button, onAddGraph } = await render(true);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "This Project holds no Graphs.",
    );
    expect(button.textContent).toBe("Add a Graph");
    expect(button.title).toBe("Add a Graph to this Project");
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(onAddGraph).toHaveBeenCalledTimes(1);
  });

  it("explains the wait while the room is not ready", async () => {
    const { button } = await render(false);
    expect(button.disabled).toBe(true);
    expect(button.title).toBe(
      "Editing is paused until the Project room is ready.",
    );
  });
});
