// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({
  listProjectCheckpoints: vi.fn(),
  getProjectCheckpoint: vi.fn(),
  getCollaborativeHead: vi.fn(),
  checkpointProject: vi.fn(),
  restoreProjectCheckpoint: vi.fn(),
  exportProject: vi.fn(),
}));
vi.mock("@/lib/api/projects", () => api);

import { VersionHistoryDialog } from "./VersionHistoryDialog";

const nowDoc = {
  graphs: [{ id: "main", name: "Main", document: { nodes: [{ id: "a" }] } }],
};
const oldDoc = {
  graphs: [
    {
      id: "main",
      name: "Main",
      document: { nodes: [{ id: "a" }, { id: "b" }, { id: "c" }] },
    },
  ],
};
const head = {
  checkpoint_revision: 3,
  checkpoint_sequence: 9,
  collaboration_sequence: 9,
  room_epoch: "epoch-1",
  document: nowDoc,
} as never;

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
});

function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((element) =>
    element.textContent?.includes(text),
  );
  if (!found) throw new Error(`No button ${text}`);
  return found;
}

async function flush() {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

it("lists versions with Current, shows the diff, and restores after confirming", async () => {
  api.listProjectCheckpoints.mockResolvedValue({
    checkpoints: [
      { revision: 3, name: "P", created_at: new Date().toISOString() },
      { revision: 2, name: "P", created_at: new Date().toISOString() },
    ],
  });
  api.getProjectCheckpoint.mockResolvedValue({
    revision: 2,
    name: "P",
    created_at: new Date().toISOString(),
    document: oldDoc,
  });
  api.getCollaborativeHead.mockResolvedValue(head);
  api.restoreProjectCheckpoint.mockResolvedValue({ checkpoint_revision: 4 });
  const onRestored = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () =>
    createRoot(container).render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <VersionHistoryDialog
          open
          onOpenChange={() => undefined}
          workspaceId="ws"
          projectId="p"
          projectName="Census"
          head={head}
          canRestore
          runActive={false}
          onRestored={onRestored}
        />
      </SWRConfig>,
    ),
  );
  await flush();
  expect(document.body.textContent).toContain("Today");
  expect(document.body.textContent).toContain("Current");

  const entries = [
    ...document.querySelectorAll<HTMLButtonElement>("button[data-version]"),
  ];
  await act(async () => entries[1]?.click());
  await flush();
  expect(document.body.textContent).toContain("1 graph · 3 steps");
  expect(document.body.textContent).toContain(
    "Compared with now: 2 steps added",
  );

  await act(async () => button("Restore this version").click());
  await flush();
  expect(document.body.textContent).toContain(
    "The current version is saved first",
  );
  const confirm = [...document.querySelectorAll("button")].filter((element) =>
    element.textContent?.includes("Restore this version"),
  );
  await act(async () => confirm[confirm.length - 1]?.click());
  await flush();
  expect(api.checkpointProject).not.toHaveBeenCalled();
  expect(api.restoreProjectCheckpoint).toHaveBeenCalledWith("ws", "p", 2, {
    expected_room_epoch: "epoch-1",
    expected_sequence: 9,
  });
  expect(onRestored).toHaveBeenCalled();
});

it("says there are no earlier versions yet", async () => {
  api.listProjectCheckpoints.mockResolvedValue({ checkpoints: [] });
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () =>
    createRoot(container).render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <VersionHistoryDialog
          open
          onOpenChange={() => undefined}
          workspaceId="ws"
          projectId="p"
          projectName="Census"
          head={head}
          canRestore={false}
          runActive={false}
          onRestored={() => undefined}
        />
      </SWRConfig>,
    ),
  );
  await flush();
  expect(document.body.textContent).toContain("No earlier versions yet.");
});
