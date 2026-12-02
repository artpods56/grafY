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
  it("opens the picker from the modal trigger, portals it to body, and cancels on Escape without closing the modal", async () => {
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

    const trigger = findButtonByText("Send feedback");
    expect(trigger).not.toBeNull();

    await act(async () => {
      trigger?.click();
    });

    // Picker is mounted directly under document.body and the modal stays open.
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
    // The trigger stays in the dialog so the footer does not collapse, but it
    // is held out of the way while picking.
    const held = findButtonByText("Send feedback");
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.contains(held ?? null)).toBe(true);
    expect(held?.disabled).toBe(true);
    expect(held?.getAttribute("aria-hidden")).toBe("true");
    expect(held?.classList.contains("triggerHeld")).toBe(true);
    expect(held?.hasAttribute("data-feedback-ui")).toBe(true);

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
    const restored = findButtonByText("Send feedback");
    expect(restored?.disabled).toBe(false);
    expect(restored?.classList.contains("triggerHeld")).toBe(false);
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

    // FeedbackDialog is open on top of the modal without a nested trigger.
    // The modal's own trigger stays mounted, held, so its footer does not jump.
    const dialogs = [
      ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
    ];
    expect(dialogs.length).toBe(2);
    const feedbackDialog = dialogs.find((dialog) =>
      dialog.textContent?.includes("The people who run this Grafy"),
    );
    const settingsDialog = dialogs.find((dialog) =>
      dialog.querySelector('[data-testid="modal-button"]'),
    );
    expect(feedbackDialog).toBeDefined();
    expect(
      [...(feedbackDialog?.querySelectorAll("button") ?? [])].some(
        (button) => button.textContent?.trim() === "Send feedback",
      ),
    ).toBe(false);
    const held = findButtonByText("Send feedback");
    expect(settingsDialog?.contains(held ?? null)).toBe(true);
    expect(held?.disabled).toBe(true);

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
  });

  it("ignores Alt+Shift+F in an editable field and during IME composition", async () => {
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
      await act(async () => shortcut(field));
      expect(findButtonByText("Whole page")).toBeNull();
    }

    await act(async () => shortcut(window, { isComposing: true }));
    expect(findButtonByText("Whole page")).toBeNull();

    const modalButton = document.querySelector('[data-testid="modal-button"]');
    if (!modalButton) throw new Error("missing modal button");
    await act(async () => shortcut(modalButton));
    expect(findButtonByText("Whole page")).not.toBeNull();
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
});
