// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

import { createNoticeManager, NoticeHost } from "./NoticeHost";
import { issueNotices, undoNotice, type Notice } from "./notice-model";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

  it("keeps a persistent error visible when three newer messages arrive", () => {
    const { manager, render } = mount();
    render([
      {
        key: "save",
        channel: "authoring",
        kind: "error",
        title: "Couldn't save",
      },
    ]);

    React.act(() => {
      for (const title of ["First", "Second", "Third"]) {
        manager.add({ title, type: "info" });
      }
    });

    const visible = noticeRoots().filter(
      (root) => !root.hasAttribute("data-limited"),
    );
    expect(visible).toHaveLength(3);
    expect(visible.map((root) => root.textContent)).toContain("Couldn't save");
  });

  it("keeps the error controls accessible alongside the urgent announcement", () => {
    const { manager, render } = mount();
    render([]);

    React.act(() => {
      manager.add({ title: "Couldn't save", type: "error" });
    });

    const dismiss = document.querySelector('[aria-label="Dismiss"]')!;
    expect(dismiss.closest('[aria-hidden="true"]')).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't save",
    );
  });

  it("reaches Show all notifications on the first forward Tab after F6", () => {
    const { manager, render } = mount();
    render([]);
    React.act(() => {
      manager.add({
        title: "Converted",
        type: "undo",
        actionProps: { children: "Undo" },
      });
      for (const title of ["First", "Second", "Third"]) {
        manager.add({ title, type: "error" });
      }
    });
    const host = document.querySelector<HTMLElement>("[data-notice-host]")!;
    React.act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F6" }));
    });
    expect(document.activeElement).toBe(host);

    React.act(() => {
      const tab = new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true,
      });
      // jsdom has no native Tab navigation. Base UI puts a focus guard first.
      if (host.dispatchEvent(tab))
        host.querySelector<HTMLElement>("[data-base-ui-focus-guard]")!.focus();
    });

    expect(document.activeElement?.textContent).toBe(
      "Show all notifications (4)",
    );
  });

  it.each([
    { type: "undo" },
    { type: "success", actionProps: { children: "Undo" } },
    {
      type: "info",
      data: { actions: [{ label: "Review", onClick: vi.fn() }] },
    },
  ])(
    "keeps repeated $type actions distinct even with identical words",
    (options) => {
      const manager = createNoticeManager();
      const message = { title: "Done.", ...options };

      const first = manager.add(message);
      const second = manager.add(message);

      expect(first).not.toBe(second);
    },
  );

  it("uses the compact touch target on both action paths and the dismiss control", () => {
    const { manager, render } = mount();
    const failure: Notice = {
      key: "failure",
      title: "Could not run",
      kind: "error",
      channel: "run",
      dismissLabel: "Dismiss",
      actions: [
        { label: "Retry", onClick: vi.fn() },
        { label: "Show step", onClick: vi.fn() },
      ],
    };

    render([failure]);
    React.act(() => {
      manager.add({
        type: "undo",
        title: "Converted",
        actionProps: { children: "Undo" },
      });
    });

    const controls = document.querySelectorAll("[data-notice-actions] button");
    expect(controls).toHaveLength(4);
    for (const control of controls)
      expect(control.classList.contains("target")).toBe(true);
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

describe("visible time", () => {
  const originalHitTest = document.elementsFromPoint;

  afterEach(() => {
    document.elementsFromPoint = originalHitTest;
  });

  // jsdom has no layout. Model the hit stack at the centre of the action row.
  function actionHits() {
    const row = document.querySelector<HTMLElement>("[data-notice-actions]")!;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
      new DOMRect(100, 50, 80, 40),
    );
    const hits: Element[] = [row.querySelector("button")!, row];
    document.elementsFromPoint = (x, y) =>
      x === 140 && y === 70 ? hits : [document.body];
    return hits;
  }

  function observeVisibility() {
    let reportVisibility: (ratio: number) => void;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        readonly observe: (target: Element) => void;
        constructor(
          callback: (entries: Partial<IntersectionObserverEntry>[]) => void,
        ) {
          this.observe = (target) => {
            reportVisibility = (ratio) =>
              callback([{ target, intersectionRatio: ratio }]);
          };
        }
        disconnect() {}
      },
    );
    return (ratio: number) => reportVisibility(ratio);
  }

  function advance(ms: number) {
    React.act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  it.each(["insertion", "hidden", "aria-modal"])(
    "preserves Undo time across a nested dialog transition (%s)",
    async (change) => {
      const container = document.body.appendChild(
        document.createElement("div"),
      );
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", String(change !== "aria-modal"));
      dialog.hidden = change === "hidden";
      if (change !== "insertion") container.append(dialog);
      const { manager, render } = mount();
      const onClose = vi.fn();
      render([]);
      React.act(() => {
        manager.add({
          title: "Converted",
          type: "undo",
          actionProps: { children: "Undo" },
          onClose,
        });
      });
      const hits = actionHits();
      advance(3000);

      await React.act(async () => {
        if (change === "insertion") container.append(dialog);
        if (change === "hidden") dialog.hidden = false;
        if (change === "aria-modal") dialog.setAttribute("aria-modal", "true");
        hits.unshift(dialog);
      });
      advance(20_000);

      expect(onClose).not.toHaveBeenCalled();

      await React.act(async () => {
        dialog.hidden = true;
        hits.shift();
      });
      advance(6999);

      expect(onClose).not.toHaveBeenCalled();

      advance(1);

      expect(onClose).toHaveBeenCalledOnce();
    },
  );

  it("expires reachable Undo while the non-modal Files drawer marks the portal inert", async () => {
    const { manager, render } = mount();
    const onClose = vi.fn();
    render([]);
    React.act(() => {
      manager.add({
        title: "Converted",
        type: "undo",
        actionProps: { children: "Undo" },
        onClose,
      });
    });
    const hits = actionHits();
    const host = document.querySelector("[data-notice-host]")!;
    const overlay = document.createElement("div");
    overlay.style.pointerEvents = "none";

    await React.act(async () => {
      host.parentElement!.setAttribute("data-base-ui-inert", "");
      hits.unshift(overlay, host);
    });
    advance(9999);

    expect(onClose).not.toHaveBeenCalled();

    advance(1);

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("checks each notice at expiry when an overlay appears just before the deadline", () => {
    const { manager, render } = mount();
    const onUndoClose = vi.fn();
    const onInfoClose = vi.fn();
    render([]);
    React.act(() => {
      manager.add({
        title: "Converted",
        type: "undo",
        actionProps: { children: "Undo" },
        onClose: onUndoClose,
      });
      manager.add({
        title: "Saved",
        type: "info",
        timeout: 10_000,
        onClose: onInfoClose,
      });
    });
    const hits = actionHits();
    const info = document.querySelector<HTMLElement>(
      '[data-notice-kind="info"]',
    )!;
    vi.spyOn(info, "getBoundingClientRect").mockReturnValue(
      new DOMRect(300, 50, 80, 40),
    );
    const undoHitTest = document.elementsFromPoint;
    document.elementsFromPoint = (x, y) =>
      x === 340 && y === 70 ? [info] : undoHitTest.call(document, x, y);
    advance(9999);

    hits.unshift(document.createElement("div"));
    advance(1000);

    expect(onUndoClose).not.toHaveBeenCalled();
    expect(onInfoClose).toHaveBeenCalledOnce();

    hits.shift();
    advance(1000);

    expect(onUndoClose).toHaveBeenCalledOnce();
  });

  it("keeps a zero-area notice paused because its actions cannot be reached", () => {
    const { manager, render } = mount();
    const onClose = vi.fn();
    render([]);
    React.act(() => {
      manager.add({
        title: "Converted",
        type: "undo",
        actionProps: { children: "Undo" },
        onClose,
      });
    });
    const row = document.querySelector<HTMLElement>("[data-notice-actions]")!;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect());
    document.elementsFromPoint = () => [row];

    advance(30_000);

    expect(onClose).not.toHaveBeenCalled();
  });

  it("cleans up the shared timer when the host unmounts", () => {
    const { manager, render } = mount();
    render([]);
    React.act(() => {
      manager.add({ title: "Converted", type: "undo" });
      manager.add({ title: "Saved", type: "info" });
    });
    advance(1000);

    expect(vi.getTimerCount()).toBe(1);

    const root = roots.pop()!;
    React.act(() => root.unmount());

    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves the remainder of Delete Undo while a dialog covers the host", async () => {
    const { render } = mount();
    const onDismiss = vi.fn();
    render([
      undoNotice({
        undo: "delete",
        key: "card",
        title: "Deleted 1 card.",
        onUndo: vi.fn(),
        onDismiss,
      }),
    ]);
    const dialog = createRoot(
      document.body.appendChild(document.createElement("div")),
    );
    roots.push(dialog);
    const hits = actionHits();
    advance(3000);

    await React.act(async () => {
      dialog.render(
        <Dialog open>
          <DialogContent>
            <DialogTitle>Settings</DialogTitle>
          </DialogContent>
        </Dialog>,
      );
    });
    hits.unshift(document.querySelector(".grafy-dialog-backdrop")!);
    advance(20_000);

    expect(onDismiss).not.toHaveBeenCalled();

    await React.act(async () => dialog.render(null));
    hits.shift();
    advance(6999);

    expect(onDismiss).not.toHaveBeenCalled();

    advance(1);

    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("shows and times a repeated message during the previous exit animation", () => {
    const { manager, render } = mount();
    const first = { title: "Saved to Library", type: "info" };
    const onClose = vi.fn();
    render([]);
    React.act(() => {
      manager.add(first);
    });
    const [exiting] = noticeRoots();
    Object.assign(exiting!, { getAnimations: () => [] });
    advance(6000);
    expect(exiting?.hasAttribute("data-ending-style")).toBe(true);

    React.act(() => {
      manager.add({ ...first, onClose });
    });
    advance(5999);

    expect(noticeRoots()).toHaveLength(1);
    expect(noticeRoots()[0]?.hasAttribute("data-starting-style")).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    advance(1);

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps keyboard focus on a repeated message that is still open", () => {
    const { manager, render } = mount();
    const message = { title: "Saved to Library", type: "info" };
    const outside = document.body.appendChild(document.createElement("button"));
    const onClose = vi.fn();
    render([]);
    React.act(() => {
      manager.add(message);
    });
    const root = document.querySelector<HTMLElement>("[data-notice-kind]")!;
    React.act(() => root.focus());

    React.act(() => {
      manager.add({ ...message, onClose });
    });
    advance(10_000);

    expect(document.activeElement).toBe(root);
    expect(onClose).not.toHaveBeenCalled();

    React.act(() => outside.focus());
    advance(6000);

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("gives a replacement its full time when close and add are batched", () => {
    const { manager, render } = mount();
    const message = { id: "save", title: "Saved to Library", type: "info" };
    const onClose = vi.fn();
    render([]);
    React.act(() => {
      manager.add(message);
    });
    advance(5000);

    React.act(() => {
      manager.close(message.id);
      manager.add({ ...message, onClose });
    });
    advance(5999);

    expect(onClose).not.toHaveBeenCalled();

    advance(1);

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("pauses while a native dialog is open even without an inert attribute", () => {
    const { manager, render } = mount();
    const onClose = vi.fn();
    const dialog = document.body.appendChild(document.createElement("dialog"));
    render([]);
    React.act(() => {
      manager.add({
        title: "Converted",
        type: "undo",
        actionProps: { children: "Undo" },
        onClose,
      });
    });
    const hits = actionHits();

    React.act(() => {
      dialog.open = true;
      hits.unshift(dialog);
      dialog.dispatchEvent(new Event("toggle"));
    });
    advance(20_000);

    expect(onClose).not.toHaveBeenCalled();

    React.act(() => {
      dialog.open = false;
      hits.shift();
      dialog.dispatchEvent(new Event("toggle"));
    });
    advance(10_000);

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("times an oversized message without actions once it fills the visible height", () => {
    const reportVisibility = observeVisibility();
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(184);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(500);
    const { manager, render } = mount();
    const onClose = vi.fn();
    render([]);
    React.act(() => {
      manager.add({ title: "Details", type: "info", onClose });
    });
    const [message] = noticeRoots();
    vi.spyOn(message!, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 360, 500),
    );
    document.elementsFromPoint = (_x, y) =>
      y < 184 ? [message!] : [document.body];
    React.act(() => reportVisibility(20 / 500));
    advance(10_000);
    expect(onClose).not.toHaveBeenCalled();

    React.act(() => reportVisibility(184 / 500));
    advance(6000);

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("preserves the remainder of a standing Undo while persistent errors hide it", () => {
    const { manager, render } = mount();
    const onDismiss = vi.fn();
    const notice = undoNotice({
      undo: "delete",
      key: "first",
      title: "Deleted 1 card.",
      onUndo: vi.fn(),
      onDismiss,
    });
    render([notice]);
    advance(3000);

    React.act(() => {
      for (const id of ["one", "two", "three"]) {
        manager.add({ id, title: id, type: "error" });
      }
    });
    advance(30_000);

    expect(
      document
        .querySelector('[data-notice-undo="delete"]')
        ?.hasAttribute("data-limited"),
    ).toBe(true);
    expect(onDismiss).not.toHaveBeenCalled();

    React.act(() => manager.close("two"));
    advance(6999);

    expect(onDismiss).not.toHaveBeenCalled();

    advance(1);

    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("makes queued Undo available without dismissing any persistent errors", () => {
    const { manager, render } = mount();
    const undo = vi.fn();
    const onClose = vi.fn();
    render([]);
    React.act(() => {
      manager.add({
        title: "Converted",
        type: "undo",
        actionProps: { children: "Undo", onClick: undo },
        onClose,
      });
      for (const title of ["one", "two", "three", "four"]) {
        manager.add({ title, type: "error" });
      }
    });
    advance(30_000);
    const more = document.querySelector<HTMLButtonElement>(
      '[aria-expanded="false"]',
    );

    React.act(() => more?.click());

    expect(more?.getAttribute("aria-expanded")).toBe("true");
    expect(onClose).not.toHaveBeenCalled();
    const action = document.querySelector<HTMLButtonElement>(
      '[data-notice-kind="undo"]:not([data-limited]) button',
    );
    React.act(() => action?.click());

    expect(undo).toHaveBeenCalledOnce();
    expect(
      document.querySelectorAll('[data-notice-kind="error"]'),
    ).toHaveLength(4);
  });

  it("counts time only while the action is visible in a scrolling stack", () => {
    const reportVisibility = observeVisibility();
    const { manager, render } = mount();
    const onClose = vi.fn();
    render([]);
    React.act(() => {
      manager.add({
        title: "Converted",
        type: "undo",
        actionProps: { children: "Undo" },
        onClose,
      });
    });
    React.act(() => reportVisibility(1));
    advance(4000);

    React.act(() => reportVisibility(0));
    advance(20_000);

    expect(onClose).not.toHaveBeenCalled();

    React.act(() => reportVisibility(1));
    advance(6000);

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps the third timer paused after a compact resize", () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", () => media);
    const { manager, render } = mount();
    const onClose = vi.fn();
    render([]);
    React.act(() => {
      manager.add({ title: "Converted", type: "undo", onClose });
      manager.add({ title: "Failure", type: "error" });
      manager.add({ title: "Problem", type: "error" });
    });
    advance(1000);

    media.matches = true;
    React.act(() => {
      media.dispatchEvent(new Event("change"));
    });
    advance(20_000);

    expect(onClose).not.toHaveBeenCalled();
    expect(
      document.querySelectorAll("[data-notice-kind]:not([data-limited])"),
    ).toHaveLength(2);

    media.matches = false;
    React.act(() => {
      media.dispatchEvent(new Event("change"));
    });
    advance(9000);

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("waits for visibility when the first one-off arrives in a background tab", () => {
    const { manager, render } = mount();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const onClose = vi.fn();
    render([]);

    React.act(() => {
      manager.add({ title: "Run finished", type: "success", onClose });
    });
    advance(20_000);

    expect(noticeRoots()).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();

    hidden.mockReturnValue(false);
    React.act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    advance(3999);

    expect(noticeRoots()).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();

    advance(1);

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("remembers a blur while the stack is empty", () => {
    const { manager, render } = mount();
    const onClose = vi.fn();
    render([]);
    vi.mocked(document.hasFocus).mockReturnValue(false);
    React.act(() => {
      window.dispatchEvent(new Event("blur"));
    });

    React.act(() => {
      manager.add({ title: "Undone", type: "info", onClose });
    });
    advance(20_000);

    expect(onClose).not.toHaveBeenCalled();

    vi.mocked(document.hasFocus).mockReturnValue(true);
    React.act(() => {
      window.dispatchEvent(
        new FocusEvent("focus", { relatedTarget: document.body }),
      );
    });
    advance(6000);

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("pauses on hover and F6 until both mouse and keyboard leave", () => {
    const { manager, render } = mount();
    const onClose = vi.fn();
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    render([]);
    React.act(() => {
      manager.add({ title: "Converted", type: "undo", onClose });
    });
    const host = document.querySelector<HTMLElement>("[data-notice-host]")!;
    advance(2000);

    React.act(() => {
      host.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    advance(15_000);

    expect(onClose).not.toHaveBeenCalled();

    React.act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F6" }));
    });
    React.act(() => {
      host.dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: outside }),
      );
    });
    advance(15_000);

    expect(document.activeElement).toBe(host);
    expect(onClose).not.toHaveBeenCalled();

    React.act(() => outside.focus());
    advance(8000);

    expect(onClose).toHaveBeenCalledOnce();
  });
});
