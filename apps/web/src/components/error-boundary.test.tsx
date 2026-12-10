// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reportClientError } from "@/lib/report-client-error";

import { ErrorBoundary } from "./error-boundary";

vi.mock("@/lib/report-client-error", () => ({ reportClientError: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

beforeEach(() => {
  // React logs every caught render error; the report is asserted on instead.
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

function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(element));
  return {
    container,
    rerender: (next: React.ReactElement) => act(() => root.render(next)),
  };
}

function Bomb({ explode, label }: { explode: boolean; label?: string }) {
  if (explode) throw new Error("renderer exploded");
  return <p data-testid="bomb">{label ?? "fine"}</p>;
}

function tryAgain(container: HTMLElement): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === "Try again",
  );
  if (!button) throw new Error("no Try again button");
  return button;
}

describe("ErrorBoundary", () => {
  it("renders its children while nothing throws", () => {
    const { container } = mount(
      <ErrorBoundary boundary="artifact pane">
        <Bomb explode={false} />
      </ErrorBoundary>,
    );
    expect(container.querySelector("[data-testid=bomb]")?.textContent).toBe(
      "fine",
    );
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it("shows a fallback with the failure and reports it with its boundary name", () => {
    const { container } = mount(
      <ErrorBoundary boundary="artifact pane">
        <Bomb explode />
      </ErrorBoundary>,
    );
    expect(container.querySelector("[data-testid=bomb]")).toBeNull();
    expect(container.querySelector("[role=alert]")?.textContent).toContain(
      "The artifact pane could not be shown.",
    );
    expect(container.textContent).toContain("renderer exploded");
    expect(reportClientError).toHaveBeenCalledTimes(1);
    expect(reportClientError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "renderer exploded" }),
      expect.objectContaining({
        boundary: "artifact pane",
        componentStack: expect.stringContaining("Bomb"),
      }),
    );
  });

  it("renders a caller's fallback instead of the default notice", () => {
    const { container } = mount(
      <ErrorBoundary
        boundary="canvas card"
        fallback={({ error }) => (
          <div data-testid="card-fallback">{String(error)}</div>
        )}
      >
        <Bomb explode />
      </ErrorBoundary>,
    );
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(
      container.querySelector("[data-testid=card-fallback]")?.textContent,
    ).toContain("renderer exploded");
  });

  it("clears the error on Try again and draws the children when they recover", () => {
    let explode = true;
    function Flaky() {
      return <Bomb explode={explode} />;
    }
    const { container } = mount(
      <ErrorBoundary boundary="artifact pane">
        <Flaky />
      </ErrorBoundary>,
    );
    explode = false;
    act(() => tryAgain(container).click());
    expect(container.querySelector("[data-testid=bomb]")).not.toBeNull();
    expect(container.querySelector("[role=alert]")).toBeNull();
  });

  it("shows the fallback again, and reports again, when Try again still fails", () => {
    const { container } = mount(
      <ErrorBoundary boundary="artifact pane">
        <Bomb explode />
      </ErrorBoundary>,
    );
    act(() => tryAgain(container).click());
    expect(container.querySelector("[role=alert]")).not.toBeNull();
    expect(reportClientError).toHaveBeenCalledTimes(2);
  });

  it("clears the error when a reset key changes", () => {
    const { container, rerender } = mount(
      <ErrorBoundary boundary="artifact pane" resetKeys={["artifact-1"]}>
        <Bomb explode />
      </ErrorBoundary>,
    );
    expect(container.querySelector("[role=alert]")).not.toBeNull();
    rerender(
      <ErrorBoundary boundary="artifact pane" resetKeys={["artifact-2"]}>
        <Bomb explode={false} label="second artifact" />
      </ErrorBoundary>,
    );
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(container.querySelector("[data-testid=bomb]")?.textContent).toBe(
      "second artifact",
    );
  });

  it("keeps the fallback while the reset keys are unchanged", () => {
    const { container, rerender } = mount(
      <ErrorBoundary boundary="artifact pane" resetKeys={["artifact-1"]}>
        <Bomb explode />
      </ErrorBoundary>,
    );
    rerender(
      <ErrorBoundary boundary="artifact pane" resetKeys={["artifact-1"]}>
        <Bomb explode={false} />
      </ErrorBoundary>,
    );
    expect(container.querySelector("[role=alert]")).not.toBeNull();
    expect(reportClientError).toHaveBeenCalledTimes(1);
  });

  it("does not retry in the same update that caught the error", () => {
    const { container, rerender } = mount(
      <ErrorBoundary boundary="artifact pane" resetKeys={["artifact-1"]}>
        <Bomb explode={false} />
      </ErrorBoundary>,
    );
    rerender(
      <ErrorBoundary boundary="artifact pane" resetKeys={["artifact-2"]}>
        <Bomb explode />
      </ErrorBoundary>,
    );
    expect(container.querySelector("[role=alert]")).not.toBeNull();
    expect(reportClientError).toHaveBeenCalledTimes(1);
  });

  it("contains a broken sibling without touching the others", () => {
    const { container } = mount(
      <div>
        <ErrorBoundary boundary="first pane">
          <Bomb explode={false} label="first" />
        </ErrorBoundary>
        <ErrorBoundary boundary="second pane">
          <Bomb explode label="second" />
        </ErrorBoundary>
        <ErrorBoundary boundary="third pane">
          <Bomb explode={false} label="third" />
        </ErrorBoundary>
      </div>,
    );
    const alive = [...container.querySelectorAll("[data-testid=bomb]")].map(
      (element) => element.textContent,
    );
    expect(alive).toEqual(["first", "third"]);
    expect(container.querySelectorAll("[role=alert]")).toHaveLength(1);
  });
});
