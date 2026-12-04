// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RenameDialog } from "./RenameDialog";
import { button, cleanup, click, render, typeInto } from "./test-render";

afterEach(cleanup);

function input(): HTMLInputElement {
  const found = document.querySelector("input");
  if (!(found instanceof HTMLInputElement)) throw new Error("No input");
  return found;
}

describe("RenameDialog", () => {
  it("renames with the trimmed name and closes", () => {
    const onRename = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <RenameDialog
        open
        title="Rename graph"
        label="Graph name"
        initialName="Main"
        onRename={onRename}
        onOpenChange={onOpenChange}
      />,
    );
    expect(document.body.textContent).toContain("Rename graph");
    expect(input().value).toBe("Main");
    typeInto(input(), "  Clean pages  ");
    click(button("Rename"));
    expect(onRename).toHaveBeenCalledWith("Clean pages");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("sends nothing for an unchanged or empty name", () => {
    const onRename = vi.fn();
    render(
      <RenameDialog
        open
        title="Rename project"
        label="Project name"
        initialName="Parish register"
        onRename={onRename}
        onOpenChange={() => undefined}
      />,
    );
    click(button("Rename"));
    typeInto(input(), "   ");
    expect(button("Rename").disabled).toBe(true);
    click(button("Cancel"));
    expect(onRename).not.toHaveBeenCalled();
  });
});
