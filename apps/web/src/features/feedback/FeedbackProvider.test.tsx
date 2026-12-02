// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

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

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots) root.unmount();
  });
  mountedRoots.clear();
  document.body.replaceChildren();
  submitFeedbackMock.mockReset();
  captureScreenshotMock.mockReset();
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
    // Backdrop trigger hides while picking.
    expect(findButtonByText("Send feedback")).toBeNull();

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
    expect(findButtonByText("Send feedback")).not.toBeNull();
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

    // FeedbackDialog is open on top of the modal without a nested backdrop trigger.
    const dialogs = document.querySelectorAll('[role="dialog"]');
    expect(dialogs.length).toBe(2);
    expect(findButtonByText("Send feedback")).toBeNull();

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
});
