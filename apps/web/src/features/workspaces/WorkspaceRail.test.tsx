// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Workspace } from "@/lib/api";
import { WorkspaceRail } from "./WorkspaceRail";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { push, operator, help } = vi.hoisted(() => ({
  push: vi.fn(),
  operator: { is_operator: false },
  help: { onOpenReports: undefined as (() => void) | undefined },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces",
  useRouter: () => ({ push }),
}));
vi.mock("@/hooks/use-api", () => ({
  useMyWorkspaceInvitations: () => ({}),
  useOperatorStatus: () => ({ data: operator }),
}));
vi.mock("./WorkspaceSwitcher", () => ({ WorkspaceSwitcher: () => null }));
vi.mock("./HelpMenu", () => ({
  HelpMenu: (props: typeof help) => {
    help.onOpenReports = props.onOpenReports;
    return null;
  },
}));
vi.mock("./AccountMenu", () => ({ AccountMenu: () => null }));

const key = "grafy-workspace-rail-collapsed";
let root: ReturnType<typeof createRoot>;
function mountRail(workspaces: readonly Workspace[] = []) {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  React.act(() =>
    root.render(
      <WorkspaceRail
        workspaces={workspaces}
        session={{
          id: "session",
          user_id: "user",
          display_name: "Ada",
          email: "a@example.com",
          current: true,
          created_at: "",
          expires_at: "",
          last_used_at: null,
          revoked_at: null,
        }}
        onLogout={async () => {}}
      />,
    ),
  );
  const handle = container.querySelector<HTMLElement>('[role="separator"]')!;
  Object.assign(handle, {
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => false,
  });
  return handle;
}
afterEach(() => {
  React.act(() => root.unmount());
  document.body.replaceChildren();
  localStorage.removeItem(key);
  delete document.documentElement.dataset.railCollapsed;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  push.mockClear();
  operator.is_operator = false;
});

function workspace(slug: string, kind: Workspace["kind"]): Workspace {
  return {
    id: slug,
    slug,
    name: slug,
    kind,
    role: "owner",
    capabilities: [],
  };
}

it.each([
  {
    name: "the personal Workspace",
    workspaces: [workspace("team", "shared"), workspace("mine", "personal")],
    slug: "mine",
  },
  {
    name: "a shared Workspace when there is no personal one",
    workspaces: [workspace("team", "shared"), workspace("other", "shared")],
    slug: "team",
  },
])("opens feedback reports in $name", ({ workspaces, slug }) => {
  operator.is_operator = true;
  mountRail(workspaces);

  React.act(() => help.onOpenReports?.());

  expect(push).toHaveBeenCalledExactlyOnceWith(
    `/workspaces/${slug}/admin/feedback`,
  );
});

it("offers no feedback reports without a Workspace to open them in", () => {
  operator.is_operator = true;

  mountRail([]);

  expect(help.onOpenReports).toBeUndefined();
});

it("offers no feedback reports to a person who is not an operator", () => {
  mountRail([workspace("mine", "personal")]);

  expect(help.onOpenReports).toBeUndefined();
});

it.each(["pointercancel", "lostpointercapture", "Escape"])(
  "drops a rail preview without persisting it on %s",
  (reason) => {
    vi.useFakeTimers();
    const handle = mountRail();
    React.act(() => {
      handle.dispatchEvent(
        new PointerEvent("pointerdown", { clientX: 220, bubbles: true }),
      );
      handle.dispatchEvent(
        new PointerEvent("pointermove", { clientX: 80, bubbles: true }),
      );
      vi.advanceTimersToNextFrame();
    });
    const html = document.documentElement;
    expect(html.style.getPropertyValue("--grafy-rail-width")).toBe("80px");

    React.act(() => {
      if (reason === "Escape")
        window.dispatchEvent(new KeyboardEvent("keydown", { key: reason }));
      else handle.dispatchEvent(new PointerEvent(reason));
      handle.dispatchEvent(new PointerEvent("pointerup", { clientX: 80 }));
    });

    expect(html.style.getPropertyValue("--grafy-rail-width")).toBe("");
    expect(html.dataset.railCollapsed).toBe("false");
    expect(localStorage.getItem(key)).toBeNull();
  },
);

it("does not toggle a canceled stationary press", () => {
  const handle = mountRail();

  React.act(() => {
    handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    handle.dispatchEvent(new PointerEvent("pointercancel"));
  });

  expect(localStorage.getItem(key)).toBeNull();
});

it("snaps a drag on release", () => {
  const handle = mountRail();

  React.act(() => {
    handle.dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 220, bubbles: true }),
    );
    handle.dispatchEvent(new PointerEvent("pointerup", { clientX: 100 }));
  });

  expect(localStorage.getItem(key)).toBe("1");
});

it("keeps the handle in place until a single click toggles the rail", () => {
  vi.useFakeTimers();
  const handle = mountRail();

  React.act(() => {
    handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    handle.dispatchEvent(new PointerEvent("pointerup"));
  });

  expect(localStorage.getItem(key)).toBeNull();

  React.act(() => {
    vi.runOnlyPendingTimers();
  });

  expect(localStorage.getItem(key)).toBe("1");
});

it("cancels the pending toggle when a second click resets the rail", () => {
  vi.useFakeTimers();
  const handle = mountRail();

  React.act(() => {
    for (let click = 0; click < 2; click++) {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      handle.dispatchEvent(new PointerEvent("pointerup"));
    }
    vi.runOnlyPendingTimers();
  });

  expect(localStorage.getItem(key)).toBe("0");
});
