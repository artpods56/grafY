// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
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
  graphs: [{ id: "main", name: "Main" }],
  nodes: [{ id: "a", graph_id: "main" }],
};
const oldDoc = {
  graphs: [{ id: "main", name: "Main" }],
  nodes: [
    { id: "a", graph_id: "main" },
    { id: "b", graph_id: "main" },
    { id: "c", graph_id: null },
  ],
};
const head = {
  checkpoint_revision: 3,
  checkpoint_sequence: 9,
  collaboration_sequence: 9,
  room_epoch: "epoch-1",
  document: nowDoc,
} as never;

let root: Root;

afterEach(() => {
  act(() => root.unmount());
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

async function openHistory(canRestore = true) {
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
  root = createRoot(container);
  await act(async () =>
    root.render(
      <SWRConfig
        value={{ provider: () => new Map(), shouldRetryOnError: false }}
      >
        <VersionHistoryDialog
          open
          onOpenChange={() => undefined}
          workspaceId="ws"
          projectId="p"
          projectName="Census"
          head={head}
          canRestore={canRestore}
          runActive={false}
          onRestored={onRestored}
        />
      </SWRConfig>,
    ),
  );
  return onRestored;
}

it("retries a failed selection without offering restore until the detail loads", async () => {
  api.getProjectCheckpoint.mockRejectedValueOnce(new Error("offline"));
  await openHistory();

  await act(async () =>
    document.querySelector<HTMLButtonElement>('[data-version="2"]')!.click(),
  );

  expect(document.body.textContent).toContain("Couldn’t load this version.");
  expect(document.body.textContent).not.toContain("Restore this version");
  expect(document.body.textContent).not.toContain("Loading versions");

  await act(async () => button("Try again").click());

  expect(api.getProjectCheckpoint).toHaveBeenLastCalledWith("ws", "p", 2);
  expect(document.body.textContent).toContain("1 graph · 3 steps");
});

it("reports a download failure without suggesting a restore", async () => {
  api.exportProject.mockRejectedValueOnce(new Error("offline"));
  await openHistory(false);
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[data-version="2"]')!.click(),
  );
  expect(document.body.textContent).toContain(
    "You can view and download this version.",
  );

  await act(async () => button("Download this version").click());

  expect(document.body.textContent).toContain(
    "Couldn’t download this version.",
  );
  expect(document.body.textContent).not.toContain("restored");
});

it("reports a download failure after reselecting the same revision", async () => {
  const download = Promise.withResolvers<never>();
  api.exportProject.mockReturnValueOnce(download.promise);
  await openHistory(false);
  const revision =
    document.querySelector<HTMLButtonElement>('[data-version="2"]')!;
  await act(async () => revision.click());
  await act(async () => button("Download this version").click());

  await act(async () => revision.click());
  await act(async () => download.reject(new Error("offline")));

  expect(api.exportProject).toHaveBeenCalledExactlyOnceWith("ws", "p", {
    revision: 2,
  });
  expect(document.body.textContent).toContain(
    "Couldn’t download this version.",
  );
});

it("ignores a download failure after a different revision is selected", async () => {
  const download = Promise.withResolvers<never>();
  api.exportProject.mockReturnValueOnce(download.promise);
  await openHistory(false);
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[data-version="2"]')!.click(),
  );
  await act(async () => button("Download this version").click());
  expect(api.exportProject).toHaveBeenCalledWith("ws", "p", { revision: 2 });
  api.getProjectCheckpoint.mockResolvedValueOnce({
    revision: 3,
    name: "P",
    created_at: new Date().toISOString(),
    document: nowDoc,
  });
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[data-version="3"]')!.click(),
  );

  await act(async () => download.reject(new Error("offline")));

  expect(document.body.textContent).toContain("1 graph · 1 step");
  expect(document.body.textContent).not.toContain(
    "Couldn’t download this version.",
  );
});

it.each(["download", "reselect", "switch"])(
  "reports a restore refusal after a %s during the restore",
  async (action) => {
    const restore = Promise.withResolvers<never>();
    const download = Promise.withResolvers<never>();
    const onRestored = await openHistory();
    api.restoreProjectCheckpoint.mockReturnValueOnce(restore.promise);
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[data-version="2"]')!.click(),
    );
    await act(async () => button("Restore this version").click());
    const confirm = [...document.querySelectorAll("button")].filter((element) =>
      element.textContent?.includes("Restore this version"),
    );
    await act(async () => confirm.at(-1)!.click());
    expect(api.restoreProjectCheckpoint).toHaveBeenCalledOnce();

    if (action === "download") {
      api.exportProject.mockReturnValueOnce(download.promise);
      await act(async () => button("Download this version").click());
      expect(api.exportProject).toHaveBeenCalledWith("ws", "p", {
        revision: 2,
      });
    } else {
      const revision = action === "reselect" ? 2 : 3;
      await act(async () =>
        document
          .querySelector<HTMLButtonElement>(`[data-version="${revision}"]`)!
          .click(),
      );
    }
    await act(async () => restore.reject(new Error("refused")));

    expect(document.body.textContent).toContain(
      "The version couldn't be restored.",
    );
    expect(onRestored).not.toHaveBeenCalled();

    if (action === "download") {
      await act(async () => download.reject(new Error("offline")));

      expect(document.body.textContent).toContain(
        "Couldn’t download this version.",
      );
      expect(document.body.textContent).toContain(
        "The version couldn't be restored.",
      );
    }
  },
);

it("lists versions with Current, shows the diff, and restores after confirming", async () => {
  const onRestored = await openHistory();
  expect(document.body.textContent).toContain("Today");
  expect(document.body.textContent).toContain("Current");

  const entries = [
    ...document.querySelectorAll<HTMLButtonElement>("button[data-version]"),
  ];
  await act(async () => entries[1]?.click());
  expect(document.body.textContent).toContain("1 graph · 3 steps");
  expect(document.body.textContent).toContain(
    "Compared with now: 2 steps added",
  );

  await act(async () => button("Restore this version").click());
  expect(document.body.textContent).toContain(
    "The current version is saved first",
  );
  const confirm = [...document.querySelectorAll("button")].filter((element) =>
    element.textContent?.includes("Restore this version"),
  );
  await act(async () => confirm[confirm.length - 1]?.click());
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
  root = createRoot(container);
  await act(async () =>
    root.render(
      <SWRConfig
        value={{ provider: () => new Map(), shouldRetryOnError: false }}
      >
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
  expect(document.body.textContent).toContain("No earlier versions yet.");
});
