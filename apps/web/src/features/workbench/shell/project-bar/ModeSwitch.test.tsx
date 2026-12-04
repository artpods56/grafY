// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, render } from "../dialogs/test-render";
import { ModeSwitch } from "./ModeSwitch";

afterEach(cleanup);

function radio(name: string): HTMLElement {
  const found = Array.from(
    document.querySelectorAll<HTMLElement>('[role="radio"]'),
  ).find((candidate) => candidate.textContent?.trim() === name);
  if (!found) throw new Error(`No radio "${name}"`);
  return found;
}

describe("ModeSwitch", () => {
  it("shows Canvas | Review in a Mode group with the current mode checked", () => {
    render(<ModeSwitch mode="canvas" onChange={() => undefined} />);
    expect(
      document.querySelector('[role="radiogroup"]')?.getAttribute("aria-label"),
    ).toBe("Mode");
    expect(radio("Canvas").getAttribute("aria-checked")).toBe("true");
    expect(radio("Review").getAttribute("aria-checked")).toBe("false");
  });

  it("asks for the other mode", () => {
    const onChange = vi.fn();
    render(<ModeSwitch mode="canvas" onChange={onChange} />);
    click(radio("Review"));
    expect(onChange).toHaveBeenCalledWith("review");
  });
});
