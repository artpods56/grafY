// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ActivityBar, type ActivityBarProps } from "./ActivityBar";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("@/features/feedback/FeedbackProvider", () => ({
  FEEDBACK_SHORTCUT: "Alt+Shift+F",
  useFeedback: () => null,
}));

vi.mock("@/components/theme", () => ({
  useTheme: () => ({
    preference: "system",
    setPreference: vi.fn(),
    cycleTheme: vi.fn(),
  }),
}));

const roots: Root[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function renderBar(overrides: Partial<ActivityBarProps> = {}) {
  const props: ActivityBarProps = {
    open: false,
    view: "files",
    onToggleView: vi.fn(),
    badgeState: { running: false },
    onShortcuts: vi.fn(),
    onOpenSettings: vi.fn(),
    invitationCount: 0,
    account: {
      name: "Ada",
      email: "ada@example.test",
      initials: "A",
      onLogout: vi.fn(),
    },
    ...overrides,
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => root.render(<ActivityBar {...props} />));
  return { container, props };
}

function item(container: HTMLElement, name: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${name}"]`,
  );
  if (!found) throw new Error(`No item ${name}`);
  return found;
}

describe("ActivityBar", () => {
  it("lists Data, Nodes, Graphs, Runs, then Help, Settings and Account", () => {
    const { container } = renderBar();
    const nav = container.querySelector('nav[aria-label="Project panels"]');
    expect(
      [...nav!.querySelectorAll("button")].map((button) =>
        button.getAttribute("aria-label"),
      ),
    ).toEqual([
      "Data",
      "Nodes",
      "Graphs",
      "Runs",
      "Help",
      "Settings",
      "Account menu",
    ]);
    expect(item(container, "Nodes").getAttribute("aria-keyshortcuts")).toBe(
      "Alt+2",
    );
    expect(item(container, "Graphs").getAttribute("aria-keyshortcuts")).toBe(
      "Alt+3",
    );
  });

  it("toggles a view and marks the open one", () => {
    const { container, props } = renderBar({ open: true, view: "steps" });

    expect(item(container, "Graphs").getAttribute("aria-pressed")).toBe("true");
    expect(item(container, "Graphs").getAttribute("aria-controls")).toBe(
      "grafy-side-panel",
    );
    expect(item(container, "Data").getAttribute("aria-pressed")).toBe("false");

    React.act(() => item(container, "Runs").click());
    expect(props.onToggleView).toHaveBeenCalledWith("runs");
  });

  it("reads the Runs badge from its panel module", () => {
    const idle = renderBar();
    expect(item(idle.container, "Runs").childElementCount).toBe(2);

    const busy = renderBar({ badgeState: { running: true } });
    expect(item(busy.container, "Runs").childElementCount).toBe(3);
    expect(item(busy.container, "Data").childElementCount).toBe(2);
  });

  it("opens Settings", () => {
    const { container, props } = renderBar({ invitationCount: 2 });
    React.act(() => item(container, "Settings").click());
    expect(props.onOpenSettings).toHaveBeenCalledOnce();
    const hint = item(container, "Settings").getAttribute("aria-describedby")!;
    expect(document.getElementById(hint)?.textContent).toBe("2 invitations");
    expect(item(container, "Settings").textContent).toContain("2");
  });

  it("offers no panels on a Workspace page, only Help, Settings and Account", () => {
    const { container } = renderBar({ views: [] });
    const nav = container.querySelector('nav[aria-label="Project panels"]');
    expect(
      [...nav!.querySelectorAll("button")].map((button) =>
        button.getAttribute("aria-label"),
      ),
    ).toEqual(["Help", "Settings", "Account menu"]);
  });
});
