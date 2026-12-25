// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";

import {
  CARD_TEXT_VALUE_BYTES,
  cardTextLimit,
} from "../../artifacts/artifact-renderers/card-text";
import { ConfigDraftTrackerContext } from "../../config-ui/CommitOnBlur";
import { InlineJsonArtifact } from "./InlineJsonArtifact";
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

let mount: ReturnType<typeof mountInlineArtifact> | undefined;
afterEach(async () => {
  await mount?.unmount();
  mount = undefined;
  createArtifact.mockReset();
});

it("renders and edits the same formatted payload, preserving embedded JSON strings on save", async () => {
  mount = mountInlineArtifact(
    "json.raw",
    JSON.stringify({ value: 1, embedded: '{"keep":true}' }),
  );
  const { host, props, render } = mount;
  const onSaveArtifact = vi.fn();
  const next = { ...props.artifact, artifact_id: "a2", content_hash: null };
  createArtifact.mockResolvedValue(next);

  await render(<InlineJsonArtifact {...props} selected={false} />);
  const preview = host.querySelector("pre")?.textContent;
  expect(preview).toBe(
    JSON.stringify({ value: 1, embedded: '{"keep":true}' }, null, 2),
  );
  expect(cardTextLimit(props.artifact)).toBe(CARD_TEXT_VALUE_BYTES);
  await render(
    <InlineJsonArtifact {...props} onSaveArtifact={onSaveArtifact} />,
  );
  const area = host.querySelector("textarea")!;
  expect(area.value).toBe(preview);
  await act(async () => {
    area.focus();
    enterText(area, area.value.replace("1", "2"));
    pressKey(area, "Enter", { ctrlKey: true });
  });
  expect(createArtifact).toHaveBeenCalledExactlyOnceWith("ws", {
    artifact_type: "json.raw",
    schema_version: 1,
    derived_from_artifact_id: "a1",
    payload: { value: 2, embedded: '{"keep":true}' },
  });
  expect(onSaveArtifact).toHaveBeenCalledExactlyOnceWith(next);
});

it("holds the draft autosave from focus until the edit is stored", async () => {
  mount = mountInlineArtifact("json.raw", '{"value":1}');
  const { host, props, render } = mount;
  const report = vi.fn();
  const stored = Promise.withResolvers<unknown>();
  createArtifact.mockReturnValue(stored.promise);
  await render(
    <ConfigDraftTrackerContext value={report}>
      <InlineJsonArtifact {...props} />
    </ConfigDraftTrackerContext>,
  );
  const area = host.querySelector("textarea")!;

  await act(async () => area.focus());
  const onFocus = report.mock.calls.at(-1);
  await act(async () => {
    enterText(area, '{"value":2}');
    area.blur();
  });
  const whileSaving = report.mock.calls.at(-1);
  await act(async () =>
    stored.resolve({ ...props.artifact, artifact_id: "a2" }),
  );

  expect(onFocus).toEqual([expect.any(String), true]);
  expect(whileSaving).toEqual(onFocus);
  expect(report.mock.calls.at(-1)).toEqual([onFocus?.[0], false]);
});

it.each(["cancel", "unmount"])(
  "releases the draft autosave on %s",
  async (way) => {
    mount = mountInlineArtifact("json.raw", '{"value":1}');
    const { host, props, render } = mount;
    const report = vi.fn();
    const tracked = (editor: boolean) => (
      <ConfigDraftTrackerContext value={report}>
        {editor ? <InlineJsonArtifact {...props} /> : null}
      </ConfigDraftTrackerContext>
    );
    await render(tracked(true));
    const area = host.querySelector("textarea")!;
    await act(async () => {
      area.focus();
      enterText(area, '{"value":2}');
    });
    const whileTyping = report.mock.calls.at(-1);

    if (way === "cancel") await act(async () => pressKey(area, "Escape"));
    else await render(tracked(false));

    expect(whileTyping).toEqual([expect.any(String), true]);
    expect(report.mock.calls.at(-1)).toEqual([whileTyping?.[0], false]);
  },
);

it("rejects a changed unsafe token in the inline JSON editor", async () => {
  mount = mountInlineArtifact("json.raw", '{"id":9007199254740993}');
  const { host, props, render } = mount;
  await render(<InlineJsonArtifact {...props} />);
  const area = host.querySelector("textarea")!;

  await act(async () => enterText(area, '{"id":9007199254740992}'));

  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "safe range",
  );
  expect(button(host, "Save").disabled).toBe(true);
});

it("keeps an invalid draft and its parse error visible after blur and deselection", async () => {
  mount = mountInlineArtifact("json.raw", '{"valid":true}');
  const { host, props, render } = mount;
  await render(<InlineJsonArtifact {...props} />);
  const area = host.querySelector("textarea")!;
  await act(async () => {
    area.focus();
    enterText(area, "[1]");
    area.blur();
  });
  await render(<InlineJsonArtifact {...props} selected={false} />);
  expect(host.querySelector("textarea")?.value).toBe("[1]");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "JSON must be an object, not an array or value.",
  );
  expect(button(host, "Save").disabled).toBe(true);
  expect(createArtifact).not.toHaveBeenCalled();
});

it("formats drafts by button and shortcut, and ignores whitespace and key order on blur", async () => {
  mount = mountInlineArtifact("json.raw", '{"first":1,"second":2}');
  const { host, props, render } = mount;
  await render(<InlineJsonArtifact {...props} />);
  const area = host.querySelector("textarea")!;
  await act(async () => {
    area.focus();
    enterText(area, ' { "second":2,"first":1 } ');
  });
  const expected = JSON.stringify({ second: 2, first: 1 }, null, 2);
  expect(button(host, "Save").disabled).toBe(true);
  await act(async () => button(host, "Format").click());
  expect(area.value).toBe(expected);
  await act(async () => enterText(area, '{"second":2,"first":1}'));
  await act(async () => pressKey(area, "f", { metaKey: true, shiftKey: true }));
  expect(area.value).toBe(expected);
  await act(async () => area.blur());
  expect(createArtifact).not.toHaveBeenCalled();
  expect(area.value).toBe(JSON.stringify({ first: 1, second: 2 }, null, 2));
});

it("keeps the JSON draft while composing", async () => {
  mount = mountInlineArtifact("json.raw", '{"value":1}');
  const { host, props, render } = mount;
  await render(<InlineJsonArtifact {...props} />);
  const area = host.querySelector("textarea")!;
  await act(async () => {
    area.focus();
    enterText(area, '{"value":2}');
  });

  await act(async () => {
    pressKey(area, "Enter", { ctrlKey: true, isComposing: true });
    pressKey(area, "Escape", { keyCode: 229 });
  });

  expect(area.value).toBe('{"value":2}');
  expect(document.activeElement).toBe(area);
  expect(createArtifact).not.toHaveBeenCalled();
});

it("indents in place and Escape cancels before blur can save", async () => {
  mount = mountInlineArtifact("json.raw", '{"value":1}');
  const { host, props, render } = mount;
  const editingChange = vi.fn();
  await render(
    <InlineJsonArtifact
      {...props}
      selected={false}
      editing
      onEditingChange={editingChange}
    />,
  );
  const area = host.querySelector("textarea")!;
  const original = area.value;
  expect(document.activeElement).toBe(area);

  await act(async () => {
    area.setSelectionRange(2, 2);
    pressKey(area, "Tab");
  });
  expect(area.value).toBe(`${original.slice(0, 2)}  ${original.slice(2)}`);
  expect(area.selectionStart).toBe(4);
  await act(async () => enterText(area, '{"value":2}'));
  await act(async () => pressKey(area, "Escape"));
  expect(editingChange).toHaveBeenCalledExactlyOnceWith(false);
  expect(area.value).toBe(original);
  expect(createArtifact).not.toHaveBeenCalled();
});

it("renders a truncated head read-only and dismisses Edit without saving", async () => {
  mount = mountInlineArtifact("json.raw", '{"large":"unfinished', true);
  const { host, props, render } = mount;
  const onEditingChange = vi.fn();
  await render(
    <InlineJsonArtifact {...props} editing onEditingChange={onEditingChange} />,
  );
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.querySelector("pre")?.textContent).toBe('{"large":"unfinished');
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    "Too large to edit here",
  );
  expect(onEditingChange).toHaveBeenCalledWith(false);
  expect(createArtifact).not.toHaveBeenCalled();
});
