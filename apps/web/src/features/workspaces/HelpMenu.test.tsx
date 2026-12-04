// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HelpMenu } from "./HelpMenu";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const feedback = vi.hoisted(() => ({
  canStart: true,
  start: vi.fn(),
  setWorkspaceId: vi.fn(),
}));

vi.mock("@/features/feedback/FeedbackProvider", () => ({
  FEEDBACK_SHORTCUT: "Alt+Shift+F",
  useFeedback: () => feedback,
}));

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  feedback.start.mockReset();
});

async function openHelp(props: Partial<React.ComponentProps<typeof HelpMenu>>) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(
      <HelpMenu
        trigger={<button type="button" aria-label="Help" />}
        {...props}
      />,
    ),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Help"]')!.click(),
  );
}

function item(text: string): HTMLElement {
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((candidate) => candidate.textContent?.includes(text));
  if (!found) throw new Error(`No menu item ${text}`);
  return found;
}

describe("HelpMenu", () => {
  it("lists shortcuts and feedback, and starts feedback", async () => {
    const onShortcuts = vi.fn();
    await openHelp({ onShortcuts });

    await act(async () => item("Keyboard shortcuts").click());
    expect(onShortcuts).toHaveBeenCalledOnce();

    await openHelp({});
    await act(async () => item("Send feedback").click());
    expect(feedback.start).toHaveBeenCalledOnce();
  });

  it("shows Feedback reports only when given, and the frame's extra items", async () => {
    const canvasLab = vi.fn();
    await openHelp({
      extraItems: [
        { id: "lab", label: "Canvas lab", icon: null, onSelect: canvasLab },
      ],
    });

    expect(document.body.textContent).not.toContain("Feedback reports");
    await act(async () => item("Canvas lab").click());
    expect(canvasLab).toHaveBeenCalledOnce();
  });
});
