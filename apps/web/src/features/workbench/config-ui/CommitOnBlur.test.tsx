// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CommitOnBlur, ConfigDraftTrackerContext } from "./CommitOnBlur";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function mount(onChange: (value: unknown) => void) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  React.act(() => {
    root.render(
      <CommitOnBlur value="a" onChange={onChange}>
        {(value, change) => (
          <>
            <input
              value={String(value)}
              onChange={(event) => change(event.currentTarget.value)}
            />
            <button type="button" onClick={() => change("picked")}>
              pick
            </button>
          </>
        )}
      </CommitOnBlur>,
    );
  });
  const input = host.querySelector("input")!;
  const button = host.querySelector("button")!;
  return { host, root, input, button };
}

function type(input: HTMLInputElement, text: string) {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!;
  React.act(() => {
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("CommitOnBlur", () => {
  it("holds keystrokes while the text box has focus and commits once on blur", () => {
    const onChange = vi.fn();
    const { input } = mount(onChange);
    input.focus();
    type(input, "ab");
    type(input, "abc");
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("abc");
    React.act(() => input.blur());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("abc");
  });

  it("commits on Enter in a single-line input", () => {
    const onChange = vi.fn();
    const { input } = mount(onChange);
    input.focus();
    type(input, "ab");
    React.act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onChange).toHaveBeenCalledWith("ab");
  });

  it("commits a change that does not come from typing at once", () => {
    const onChange = vi.fn();
    const { button } = mount(onChange);
    React.act(() => button.click());
    expect(onChange).toHaveBeenCalledWith("picked");
  });

  it("saves a held edit when the field unmounts mid-edit", () => {
    const onChange = vi.fn();
    const { input, root } = mount(onChange);
    input.focus();
    type(input, "abc");
    React.act(() => root.unmount());
    roots.splice(roots.indexOf(root), 1);
    expect(onChange).toHaveBeenCalledWith("abc");
  });

  it("reports dirty=true while typing and dirty=false on blur to the outer tracker", () => {
    const reportDraft = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    React.act(() => {
      root.render(
        <ConfigDraftTrackerContext.Provider value={reportDraft}>
          <CommitOnBlur value="a" onChange={() => {}}>
            {(value, change) => (
              <input
                value={String(value)}
                onChange={(event) => change(event.currentTarget.value)}
              />
            )}
          </CommitOnBlur>
        </ConfigDraftTrackerContext.Provider>,
      );
    });
    const input = host.querySelector("input")!;

    input.focus();
    type(input, "ab");
    expect(reportDraft).toHaveBeenCalledWith(expect.any(String), true);

    React.act(() => input.blur());
    expect(reportDraft).toHaveBeenLastCalledWith(expect.any(String), false);
  });

  it("reports dirty=false on unmount to the outer tracker", () => {
    const reportDraft = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    React.act(() => {
      root.render(
        <ConfigDraftTrackerContext.Provider value={reportDraft}>
          <CommitOnBlur value="a" onChange={() => {}}>
            {(value, change) => (
              <input
                value={String(value)}
                onChange={(event) => change(event.currentTarget.value)}
              />
            )}
          </CommitOnBlur>
        </ConfigDraftTrackerContext.Provider>,
      );
    });
    const input = host.querySelector("input")!;

    input.focus();
    type(input, "ab");
    expect(reportDraft).toHaveBeenCalledWith(expect.any(String), true);

    React.act(() => root.unmount());
    roots.splice(roots.indexOf(root), 1);
    expect(reportDraft).toHaveBeenLastCalledWith(expect.any(String), false);
  });
});
