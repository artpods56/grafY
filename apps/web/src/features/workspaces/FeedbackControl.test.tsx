// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FeedbackControl } from "./FeedbackControl";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const feedback = vi.hoisted(() => ({
  canStart: true,
  start: vi.fn(),
  setWorkspaceId: vi.fn(),
  registered: [] as (string | null)[],
}));

vi.mock("@/features/feedback/FeedbackProvider", () => ({
  FEEDBACK_SHORTCUT: "Alt+Shift+F",
  useFeedback: () => feedback,
  useFeedbackWorkspace: (id: string | null) => feedback.registered.push(id),
}));

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  feedback.start.mockReset();
  feedback.registered = [];
});

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<FeedbackControl workspaceId="ws-1" />));
}

function raisedButton(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>(
    'button[aria-label="Send feedback"]',
  );
}

describe("FeedbackControl", () => {
  it("draws nothing while no modal is open, and registers the Workspace", async () => {
    await mount();
    expect(raisedButton()).toBeNull();
    expect(feedback.registered).toContain("ws-1");
  });

  it("draws the above-modal button while a dialog backdrop is open", async () => {
    await mount();
    const backdrop = document.createElement("div");
    backdrop.className = "grafy-dialog-backdrop";
    await act(async () => {
      backdrop.setAttribute("data-open", "");
      document.body.append(backdrop);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const button = raisedButton();
    expect(button).not.toBeNull();
    expect(button?.hasAttribute("data-feedback-ui")).toBe(false);
    expect(button?.tabIndex).toBe(-1);

    await act(async () => button!.click());
    expect(feedback.start).toHaveBeenCalledOnce();
  });
});
