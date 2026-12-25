// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import {
  commandForChord,
  formatShortcut,
  isSettingsOverlayTarget,
  isShortcutTarget,
  type KeyChord,
} from "./keymap";

function chord(key: string, extra: Partial<KeyChord> = {}): KeyChord {
  return {
    key,
    code: extra.code ?? "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...extra,
  };
}

describe("commandForChord", () => {
  it("picks the Hand tool with H and the Select tool with V, without modifiers", () => {
    expect(commandForChord(chord("h"), true)).toBe("canvas.handTool");
    expect(commandForChord(chord("v"), false)).toBe("canvas.selectTool");
    expect(commandForChord(chord("v", { metaKey: true }), true)).toBe(null);
  });

  it("maps the run shortcuts: ⌘↵, ⇧⌘↵ and ⌘.", () => {
    expect(commandForChord(chord("Enter", { metaKey: true }), true)).toBe(
      "run.outOfDate",
    );
    expect(
      commandForChord(chord("Enter", { metaKey: true, shiftKey: true }), true),
    ).toBe("run.selected");
    expect(commandForChord(chord(".", { ctrlKey: true }), false)).toBe(
      "run.stop",
    );
    expect(formatShortcut({ key: "Enter", mod: true }, true)).toBe("⌘↵");
    expect(formatShortcut({ key: "Enter", mod: true }, false)).toBe(
      "Ctrl+Enter",
    );
  });

  it("maps the §15.2 keys to their commands", () => {
    expect(commandForChord(chord("a"), true)).toBe("canvas.addStep");
    expect(commandForChord(chord("A", { shiftKey: true }), true)).toBe(
      "canvas.addNextStep",
    );
    expect(commandForChord(chord("u"), true)).toBe("canvas.addFiles");
    expect(commandForChord(chord("n"), true)).toBe("canvas.addNote");
    expect(commandForChord(chord("c"), true)).toBe("canvas.connect");
    expect(commandForChord(chord("g"), true)).toBe("canvas.group");
    expect(commandForChord(chord("G", { shiftKey: true }), true)).toBe(
      "canvas.ungroup",
    );
    expect(commandForChord(chord("T", { shiftKey: true }), true)).toBe(
      "canvas.tidyUp",
    );
    expect(commandForChord(chord("d", { metaKey: true }), true)).toBe(
      "canvas.duplicate",
    );
    expect(commandForChord(chord("a", { metaKey: true }), true)).toBe(
      "canvas.selectAll",
    );
    expect(commandForChord(chord("+", { shiftKey: true }), true)).toBe(
      "canvas.zoomIn",
    );
    expect(commandForChord(chord("="), true)).toBe("canvas.zoomIn");
    expect(commandForChord(chord("-"), true)).toBe("canvas.zoomOut");
    expect(commandForChord(chord("?", { shiftKey: true }), true)).toBe(
      "app.help.shortcuts",
    );
    expect(commandForChord(chord(",", { metaKey: true }), true)).toBe(
      "app.settings",
    );
    expect(commandForChord(chord(",", { ctrlKey: true }), false)).toBe(
      "app.settings",
    );
    expect(commandForChord(chord(","), true)).toBeNull();
  });

  it("reads Shift digits and Alt chords by physical key", () => {
    expect(
      commandForChord(chord(")", { code: "Digit0", shiftKey: true }), true),
    ).toBe("canvas.zoomReset");
    expect(
      commandForChord(chord("!", { code: "Digit1", shiftKey: true }), true),
    ).toBe("canvas.fit");
    expect(
      commandForChord(chord("@", { code: "Digit2", shiftKey: true }), true),
    ).toBe("canvas.show");
    // macOS Option+C types "ç": the code still says C.
    expect(
      commandForChord(
        chord("ç", { code: "KeyC", metaKey: true, altKey: true }),
        true,
      ),
    ).toBe("step.copySettings");
    expect(
      commandForChord(
        chord("√", { code: "KeyV", metaKey: true, altKey: true }),
        true,
      ),
    ).toBe("step.pasteSettings");
  });

  it("reads ⌘ as Ctrl off macOS", () => {
    expect(commandForChord(chord("d", { ctrlKey: true }), false)).toBe(
      "canvas.duplicate",
    );
    expect(commandForChord(chord("d", { metaKey: true }), false)).toBeNull();
    expect(commandForChord(chord("d", { ctrlKey: true }), true)).toBeNull();
  });

  it("maps ⌘S to project.save", () => {
    expect(commandForChord(chord("s", { metaKey: true }), true)).toBe(
      "project.save",
    );
    expect(commandForChord(chord("s", { ctrlKey: true }), false)).toBe(
      "project.save",
    );
    expect(commandForChord(chord("s"), true)).toBeNull();
    expect(formatShortcut({ key: "s", mod: true }, true)).toBe("⌘S");
    expect(formatShortcut({ key: "s", mod: true }, false)).toBe("Ctrl+S");
  });

  it("leaves the canvas's own keys alone", () => {
    expect(commandForChord(chord("Delete"), true)).toBeNull();
    expect(commandForChord(chord("Backspace"), true)).toBeNull();
    expect(commandForChord(chord("Escape"), true)).toBeNull();
    expect(commandForChord(chord("f"), true)).toBeNull();
  });
});

describe("isShortcutTarget", () => {
  it("never claims a key in a text field, an editable region or a dialog", () => {
    document.body.innerHTML = `
      <div id="canvas" tabindex="0"></div>
      <textarea id="text"></textarea>
      <input id="input" />
      <div contenteditable="true" id="editable"></div>
      <div role="dialog"><button id="in-dialog">OK</button></div>
      <div role="menu"><div id="in-menu" tabindex="0"></div></div>`;
    const el = (id: string) => document.getElementById(id);
    expect(isShortcutTarget(el("canvas"))).toBe(true);
    expect(isShortcutTarget(document.body)).toBe(true);
    // ⌘A inside a card's text box selects its text (e2e pin 22).
    expect(isShortcutTarget(el("text"))).toBe(false);
    expect(isShortcutTarget(el("input"))).toBe(false);
    expect(isShortcutTarget(el("in-dialog"))).toBe(false);
    expect(isShortcutTarget(el("in-menu"))).toBe(false);
    const editable = el("editable");
    // jsdom does not compute isContentEditable; the selector covers it.
    expect(isShortcutTarget(editable)).toBe(false);
  });
});

describe("formatShortcut", () => {
  it("writes ⌘ chords on macOS and Ctrl+ elsewhere", () => {
    expect(formatShortcut({ key: "d", mod: true }, true)).toBe("⌘D");
    expect(formatShortcut({ key: "d", mod: true }, false)).toBe("Ctrl+D");
    expect(formatShortcut({ code: "KeyC", mod: true, alt: true }, true)).toBe(
      "⌘⌥C",
    );
    expect(formatShortcut({ code: "Digit0", shift: true }, false)).toBe(
      "Shift+0",
    );
    expect(formatShortcut({ key: "-" }, true)).toBe("−");
    expect(formatShortcut({ key: "Delete" }, false)).toBe("Delete");
  });
});

describe("isSettingsOverlayTarget", () => {
  it("claims a key inside the Settings overlay, but not in its fields", () => {
    document.body.innerHTML = `
      <div role="dialog" data-settings-overlay>
        <button id="nav">Keys</button>
        <input id="field" />
      </div>
      <div role="dialog"><button id="other">OK</button></div>`;
    const el = (id: string) => document.getElementById(id);
    expect(isSettingsOverlayTarget(el("nav"))).toBe(true);
    expect(isSettingsOverlayTarget(el("field"))).toBe(false);
    expect(isSettingsOverlayTarget(el("other"))).toBe(false);
    expect(isSettingsOverlayTarget(document.body)).toBe(false);
  });
});
