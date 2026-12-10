// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { reportClientError } from "@/lib/report-client-error";

vi.mock("@/lib/report-client-error", () => ({ reportClientError: vi.fn() }));

import { RouteError } from "./route-error";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.mocked(reportClientError).mockClear();
});

function mount(element: React.ReactElement): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(element));
  return container;
}

describe("RouteError", () => {
  it("reports the error once with its digest and draws a way out", () => {
    const error = Object.assign(new Error("server render failed"), {
      digest: "d-123",
    });
    const onRetry = vi.fn();
    const container = mount(
      <RouteError
        error={error}
        onRetry={onRetry}
        boundary="route /workspaces/[workspaceSlug]"
        back={{ href: "/workspaces/acme/projects", label: "Back to projects" }}
      />,
    );

    expect(reportClientError).toHaveBeenCalledTimes(1);
    expect(reportClientError).toHaveBeenCalledWith(error, {
      boundary: "route /workspaces/[workspaceSlug]",
      digest: "d-123",
    });
    expect(container.textContent).toContain("Reference: d-123");
    expect(container.querySelector("a")?.getAttribute("href")).toBe(
      "/workspaces/acme/projects",
    );

    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    );
    act(() => retry?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("draws no reference line when Next sent no digest", () => {
    const container = mount(
      <RouteError error={new Error("x")} onRetry={vi.fn()} boundary="global" />,
    );
    expect(container.textContent).not.toContain("Reference");
    expect(container.querySelector("a")).toBeNull();
  });
});
