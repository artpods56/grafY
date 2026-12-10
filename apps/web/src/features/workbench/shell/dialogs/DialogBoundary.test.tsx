// @vitest-environment jsdom

import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reportClientError } from "@/lib/report-client-error";

vi.mock("@/lib/report-client-error", () => ({ reportClientError: vi.fn() }));

import { DialogBoundary } from "./DialogBoundary";
import { button, cleanup, click, render } from "./test-render";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.mocked(reportClientError).mockClear();
});

function Broken(): React.ReactNode {
  throw new Error("dialog exploded");
}

describe("DialogBoundary", () => {
  it("replaces an open dialog that throws with a dialog that closes it", () => {
    const onClose = vi.fn();
    render(
      <DialogBoundary name="node selector" open onClose={onClose}>
        <Broken />
      </DialogBoundary>,
    );
    expect(document.body.textContent).toContain(
      "This dialog could not be opened",
    );
    expect(reportClientError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "dialog exploded" }),
      expect.objectContaining({ boundary: "node selector" }),
    );

    click(button("Close"));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("draws nothing for a dialog that throws while closed", () => {
    render(
      <DialogBoundary name="node selector" open={false} onClose={vi.fn()}>
        <Broken />
      </DialogBoundary>,
    );
    expect(document.body.textContent).toBe("");
    expect(reportClientError).toHaveBeenCalledTimes(1);
  });

  it("passes a healthy dialog through", () => {
    render(
      <DialogBoundary name="node selector" open onClose={vi.fn()}>
        <p>fine</p>
      </DialogBoundary>,
    );
    expect(document.body.textContent).toBe("fine");
  });
});
