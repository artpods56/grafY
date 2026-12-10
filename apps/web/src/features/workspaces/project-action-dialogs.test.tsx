// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Workspace } from "@/lib/api";
import { reportClientError } from "@/lib/report-client-error";

vi.mock("@/lib/report-client-error", () => ({ reportClientError: vi.fn() }));
vi.mock("@/components/ui/field", () => ({
  Field: ({ children }: { children: React.ReactNode }) => children,
  TextInput: (): React.ReactNode => {
    throw new Error("rename form exploded");
  },
}));

import { useProjectActions } from "./project-action-dialogs";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const workspace = { id: "w1", slug: "acme", name: "Acme" } as Workspace;
let root: Root | null = null;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  React.act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.mocked(reportClientError).mockClear();
});

function Harness() {
  const { act, dialogs } = useProjectActions({
    workspace,
    workspaces: [workspace],
    onChanged: () => undefined,
    notify: () => undefined,
    onOpen: () => undefined,
  });
  return (
    <>
      <button type="button" onClick={() => act("rename", rowProject)}>
        Rename
      </button>
      {dialogs}
    </>
  );
}

const rowProject = { id: "p1", name: "Atlas" };

function button(text: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!found) throw new Error(`No button "${text}"`);
  return found;
}

describe("useProjectActions dialogs", () => {
  it("swaps a dialog that throws for one that closes, and leaves the page up", () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    React.act(() => root?.render(<Harness />));

    React.act(() => button("Rename").click());
    expect(document.body.textContent).toContain(
      "This dialog could not be opened",
    );
    expect(reportClientError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "rename form exploded" }),
      expect.objectContaining({ boundary: "project action dialogs" }),
    );
    expect(button("Rename")).toBeTruthy();

    React.act(() => button("Close").click());
    expect(document.body.textContent).not.toContain(
      "This dialog could not be opened",
    );
  });
});
