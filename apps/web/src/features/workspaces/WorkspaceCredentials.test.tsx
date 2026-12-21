// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Credential } from "@/lib/api";
import { WorkspaceCredentials } from "./WorkspaceCredentials";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const list = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-api", () => ({ useNodeRegistry: () => ({}) }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  listCredentials: list,
  deleteCredential: vi.fn(async () => undefined),
}));
const key: Credential = {
  id: "team-key",
  label: "Team key",
  key_hint: "••••abcd",
  provider_kind: "mistral",
  usable: true,
  supports_verification: true,
  verification_status: "valid",
  verification_message: null,
  verification_hint: null,
  verified_at: null,
  created_at: "2026-09-01T10:00:00Z",
  updated_at: "2026-09-01T10:00:00Z",
};
let root: ReturnType<typeof createRoot>;
let n = 0;
async function mount(rows: Credential[]) {
  list.mockResolvedValue(rows);
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await React.act(async () =>
    root.render(
      <WorkspaceCredentials workspaceId={String(++n)} canManage canView />,
    ),
  );
}
afterEach(() => {
  React.act(() => root.unmount());
  document.body.replaceChildren();
});

it.each(["Edit", "Delete"])(
  "returns focus to %s after canceling",
  async (action) => {
    await mount([key]);
    const selector = `[aria-label="${action} Team key"]`;

    React.act(() =>
      document.querySelector<HTMLButtonElement>(selector)!.click(),
    );

    const cancel = Array.from(document.querySelectorAll("button")).find(
      (el) => el.textContent === "Cancel",
    )!;
    expect(document.activeElement).toBe(
      action === "Edit"
        ? document.querySelector('input[name="label"]')
        : cancel,
    );

    React.act(() => cancel.click());

    expect(document.activeElement).toBe(document.querySelector(selector));
  },
);

it("focuses the next credential when deleting the first", async () => {
  const next = { ...key, id: "second", label: "Second" };
  await mount([key, next]);
  React.act(() =>
    document
      .querySelector<HTMLButtonElement>('[aria-label="Delete Team key"]')!
      .click(),
  );
  list.mockResolvedValue([next]);
  const confirm = Array.from(document.querySelectorAll("button")).find(
    (el) => el.textContent === "Confirm delete",
  )!;

  await React.act(async () => confirm.click());

  expect(document.activeElement).toBe(
    document.querySelector('[data-credential-row="second"]'),
  );
});

it("explains why an unavailable key cannot be verified", async () => {
  await mount([{ ...key, usable: false }]);

  const action = document.querySelector<HTMLButtonElement>(
    '[aria-label="Re-verify Team key"]',
  )!;

  expect(action.disabled).toBe(true);
  expect(
    document.getElementById(action.getAttribute("aria-describedby")!)
      ?.textContent,
  ).toBe("This key is unavailable");
});
