// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfirmDialog } from "./ConfirmDialog";
import { button, cleanup, click, render } from "./test-render";

afterEach(cleanup);

describe("ConfirmDialog", () => {
  it("confirms once and closes", () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <ConfirmDialog
        open
        title="Delete graph"
        message="Delete “Main”? This can't be undone from here."
        confirmLabel="Delete"
        danger
        onConfirm={onConfirm}
        onOpenChange={onOpenChange}
      />,
    );
    expect(document.body.textContent).toContain("This can't be undone");
    click(button("Delete"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("backs out without confirming", () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        open
        title="Leave"
        message="Leave anyway?"
        confirmLabel="Leave"
        cancelLabel="Stay"
        onConfirm={onConfirm}
        onOpenChange={() => undefined}
      />,
    );
    click(button("Stay"));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("only informs when there is no confirming action", () => {
    render(
      <ConfirmDialog
        open
        title="This graph is in use"
        message="“Clean” is used by Main. Remove those steps first."
        onOpenChange={() => undefined}
      />,
    );
    expect(button("Close")).toBeTruthy();
    expect(
      Array.from(document.querySelectorAll("button")).some(
        (candidate) => candidate.textContent === "Delete",
      ),
    ).toBe(false);
  });
});
