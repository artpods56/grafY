// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";
import { reportClientError } from "@/lib/report-client-error";

vi.mock("@/lib/report-client-error", () => ({ reportClientError: vi.fn() }));
vi.mock("../../artifacts/artifact-renderers/tiff-text-renderer", () => ({
  TiffTextArtifact: ({ artifactRef }: { artifactRef: ArtifactRef }) => {
    if (artifactRef.artifact_id === "broken") {
      throw new Error("viewer exploded");
    }
    return <div data-tiff-text-artifact={artifactRef.artifact_id} />;
  },
}));

import { ReviewArtifactView } from "./ReviewArtifactView";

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

function regions(id: string): ArtifactRef {
  return {
    artifact_id: id,
    artifact_type: "ocr.tiff_text_regions",
    schema_version: 1,
  };
}

function view(id: string) {
  return (
    <ReviewArtifactView
      workspaceId="w"
      artifact={regions(id)}
      previewKind="tiff-text"
      name={id}
    />
  );
}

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

describe("ReviewArtifactView boundary", () => {
  it("shows a fallback for a viewer that throws and leaves its sibling alone", () => {
    const { container } = mount(
      <div>
        {view("ok-1")}
        {view("broken")}
        {view("ok-2")}
      </div>,
    );

    expect(
      [...container.querySelectorAll("[data-tiff-text-artifact]")].map(
        (element) => element.getAttribute("data-tiff-text-artifact"),
      ),
    ).toEqual(["ok-1", "ok-2"]);
    expect(container.querySelectorAll("[role=alert]")).toHaveLength(1);
    expect(container.textContent).toContain("viewer exploded");
    expect(reportClientError).toHaveBeenCalledTimes(1);
    expect(reportClientError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "viewer exploded" }),
      expect.objectContaining({ boundary: "artifact viewer" }),
    );
  });

  it("recovers when the pane moves to another artifact", () => {
    const { container, rerender } = mount(view("broken"));
    expect(container.querySelector("[role=alert]")).not.toBeNull();

    rerender(view("ok-1"));

    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(
      container
        .querySelector("[data-tiff-text-artifact]")
        ?.getAttribute("data-tiff-text-artifact"),
    ).toBe("ok-1");
  });
});
