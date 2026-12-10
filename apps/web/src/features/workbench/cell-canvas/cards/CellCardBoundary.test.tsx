// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reportClientError } from "@/lib/report-client-error";

vi.mock("@/lib/report-client-error", () => ({ reportClientError: vi.fn() }));

import { CellCanvasProvider } from "../CellCanvasContext";
import { createCellInteractionStore } from "../cell-store";
import type { CellCardModel } from "../cell-model";
import { CellCardBoundary } from "./CellCardBoundary";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.mocked(reportClientError).mockClear();
});

function card(id: string, col: number): CellCardModel {
  return {
    id,
    title: `Card ${id}`,
    subtitle: "",
    kind: "artifact",
    col,
    row: 0,
    widthCells: 6,
    heightCells: 4,
    ports: [],
  };
}

function Preview({ explode }: { explode: boolean }) {
  if (explode) throw new Error("preview exploded");
  return <div data-card-content="" />;
}

function Card({
  id,
  col,
  explode,
  artifactId,
  onRemove,
}: {
  id: string;
  col: number;
  explode: boolean;
  artifactId?: string;
  onRemove?: (cardId: string) => void;
}) {
  return (
    <CellCardBoundary
      base={{ card: card(id, col), onRemove }}
      kind="artifact"
      resetKeys={[artifactId]}
    >
      <Preview explode={explode} />
    </CellCardBoundary>
  );
}

function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const store = createCellInteractionStore();
  const wrap = (child: React.ReactElement) => (
    <CellCanvasProvider store={store}>{child}</CellCanvasProvider>
  );
  act(() => root.render(wrap(element)));
  return {
    container,
    rerender: (next: React.ReactElement) => act(() => root.render(wrap(next))),
  };
}

describe("CellCardBoundary", () => {
  it("draws a fallback card for the card that throws and keeps the others", () => {
    const { container } = mount(
      <div>
        <Card id="a" col={0} explode={false} />
        <Card id="b" col={8} explode />
        <Card id="c" col={16} explode={false} />
      </div>,
    );

    expect(container.querySelectorAll("[data-card-content]")).toHaveLength(2);
    const fallback = container.querySelectorAll("[data-card-error]");
    expect(fallback).toHaveLength(1);
    expect(fallback[0]?.textContent).toContain("This card could not be shown.");
    expect(reportClientError).toHaveBeenCalledTimes(1);
    expect(reportClientError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "preview exploded" }),
      expect.objectContaining({ boundary: "canvas artifact card" }),
    );
  });

  it("keeps the fallback card in the failed card's place", () => {
    const { container } = mount(<Card id="b" col={8} explode />);
    const root = container.querySelector<HTMLElement>("[data-card-error]");
    expect(root).not.toBeNull();
    // The shell places a card by its grid cell, so the fallback shares it.
    expect(root?.getAttribute("data-card-id")).toBe("b");
  });

  it("tries the card again from its Try again button", () => {
    let explode = true;
    function Flaky() {
      return <Preview explode={explode} />;
    }
    const { container } = mount(
      <CellCardBoundary
        base={{ card: card("b", 0) }}
        kind="artifact"
        resetKeys={[]}
      >
        <Flaky />
      </CellCardBoundary>,
    );
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    );
    expect(retry).toBeDefined();

    explode = false;
    act(() => retry?.click());

    expect(container.querySelector("[data-card-error]")).toBeNull();
    expect(container.querySelector("[data-card-content]")).not.toBeNull();
  });

  it("retries on its own when the card shows another artifact", () => {
    const { container, rerender } = mount(
      <Card id="b" col={0} explode artifactId="artifact-1" />,
    );
    expect(container.querySelector("[data-card-error]")).not.toBeNull();

    rerender(<Card id="b" col={0} explode={false} artifactId="artifact-2" />);

    expect(container.querySelector("[data-card-error]")).toBeNull();
    expect(container.querySelector("[data-card-content]")).not.toBeNull();
  });
});
