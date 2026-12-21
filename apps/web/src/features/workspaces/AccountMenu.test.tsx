// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountMenu } from "./AccountMenu";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const theme = vi.hoisted(() => ({
  preference: "system" as const,
  setPreference: vi.fn(),
  cycleTheme: vi.fn(),
}));

vi.mock("@/components/theme", () => ({ useTheme: () => theme }));

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  theme.setPreference.mockReset();
});

async function openAccount(onLogout = vi.fn()) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(
      <AccountMenu
        trigger={<button type="button" aria-label="Account" />}
        name="Ada Lovelace"
        email="ada@example.test"
        onLogout={onLogout}
      />,
    ),
  );
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Account"]')!
      .click(),
  );
  return onLogout;
}

describe("AccountMenu", () => {
  it("names who is signed in and offers the three themes", async () => {
    await openAccount();

    expect(document.body.textContent).toContain("Ada Lovelace");
    expect(document.body.textContent).toContain("ada@example.test");
    const themes = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ];
    expect(themes.map((row) => row.textContent)).toEqual([
      "Light",
      "Dark",
      "System",
    ]);

    await act(async () => themes[1]!.click());
    expect(theme.setPreference).toHaveBeenCalledWith("dark");
  });

  it("logs out", async () => {
    const onLogout = await openAccount();
    const logout = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((row) => row.textContent === "Sign out");

    await act(async () => logout!.click());
    expect(onLogout).toHaveBeenCalledOnce();
  });
});
