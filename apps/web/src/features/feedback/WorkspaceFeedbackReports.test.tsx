// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Workspace } from "@/lib/api";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const workspace: Workspace = {
  id: "workspace-1",
  name: "Atlas",
  slug: "atlas",
  kind: "shared",
  role: "owner",
  capabilities: [],
};

vi.mock("@/features/workspaces/WorkspaceLayout", () => ({
  useWorkspaceContext: () => ({ workspace }),
}));

vi.mock("@/features/feedback/FeedbackInbox", () => ({
  FeedbackInbox: () =>
    React.createElement("section", { "data-feedback-inbox": true }),
}));

import { WorkspaceFeedbackReports } from "./WorkspaceFeedbackReports";

const mountedRoots = new Set<Root>();

afterEach(() => {
  for (const root of mountedRoots) {
    act(() => root.unmount());
  }
  mountedRoots.clear();
  document.body.replaceChildren();
  document.title = "";
});

async function render() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.add(root);
  await act(async () => root.render(<WorkspaceFeedbackReports />));
  return container;
}

describe("WorkspaceFeedbackReports", () => {
  it("shows the inbox under the page header, in the Workspace frame", async () => {
    const container = await render();
    expect(container.querySelector("h1")?.textContent).toBe("Feedback reports");
    expect(container.textContent).toContain("Operators");
    expect(container.querySelector("[data-feedback-inbox]")).not.toBeNull();
  });

  it("titles the tab after the page, not the Workspace's Projects", async () => {
    await render();
    expect(document.title).toBe("Feedback reports — Atlas");
  });
});
