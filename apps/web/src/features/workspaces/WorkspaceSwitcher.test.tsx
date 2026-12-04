// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import type { Workspace } from "@/lib/api";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

const workspaces: Workspace[] = [
  {
    id: "me",
    name: "Personal workspace",
    slug: "me",
    kind: "personal",
    role: "owner",
    capabilities: [],
  },
  {
    id: "team",
    name: "Atlas",
    slug: "atlas",
    kind: "shared",
    role: "editor",
    capabilities: [],
  },
];

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
});

async function clickMenuItem(text: string) {
  const item = [
    ...document.querySelectorAll<HTMLElement>("[role^='menuitem']"),
  ].find((element) => element.textContent?.includes(text));
  if (!item) throw new Error(`No menu item ${text}`);
  await act(async () => item.click());
}

it("lists Personal and the teams, goes to a workspace's Projects, and opens Teams…", async () => {
  const onOpenSettings = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <WorkspaceSwitcher
        workspaces={workspaces}
        selected={workspaces[0]}
        onOpenSettings={onOpenSettings}
      />,
    ),
  );
  const trigger = container.querySelector<HTMLElement>(
    "[aria-label='Switch workspace']",
  );
  expect(trigger?.textContent).toContain("Personal");

  await act(async () => trigger?.click());
  await clickMenuItem("Atlas");
  expect(push).toHaveBeenCalledWith("/workspaces/atlas/projects");

  await act(async () => trigger?.click());
  await clickMenuItem("Teams…");
  expect(onOpenSettings).toHaveBeenCalledWith("teams");
  await act(async () => root.unmount());
});
