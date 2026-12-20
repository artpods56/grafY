// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { button, cleanup, click, render } from "../dialogs/test-render";
import { ModeSwitch } from "./ModeSwitch";

afterEach(cleanup);

describe("ModeSwitch", () => {
  it("keeps Canvas and Views together at the same level", () => {
    render(<ModeSwitch mode="canvas" onChange={() => undefined} />);
    expect(
      document.querySelector('[role="group"]')?.getAttribute("aria-label"),
    ).toBe("Mode");
    expect(button("Canvas").getAttribute("aria-pressed")).toBe("true");
    expect(button("Views").getAttribute("aria-pressed")).toBe("false");
  });

  it("asks for the other mode and respects unsaved view edits", () => {
    const onChange = vi.fn();
    render(<ModeSwitch mode="canvas" onChange={onChange} />);
    click(button("Views"));
    expect(onChange).toHaveBeenCalledWith("view");
    cleanup();
    render(
      <ModeSwitch
        mode="view"
        onChange={onChange}
        dirtyReason="Reset or save"
      />,
    );
    expect(button("Views").getAttribute("aria-pressed")).toBe("true");
    expect(button("Canvas").disabled).toBe(true);
    click(button("Canvas"));
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
