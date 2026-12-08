// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import {
  isShortcutBlockedTarget,
  workspaceCommandForKey,
  type WorkspaceKeyEvent,
} from "./workspace-commands";

function press(overrides: Partial<WorkspaceKeyEvent> = {}): WorkspaceKeyEvent {
  return {
    key: ",",
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    target: document.body,
    ...overrides,
  };
}

describe("workspace commands", () => {
  it("toggles Settings on ⌘, and Ctrl+,", () => {
    expect(workspaceCommandForKey(press())).toBe("settings.toggle");
    expect(
      workspaceCommandForKey(press({ metaKey: false, ctrlKey: true })),
    ).toBe("settings.toggle");
  });

  it("ignores other keys, modifiers and repeats", () => {
    expect(workspaceCommandForKey(press({ key: "." }))).toBeNull();
    expect(workspaceCommandForKey(press({ metaKey: false }))).toBeNull();
    expect(workspaceCommandForKey(press({ shiftKey: true }))).toBeNull();
    expect(workspaceCommandForKey(press({ repeat: true }))).toBeNull();
  });

  it("stays out of fields and other dialogs, but works inside Settings", () => {
    document.body.innerHTML = `
      <input id="field" />
      <div role="dialog"><button id="other">x</button></div>
      <div role="dialog" data-settings-overlay><button id="own">x</button></div>
    `;
    const field = document.getElementById("field");
    const other = document.getElementById("other");
    const own = document.getElementById("own");
    expect(isShortcutBlockedTarget(field)).toBe(true);
    expect(workspaceCommandForKey(press({ target: other }))).toBeNull();
    expect(workspaceCommandForKey(press({ target: own }))).toBe(
      "settings.toggle",
    );
  });
});
