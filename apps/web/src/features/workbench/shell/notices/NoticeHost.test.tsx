// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createNoticeManager, NoticeHost } from "./NoticeHost";
import { issueNotices, undoNotice, type Notice } from "./notice-model";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const manager = createNoticeManager();
  const render = (notices: readonly Notice[]) =>
    React.act(() => {
      root.render(<NoticeHost toastManager={manager} notices={notices} />);
    });
  return { manager, render };
}

function noticeRoots() {
  return [...document.querySelectorAll("[data-notice-kind]")];
}

describe("NoticeHost", () => {
  it("draws every notice in one labelled region", () => {
    const { render } = mount();
    render([]);
    const regions = document.querySelectorAll("[data-notice-host]");
    expect(regions).toHaveLength(1);
    expect(regions[0]?.getAttribute("aria-label")).toBe("Notifications");
  });

  it("shows a Delete notice with Undo, and Undo calls back", () => {
    const { render } = mount();
    const onUndo = vi.fn();
    const notice = undoNotice({
      undo: "delete",
      key: "k1",
      title: "Deleted 1 card.",
      onUndo,
      onDismiss: () => undefined,
    });
    render([notice]);
    const [root] = noticeRoots();
    expect(root?.getAttribute("data-notice-undo")).toBe("delete");
    expect(root?.textContent).toContain("Deleted 1 card.");
    const undo = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Undo",
    );
    React.act(() => undo?.click());
    expect(onUndo).toHaveBeenCalledOnce();
  });

  it("shows two identical run failures as one notice", () => {
    const { render } = mount();
    const handlers = { onDismissSave: vi.fn(), onDismissRun: vi.fn() };
    const failure = issueNotices(
      {
        registryError: null,
        persistenceError: null,
        runError: "Read document failed.",
      },
      handlers,
    );
    render([...failure, ...failure]);
    render([...failure]);
    expect(noticeRoots()).toHaveLength(1);
    expect(document.body.textContent).not.toContain("Workflow issue");
  });

  it("dedups one-off notices with the same words", () => {
    const { manager, render } = mount();
    render([]);
    React.act(() => {
      manager.add({ title: "Saved to Library", type: "success" });
      manager.add({ title: "Saved to Library", type: "success" });
    });
    expect(noticeRoots()).toHaveLength(1);
  });

  it("dismisses a standing error through its close button", () => {
    const { render } = mount();
    const handlers = { onDismissSave: vi.fn(), onDismissRun: vi.fn() };
    render(
      issueNotices(
        { registryError: null, persistenceError: null, runError: "Boom." },
        handlers,
      ),
    );
    const close = document.querySelector('[aria-label="Dismiss"]');
    React.act(() => (close as HTMLButtonElement | null)?.click());
    expect(handlers.onDismissRun).toHaveBeenCalledWith("Boom.");
  });

  it("does not report a dismissal when the notice's own state goes away", () => {
    const { render } = mount();
    const onDismiss = vi.fn();
    render([
      undoNotice({
        undo: "tidyUp",
        key: "k2",
        title: "Tidied up.",
        onUndo: () => undefined,
        onDismiss,
      }),
    ]);
    render([]);
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
