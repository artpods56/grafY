// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { Menu, MenuContent, MenuTrigger } from "@/components/ui/menu";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { Select } from "@/components/ui/select";

import {
  FeedbackControl,
  FeedbackHeaderButton,
} from "@/features/workspaces/FeedbackControl";

import { FeedbackProvider, useFeedbackWorkspace } from "./FeedbackProvider";

const submitFeedbackMock = vi.fn();
const captureScreenshotMock = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/acme/projects/p1",
}));

vi.mock("@/lib/api/feedback", () => ({
  submitFeedback: (...args: unknown[]) => submitFeedbackMock(...args),
}));

vi.mock("./capture-screenshot", () => ({
  captureElementScreenshot: (...args: unknown[]) =>
    captureScreenshotMock(...args),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mountedRoots = new Set<ReturnType<typeof createRoot>>();

beforeEach(() => {
  // Run animation-frame focus moves before `act` returns, in the order they
  // were requested. An open dialog and the picker both move focus on a frame.
  let nextFrame = 1;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrame;
    nextFrame += 1;
    queueMicrotask(() => callback(performance.now()));
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots) root.unmount();
  });
  mountedRoots.clear();
  document.body.replaceChildren();
  submitFeedbackMock.mockReset();
  captureScreenshotMock.mockReset();
  vi.unstubAllGlobals();
});

function ModalHost({ workspaceId = "ws-1" }: { workspaceId?: string | null }) {
  const [open, setOpen] = React.useState(true);
  useFeedbackWorkspace(workspaceId);
  return (
    <>
      <FeedbackControl workspaceId={workspaceId} />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="form">
          <DialogTitle>Settings modal</DialogTitle>
          <DialogBody>
            <button type="button" data-testid="modal-button">
              Save key
            </button>
            <input data-testid="modal-input" aria-label="Key name" />
            <textarea data-testid="modal-textarea" aria-label="Notes" />
            <select data-testid="modal-select" aria-label="Kind">
              <option>Bug</option>
            </select>
            <div data-testid="modal-editable" contentEditable="true" />
            <div data-testid="modal-textbox" role="textbox" />
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}

function findButtonByText(text: string): HTMLButtonElement | null {
  for (const button of document.querySelectorAll<HTMLButtonElement>("button")) {
    if (button.textContent?.trim() === text) return button;
  }
  return null;
}

function shortcut(target: EventTarget, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      code: "KeyF",
      key: "F",
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
      ...init,
    }),
  );
}

function key(target: EventTarget, init: KeyboardEventInit): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      ...init,
    }),
  );
}

describe("FeedbackProvider with an open modal", () => {
  it("opens the picker from the above-modal button and cancels without closing the modal", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.add(root);

    await act(async () => {
      root.render(
        <FeedbackProvider>
          <ModalHost />
        </FeedbackProvider>,
      );
    });

    const trigger = document.querySelector<HTMLButtonElement>(
      'body > button[aria-label="Send feedback"]',
    );
    expect(trigger?.getAttribute("aria-keyshortcuts")).toBe("Alt+Shift+F");

    await act(async () => {
      trigger?.click();
    });

    // The modal stays open while the picker owns input.
    const toolbar = document.querySelector(
      '[role="toolbar"][aria-label="Pick what your feedback is about"]',
    );
    expect(toolbar).not.toBeNull();
    expect(toolbar?.closest("[data-feedback-ui]")?.parentElement).toBe(
      document.body,
    );
    expect(
      document.querySelector('[data-testid="modal-button"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('body > button[aria-label="Send feedback"]'),
    ).toBeNull();

    // Pressing Escape cancels only the picker and leaves the modal open.
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });

    expect(
      document.querySelector(
        '[role="toolbar"][aria-label="Pick what your feedback is about"]',
      ),
    ).toBeNull();
    expect(
      document.querySelector('[data-testid="modal-button"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('button[aria-label="Send feedback"]'),
    ).not.toBeNull();
  });

  it("opens from Alt+Shift+F, keeps the modal open while composing, and closes only FeedbackDialog on Escape", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.add(root);
    submitFeedbackMock.mockResolvedValue({ id: "fb-1" });

    await act(async () => {
      root.render(
        <FeedbackProvider>
          <ModalHost workspaceId="ws-42" />
        </FeedbackProvider>,
      );
    });

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyF",
          key: "F",
          altKey: true,
          shiftKey: true,
          bubbles: true,
        }),
      );
    });

    const wholePage = findButtonByText("Whole page");
    expect(wholePage).not.toBeNull();

    await act(async () => {
      wholePage?.click();
    });

    // FeedbackDialog opens above the original modal.
    const dialogs = [
      ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
    ];
    expect(dialogs.length).toBe(2);
    expect(
      document.querySelector('body > button[aria-label="Send feedback"]'),
    ).toBeNull();

    // Pressing Escape closes only FeedbackDialog and leaves the underlying modal open.
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });

    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);
    expect(
      document.querySelector('[data-testid="modal-button"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('button[aria-label="Send feedback"]'),
    ).not.toBeNull();
  });

  it("opens from Alt+Shift+F in an editable field, cancelling the keystroke, and still ignores IME composition", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.add(root);
    await act(async () => {
      root.render(
        <FeedbackProvider>
          <ModalHost />
        </FeedbackProvider>,
      );
    });

    for (const id of [
      "modal-input",
      "modal-textarea",
      "modal-select",
      "modal-editable",
      "modal-textbox",
    ]) {
      const field = document.querySelector(`[data-testid="${id}"]`);
      if (!field) throw new Error(`missing ${id}`);
      const keystroke = new KeyboardEvent("keydown", {
        code: "KeyF",
        key: "F",
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      await act(async () => {
        field.dispatchEvent(keystroke);
      });
      // The picker opens, and the default insertion (option-key layouts type
      // a character) is cancelled, so nothing lands in the field.
      expect(findButtonByText("Whole page")).not.toBeNull();
      expect(keystroke.defaultPrevented).toBe(true);

      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      expect(findButtonByText("Whole page")).toBeNull();
    }

    // A composition in progress still belongs to the field.
    await act(async () => shortcut(window, { isComposing: true }));
    expect(findButtonByText("Whole page")).toBeNull();
  });

  it("focuses Whole page, traps Tab in the toolbar, and opens the report for the whole page", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.add(root);
    await act(async () => {
      root.render(
        <FeedbackProvider>
          <ModalHost />
        </FeedbackProvider>,
      );
    });

    const modalButton = document.querySelector<HTMLButtonElement>(
      '[data-testid="modal-button"]',
    );
    if (!modalButton) throw new Error("missing modal button");
    modalButton.focus();

    await act(async () => shortcut(window));

    const wholePage = findButtonByText("Whole page");
    const cancel = findButtonByText("Cancel");
    expect(document.activeElement).toBe(wholePage);

    await act(async () => key(window, { key: "Tab" }));
    expect(document.activeElement).toBe(cancel);

    await act(async () => key(window, { key: "Tab" }));
    expect(document.activeElement).toBe(wholePage);

    await act(async () => key(window, { key: "Tab", shiftKey: true }));
    expect(document.activeElement).toBe(cancel);

    await act(async () => {
      wholePage?.click();
    });
    expect(findButtonByText("Whole page")).toBeNull();
    const feedbackDialog = [
      ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
    ].find((dialog) => dialog.textContent?.includes("The whole page"));
    expect(feedbackDialog).toBeDefined();
    expect(feedbackDialog?.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(modalButton);
  });

  it("restores focus to the modal when Escape cancels the picker", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.add(root);
    await act(async () => {
      root.render(
        <FeedbackProvider>
          <ModalHost />
        </FeedbackProvider>,
      );
    });

    const modalButton = document.querySelector<HTMLButtonElement>(
      '[data-testid="modal-button"]',
    );
    if (!modalButton) throw new Error("missing modal button");
    modalButton.focus();
    await act(async () => shortcut(window));
    expect(document.activeElement).toBe(findButtonByText("Whole page"));

    await act(async () => key(window, { key: "Escape", isComposing: true }));
    expect(findButtonByText("Whole page")).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    await act(async () => key(window, { key: "Escape" }));
    expect(findButtonByText("Whole page")).toBeNull();
    expect(document.activeElement).toBe(modalButton);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("stays in the page while picking, so the action itself can be reported", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.add(root);

    await act(async () => {
      root.render(
        <FeedbackProvider>
          <nav>
            <FeedbackHeaderButton />
          </nav>
        </FeedbackProvider>,
      );
    });

    const action = container.querySelector<HTMLButtonElement>(
      'nav button[aria-label="Send feedback"]',
    );
    if (!action) throw new Error("Missing feedback action");
    expect(getComputedStyle(action).visibility).toBe("visible");

    await act(async () => {
      action.click();
    });

    const layer = document.querySelector<HTMLElement>("[data-feedback-ui]");
    if (!layer) throw new Error("Missing feedback picker");
    // An ordinary control keeps its place under the picker instead of vanishing.
    expect(getComputedStyle(action).visibility).toBe("visible");

    captureScreenshotMock.mockResolvedValue({
      blob: new Blob(["shot"]),
      mayMissCanvas: false,
    });
    const originalHitTest = document.elementsFromPoint;
    document.elementsFromPoint = () => [action];
    try {
      await act(async () => {
        layer.dispatchEvent(
          new MouseEvent("click", { bubbles: true, clientX: 20, clientY: 460 }),
        );
      });
    } finally {
      document.elementsFromPoint = originalHitTest;
    }

    expect(captureScreenshotMock).toHaveBeenCalledWith(
      expect.objectContaining({ tag: "button", label: "Send feedback" }),
    );
  });

  it("keeps open Base UI menus and popovers under the picker", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.add(root);
    await act(async () => {
      root.render(
        <FeedbackProvider>
          <Menu>
            <MenuTrigger aria-label="Open things">Things</MenuTrigger>
            <MenuContent>
              <button type="button" role="menuitem">
                One
              </button>
            </MenuContent>
          </Menu>
          <BasePopover.Root>
            <BasePopover.Trigger aria-label="Open a popover">
              Popover
            </BasePopover.Trigger>
            <BasePopover.Portal>
              <BasePopover.Positioner>
                <BasePopover.Popup data-testid="popover-popup">
                  <button type="button">Inside</button>
                </BasePopover.Popup>
              </BasePopover.Positioner>
            </BasePopover.Portal>
          </BasePopover.Root>
        </FeedbackProvider>,
      );
    });

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Open things"]')
        ?.click();
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Open a popover"]')
        ?.click();
    });
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="popover-popup"]'),
    ).not.toBeNull();

    await act(async () => shortcut(window));

    // An open menu or popover is a target like any other: the picker's
    // focus grab must not dismiss it, and Escape cancels only the picker.
    expect(
      document.querySelector('[data-testid="popover-popup"]'),
    ).not.toBeNull();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    expect(findButtonByText("Whole page")).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(findButtonByText("Whole page")).toBeNull();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="popover-popup"]'),
    ).not.toBeNull();
  });

  it("keeps an open kit select list under the picker", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.add(root);
    await act(async () => {
      root.render(
        <FeedbackProvider>
          <Select
            aria-label="Value type"
            value="number"
            options={[
              { value: "text", label: "Text" },
              { value: "number", label: "Number" },
            ]}
            onValueChange={() => {}}
          />
        </FeedbackProvider>,
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Value type"]',
    )!;
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(document.body.querySelectorAll('[role="option"]').length).toBe(2);

    await act(async () => shortcut(window));

    // An open option list is a target like any other: the picker's focus
    // grab must not close it, and Escape cancels only the picker.
    expect(document.body.querySelectorAll('[role="option"]').length).toBe(2);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(findButtonByText("Whole page")).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(findButtonByText("Whole page")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  });

  it("holds an active pointer gesture through release and capture, then cancels it", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mountedRoots.add(root);

    const moves = vi.fn();
    const drops = vi.fn();
    const cancels = vi.fn();
    await act(async () => {
      root.render(
        <FeedbackProvider>
          <div
            data-testid="dragged-item"
            onPointerMove={moves}
            onPointerUp={drops}
            onPointerCancel={cancels}
          />
        </FeedbackProvider>,
      );
    });

    const item = container.querySelector('[data-testid="dragged-item"]');
    if (!item) throw new Error("Missing drag target");
    const pointer = (type: string, target: EventTarget) =>
      target.dispatchEvent(
        new PointerEvent(type, { pointerId: 7, bubbles: true }),
      );
    let failCapture: (error: Error) => void = () => {};
    captureScreenshotMock.mockReturnValue(
      new Promise((_, reject) => {
        failCapture = reject;
      }),
    );
    const hitTest = vi.fn(() => [item]);
    const originalHitTest = document.elementsFromPoint;
    document.elementsFromPoint = hitTest;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await act(async () => {
        pointer("pointerdown", item);
        pointer("pointermove", item);
        shortcut(item);
      });
      const overlay = document.querySelector("[data-feedback-ui]");
      if (!overlay) throw new Error("Missing feedback picker");

      await act(async () => {
        pointer("pointermove", item);
        pointer("pointerup", item);
        pointer("pointerdown", overlay);
        overlay.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(moves).toHaveBeenCalledTimes(1);
      expect(drops).not.toHaveBeenCalled();
      expect(cancels).not.toHaveBeenCalled();
      expect(captureScreenshotMock).toHaveBeenCalledWith(
        expect.objectContaining({ test_id: "dragged-item" }),
      );

      await act(async () => failCapture(new Error("Capture unavailable")));
      expect(cancels).toHaveBeenCalledTimes(1);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    } finally {
      warning.mockRestore();
      document.elementsFromPoint = originalHitTest;
    }
  });
});
