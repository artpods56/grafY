// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EmptyCanvasStarter } from "./EmptyCanvasStarter";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.replaceChildren();
});

async function renderStarter(
  props: Partial<React.ComponentProps<typeof EmptyCanvasStarter>> = {},
) {
  const onFiles = vi.fn();
  const onChooseFromLibrary = vi.fn();
  const onAddStep = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(
      <EmptyCanvasStarter
        status={null}
        onFiles={onFiles}
        onChooseFromLibrary={onChooseFromLibrary}
        onAddStep={onAddStep}
        {...props}
      />,
    );
  });
  return { container, onFiles, onChooseFromLibrary, onAddStep };
}

function buttonNamed(container: ParentNode, name: string): HTMLButtonElement {
  const match = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === name,
  );
  if (!(match instanceof HTMLButtonElement)) {
    throw new Error(`Button not found: ${name}`);
  }
  return match;
}

describe("EmptyCanvasStarter", () => {
  it("starts with the sources: Add files, Choose from Library, Add a step", async () => {
    const { container } = await renderStarter();
    expect(container.textContent).toContain("Start with your sources");
    expect(container.textContent).toContain(
      "You can also drop files anywhere on the canvas.",
    );
    expect(
      [...container.querySelectorAll("button")].map((button) =>
        button.textContent?.trim(),
      ),
    ).toEqual(["Add files", "Choose from Library", "Add a step"]);
  });

  it("carries the canvas-chrome mark and stops a press from reaching the canvas", async () => {
    const seen = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        // The canvas root's own React pointer handler, as in CellCanvas.
        <div onPointerDown={seen}>
          <EmptyCanvasStarter
            status={null}
            onFiles={vi.fn()}
            onChooseFromLibrary={vi.fn()}
            onAddStep={vi.fn()}
          />
        </div>,
      );
    });
    const card = container.querySelector('[data-cell-canvas-chrome="true"]');
    expect(card).not.toBeNull();
    card!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(seen).not.toHaveBeenCalled();
  });

  it("sends a chosen file, opens the Library and the step picker", async () => {
    const { container, onFiles, onChooseFromLibrary, onAddStep } =
      await renderStarter();
    const file = new File(["scan"], "page.png", { type: "image/png" });
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("File input not found");
    Object.defineProperty(input, "files", {
      configurable: true,
      value: {
        0: file,
        length: 1,
        item: (index: number) => (index === 0 ? file : null),
      },
    });

    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onFiles).toHaveBeenCalledWith([file]);

    await act(async () =>
      buttonNamed(container, "Choose from Library").click(),
    );
    expect(onChooseFromLibrary).toHaveBeenCalledOnce();
    await act(async () => buttonNamed(container, "Add a step").click());
    expect(onAddStep).toHaveBeenCalledOnce();
  });

  it("keeps Add a step available while an upload is in progress", async () => {
    const { container, onFiles } = await renderStarter({
      status: "Uploading page.png",
    });

    expect(buttonNamed(container, "Add files").disabled).toBe(true);
    expect(buttonNamed(container, "Add a step").disabled).toBe(false);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Uploading page.png",
    );
    expect(onFiles).not.toHaveBeenCalled();
  });
});
