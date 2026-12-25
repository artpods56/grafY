// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import { ConfigDraftTrackerContext } from "../../config-ui/CommitOnBlur";
import type { NumericRange } from "../cell-contracts";
import { InlineScalarArtifact } from "./InlineScalarArtifact";
import {
  button,
  enterText,
  mountInlineArtifact,
  pressKey,
} from "./inline-artifact-test-helpers";

const { createArtifact } = vi.hoisted(() => ({ createArtifact: vi.fn() }));
vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  createArtifact,
}));

const range: NumericRange = {
  min: 0,
  max: 10,
  step: 1,
  label: "Limit",
  source: "config-port",
};
let mount: ReturnType<typeof mountInlineArtifact> | undefined;
afterEach(async () => {
  await mount?.unmount();
  mount = undefined;
  createArtifact.mockReset();
});

it("toggles a named switch, reverts on failure and retries the same edit", async () => {
  mount = mountInlineArtifact("scalar.boolean", '{"value":false}');
  const { host, props, render } = mount;
  const next = { ...props.artifact, artifact_id: "a2", content_hash: null };
  const onSaveArtifact = vi.fn();
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  try {
    await render(
      <InlineScalarArtifact
        {...props}
        editing
        numericRange={null}
        onSaveArtifact={onSaveArtifact}
      />,
    );
    const toggle = host.querySelector<HTMLElement>('[role="switch"]')!;
    const label = toggle.getAttribute("aria-labelledby");
    expect(label && document.getElementById(label)?.textContent).toBe("Value");
    expect(document.activeElement).toBe(toggle);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(createArtifact).not.toHaveBeenCalled();

    createArtifact
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce(next);
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Offline");
    await act(async () => button(host, "Retry").click());
    expect(createArtifact).toHaveBeenNthCalledWith(2, "ws", {
      artifact_type: "scalar.boolean",
      schema_version: 1,
      payload: { value: true },
      derived_from_artifact_id: "a1",
    });
    expect(onSaveArtifact).toHaveBeenCalledExactlyOnceWith(next);
  } finally {
    focus.mockRestore();
  }
});

it("holds the draft autosave from focus until the number is stored", async () => {
  mount = mountInlineArtifact("scalar.integer", '{"value":2}');
  const { host, props, render } = mount;
  const report = vi.fn();
  const stored = Promise.withResolvers<unknown>();
  createArtifact.mockReturnValue(stored.promise);
  await render(
    <ConfigDraftTrackerContext value={report}>
      <InlineScalarArtifact {...props} numericRange={null} />
    </ConfigDraftTrackerContext>,
  );
  const input = host.querySelector<HTMLInputElement>('input[type="text"]')!;

  await act(async () => input.focus());
  const onFocus = report.mock.calls.at(-1);
  await act(async () => {
    enterText(input, "7");
    input.blur();
  });
  const whileSaving = report.mock.calls.at(-1);
  await act(async () =>
    stored.resolve({ ...props.artifact, artifact_id: "a2" }),
  );

  expect(onFocus).toEqual([expect.any(String), true]);
  expect(whileSaving).toEqual(onFocus);
  expect(report.mock.calls.at(-1)).toEqual([onFocus?.[0], false]);
});

it("holds the draft autosave while a toggle is being stored", async () => {
  mount = mountInlineArtifact("scalar.boolean", '{"value":false}');
  const { host, props, render } = mount;
  const report = vi.fn();
  const stored = Promise.withResolvers<unknown>();
  createArtifact.mockReturnValue(stored.promise);
  await render(
    <ConfigDraftTrackerContext value={report}>
      <InlineScalarArtifact {...props} numericRange={null} />
    </ConfigDraftTrackerContext>,
  );
  const toggle = host.querySelector<HTMLElement>('[role="switch"]')!;

  await act(async () => toggle.click());
  const whileSaving = report.mock.calls.at(-1);
  await act(async () =>
    stored.resolve({ ...props.artifact, artifact_id: "a2" }),
  );

  expect(whileSaving).toEqual([expect.any(String), true]);
  expect(report.mock.calls.at(-1)).toEqual([whileSaving?.[0], false]);
});

it.each(["cancel", "unmount"])(
  "releases the draft autosave on %s",
  async (way) => {
    mount = mountInlineArtifact("scalar.integer", '{"value":2}');
    const { host, props, render } = mount;
    const report = vi.fn();
    const tracked = (editor: boolean) => (
      <ConfigDraftTrackerContext value={report}>
        {editor ? (
          <InlineScalarArtifact {...props} numericRange={null} />
        ) : null}
      </ConfigDraftTrackerContext>
    );
    await render(tracked(true));
    const input = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    await act(async () => {
      input.focus();
      enterText(input, "7");
    });
    const whileTyping = report.mock.calls.at(-1);

    if (way === "cancel") await act(async () => pressKey(input, "Escape"));
    else await render(tracked(false));

    expect(whileTyping).toEqual([expect.any(String), true]);
    expect(report.mock.calls.at(-1)).toEqual([whileTyping?.[0], false]);
  },
);

it("renders a producer-linked boolean as a readout with no switch", async () => {
  mount = mountInlineArtifact("scalar.boolean", '{"value":true}');
  const { host, props, render } = mount;
  const onEditingChange = vi.fn();
  await render(
    <InlineScalarArtifact
      {...props}
      canEditInline={false}
      producerLinked
      editing
      numericRange={null}
      onEditingChange={onEditingChange}
    />,
  );
  expect(host.textContent).toBe("true");
  expect(host.querySelector('[role="switch"]')).toBeNull();
  expect(host.querySelector("span")?.title).toBe(
    "Set by the node that produced it",
  );
  expect(onEditingChange).toHaveBeenCalledExactlyOnceWith(false);
});

it("keeps the number draft while composing", async () => {
  mount = mountInlineArtifact("scalar.integer", '{"value":2}');
  const { host, props, render } = mount;
  await render(<InlineScalarArtifact {...props} numericRange={range} />);
  const input = host.querySelector<HTMLInputElement>('input[type="text"]')!;
  await act(async () => {
    input.focus();
    enterText(input, "3");
  });

  await act(async () => {
    pressKey(input, "Enter", { keyCode: 229 });
    pressKey(input, "Escape", { isComposing: true });
  });

  expect(input.value).toBe("3");
  expect(document.activeElement).toBe(input);
  expect(createArtifact).not.toHaveBeenCalled();
});

it("keeps an invalid integer draft visible and saves an out-of-range value on blur", async () => {
  mount = mountInlineArtifact("scalar.integer", '{"value":2}');
  const { host, props, render } = mount;
  createArtifact.mockResolvedValue({ ...props.artifact, artifact_id: "a2" });
  await render(<InlineScalarArtifact {...props} numericRange={range} />);
  const input = host.querySelector<HTMLInputElement>('input[type="text"]')!;
  expect(input.inputMode).toBe("numeric");
  await act(async () => {
    input.focus();
    enterText(input, "3.5");
    pressKey(input, "Enter");
  });
  expect(input.value).toBe("3.5");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Enter a whole number.",
  );
  expect(createArtifact).not.toHaveBeenCalled();
  await act(async () => enterText(input, "12"));
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    "Above the maximum of 10",
  );
  await act(async () => input.blur());
  expect(createArtifact).toHaveBeenCalledExactlyOnceWith("ws", {
    artifact_type: "scalar.integer",
    schema_version: 1,
    payload: { value: 12 },
    derived_from_artifact_id: "a1",
  });
});

it("does not commit the draft when the feedback picker takes focus", async () => {
  mount = mountInlineArtifact("scalar.integer", '{"value":2}');
  const { host, props, render } = mount;
  createArtifact.mockResolvedValue({ ...props.artifact, artifact_id: "a2" });
  await render(<InlineScalarArtifact {...props} numericRange={null} />);
  const input = host.querySelector<HTMLInputElement>('input[type="text"]')!;
  await act(async () => {
    input.focus();
    enterText(input, "7");
  });

  // The feedback picker holds the page and grabs focus for its toolbar:
  // that blur is not a person leaving the editor, so the draft stands.
  document.documentElement.setAttribute("data-feedback-frozen", "");
  await act(async () => input.blur());
  expect(createArtifact).not.toHaveBeenCalled();

  // Once the picker is gone, leaving the editor commits as before.
  document.documentElement.removeAttribute("data-feedback-frozen");
  await act(async () => {
    input.focus();
    input.blur();
  });
  expect(createArtifact).toHaveBeenCalledExactlyOnceWith("ws", {
    artifact_type: "scalar.integer",
    schema_version: 1,
    payload: { value: 7 },
    derived_from_artifact_id: "a1",
  });
});

it("has a numeral-only line tier and opens the full controls in focus view", async () => {
  mount = mountInlineArtifact("scalar.number", '{"value":2}');
  const { host, props, render } = mount;
  await render(
    <InlineScalarArtifact
      {...props}
      plateHeight={45}
      selected={false}
      numericRange={range}
    />,
  );
  expect(
    host
      .querySelector("[data-inline-scalar-tier]")
      ?.getAttribute("data-inline-scalar-tier"),
  ).toBe("line");
  expect(host.textContent).toBe("2");
  expect(host.querySelector("input")).toBeNull();
  await render(
    <InlineScalarArtifact
      {...props}
      plateHeight={45}
      focused
      editing
      numericRange={range}
    />,
  );
  expect(
    host
      .querySelector("[data-inline-scalar-tier]")
      ?.getAttribute("data-inline-scalar-tier"),
  ).toBe("full");
  expect(host.querySelector('input[type="range"]')).not.toBeNull();
  expect(
    host.querySelector<HTMLInputElement>('input[type="text"]')?.selectionEnd,
  ).toBe(1);
});

it("opens and validates a local range and clears it", async () => {
  mount = mountInlineArtifact("scalar.number", '{"value":0.5}');
  const { host, props, render } = mount;
  await render(<InlineScalarArtifact {...props} numericRange={null} />);
  const disclosure = button(host, "Range");
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  await act(async () => disclosure.click());
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  const fields = document.getElementById(
    disclosure.getAttribute("aria-controls")!,
  );
  const [min, max, step] = Array.from(
    fields?.querySelectorAll<HTMLInputElement>("input") ?? [],
  );
  expect([min?.value, max?.value, step?.value]).toEqual(["0", "1", "0.01"]);
  await act(async () => enterText(min!, "2"));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "minimum below the maximum",
  );
  await act(async () => enterText(max!, "4"));
  await act(async () => disclosure.click());
  expect(host.querySelector('input[type="range"]')?.getAttribute("min")).toBe(
    "2",
  );
  await act(async () => disclosure.click());
  await act(async () => button(host, "Clear").click());
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(host.querySelector('input[type="range"]')).toBeNull();
});

it("saves once after a pointer scrub and coalesces later commits while saving", async () => {
  mount = mountInlineArtifact("scalar.integer", '{"value":2}');
  const { host, props, render } = mount;
  const first = Promise.withResolvers<ArtifactRef>();
  const second = Promise.withResolvers<ArtifactRef>();
  createArtifact
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  await render(<InlineScalarArtifact {...props} numericRange={range} />);
  const thumbInput = host.querySelector<HTMLInputElement>(
    'input[type="range"]',
  )!;
  const control = thumbInput.parentElement?.parentElement?.parentElement;
  expect(control).toBeInstanceOf(HTMLElement);
  vi.spyOn(control!, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 100, 10),
  );
  const pointer = (node: EventTarget, name: string, clientX: number) =>
    node.dispatchEvent(
      new MouseEvent(name, {
        bubbles: true,
        cancelable: true,
        clientX,
        button: 0,
        buttons: name === "pointerup" ? 0 : 1,
      }),
    );
  const drag = async (position: number) => {
    await act(async () => {
      pointer(control!, "pointerdown", position - 10);
      pointer(document, "pointermove", position);
    });
  };
  const release = async (position: number) => {
    await act(async () => {
      pointer(document, "pointerup", position);
    });
  };

  await drag(40);
  expect(
    host.querySelector<HTMLInputElement>('input[type="text"]')?.value,
  ).toBe("4");
  expect(createArtifact).not.toHaveBeenCalled();
  await release(40);
  expect(createArtifact).toHaveBeenCalledExactlyOnceWith("ws", {
    artifact_type: "scalar.integer",
    schema_version: 1,
    payload: { value: 4 },
    derived_from_artifact_id: "a1",
  });
  await drag(60);
  await release(60);
  await drag(80);
  await release(80);
  expect(createArtifact).toHaveBeenCalledTimes(1);
  await act(async () =>
    first.resolve({ ...props.artifact, artifact_id: "a2" }),
  );
  expect(createArtifact).toHaveBeenNthCalledWith(2, "ws", {
    artifact_type: "scalar.integer",
    schema_version: 1,
    payload: { value: 8 },
    derived_from_artifact_id: "a2",
  });
  await act(async () =>
    second.resolve({ ...props.artifact, artifact_id: "a3" }),
  );
});

it("steps the draft with Shift and leaves an error in the line tier after invalid input", async () => {
  mount = mountInlineArtifact("scalar.number", '{"value":2}');
  const { host, props, render } = mount;
  await render(
    <InlineScalarArtifact {...props} plateHeight={45} numericRange={range} />,
  );
  const input = host.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    input.focus();
    pressKey(input, "ArrowUp", { shiftKey: true });
  });
  expect(input.value).toBe("12");
  expect(input.title).toBe("Above the maximum of 10");
  expect(createArtifact).not.toHaveBeenCalled();
  await act(async () => {
    enterText(input, "1,5");
    pressKey(input, "Enter");
  });
  expect(input.title).toBe("Use a dot for decimals.");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Use a dot for decimals.",
  );
  await act(async () => pressKey(input, "Escape"));
  expect(input.value).toBe("2");
  expect(createArtifact).not.toHaveBeenCalled();
});
