// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CopyLinkDialog } from "./CopyLinkDialog";
import { button, cleanup, click, render } from "./test-render";

afterEach(cleanup);

describe("CopyLinkDialog", () => {
  it("shows the link read-only and says who can open it", () => {
    const onClose = vi.fn();
    render(
      <CopyLinkDialog
        href="http://192.168.1.4:3000/workspaces/personal/projects/p?graph=g"
        workspaceName="Personal"
        onClose={onClose}
      />,
    );
    const input = document.querySelector("input");
    expect(input?.readOnly).toBe(true);
    expect(input?.value).toContain("?graph=g");
    expect(document.body.textContent).toContain(
      "Only members of Personal can open it.",
    );
    click(button("Close"));
    expect(onClose).toHaveBeenCalled();
  });

  it("stays closed without a link", () => {
    render(
      <CopyLinkDialog href={null} workspaceName="Personal" onClose={vi.fn()} />,
    );
    expect(document.querySelector("input")).toBeNull();
  });
});

it.each([true, false])(
  "reports legacy clipboard success as %s and keeps the link selected",
  (copied) => {
    const href = "http://localhost/workspaces/demo/projects/one";
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: () => copied,
    });
    render(
      <CopyLinkDialog href={href} workspaceName="Demo" onClose={vi.fn()} />,
    );
    const input = document.querySelector("input")!;

    click(button("Copy"));

    expect(document.querySelector('[role="status"]')?.textContent).toContain(
      copied ? "Copied" : "Couldn’t copy",
    );
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(href.length);
    Reflect.deleteProperty(document, "execCommand");
  },
);
