// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { SettingsNav } from "./SettingsNav";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => document.body.replaceChildren());

async function render(
  props: Partial<React.ComponentProps<typeof SettingsNav>>,
) {
  const onSelect = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <SettingsNav
        sections={["general", "invitations", "keys"]}
        active="keys"
        invitationCount={2}
        onSelect={onSelect}
        {...props}
      />,
    ),
  );
  return { container, root, onSelect };
}

it("marks the open section and counts invitations", async () => {
  const { container, root } = await render({});
  expect(container.querySelector("[aria-current='page']")?.textContent).toBe(
    "API keys",
  );
  expect(
    container.querySelector("[aria-label='2 invitations']")?.textContent,
  ).toBe("(2)");
  await act(async () => root.unmount());
});

it("moves with the arrow keys and selects on click", async () => {
  const { container, root, onSelect } = await render({});
  const buttons = [...container.querySelectorAll("button")];
  buttons[0]!.focus();
  await act(async () =>
    buttons[0]!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    ),
  );
  expect(document.activeElement).toBe(buttons[1]);
  await act(async () =>
    buttons[1]!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    ),
  );
  expect(document.activeElement).toBe(buttons[0]);
  await act(async () => buttons[2]!.click());
  expect(onSelect).toHaveBeenCalledWith("keys");
  await act(async () => root.unmount());
});
