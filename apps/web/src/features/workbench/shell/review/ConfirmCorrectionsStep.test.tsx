// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { button, cleanup, click, render } from "../dialogs/test-render";
import { ConfirmCorrectionsStep } from "./ConfirmCorrectionsStep";

afterEach(cleanup);

async function settle() {
  await React.act(async () => {
    await Promise.resolve();
  });
}

describe("ConfirmCorrectionsStep", () => {
  it("asks once, naming the step, and adds it only on confirm", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmCorrectionsStep
        open
        step="Read document"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    expect(document.body.textContent).toContain(
      "Keep corrections in a new “Corrections” step after Read document?",
    );
    click(button("Add step and save"));
    await settle();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("backs out on Cancel", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmCorrectionsStep
        open
        step="Read document"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    click(button("Cancel"));
    await settle();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
