// @vitest-environment jsdom

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/atlas/library",
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

import { AppTabBar } from "./AppTabBar";

it("links Projects and Library and marks the current page", () => {
  const html = renderToStaticMarkup(<AppTabBar workspaceSlug="atlas" />);
  const container = document.createElement("div");
  container.innerHTML = html;
  const links = [...container.querySelectorAll("a")];
  expect(links.map((link) => link.textContent)).toEqual([
    "Projects",
    "Library",
  ]);
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/workspaces/atlas/projects",
    "/workspaces/atlas/library",
  ]);
  expect(links[1]?.getAttribute("aria-current")).toBe("page");
  expect(links[0]?.hasAttribute("aria-current")).toBe(false);
  expect(container.querySelector("nav")?.getAttribute("aria-label")).toBe(
    "Workspace pages",
  );
});
