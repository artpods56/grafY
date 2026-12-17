// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig, type Cache } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import { PaneShell } from "../PaneShell";
import type { ArtifactPaneRendererProps } from "../types";
import { SCHEMA_ENTRY } from "./schema-entry";

const api = vi.hoisted(() => ({
  createArtifact: vi.fn(),
  fetchCardText: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  createArtifact: api.createArtifact,
}));
vi.mock("../../artifact-renderers/card-text", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../artifact-renderers/card-text")
  >()),
  fetchCardText: api.fetchCardText,
}));

function formatRef(artifactId: string): ArtifactRef {
  return {
    artifact_id: artifactId,
    artifact_type: "json.schema",
    schema_version: 1,
  };
}

function format(field: string): string {
  return JSON.stringify({
    title: "Parish register",
    type: "object",
    properties: {
      [field]: {
        type: "string",
        description: "As written in the source",
        enum: ["baptism", "burial"],
      },
    },
    required: [field],
  });
}

/** What each artifact stores. Every test uses its own ids: drafts outlive a pane. */
let stored: Record<string, string>;
let cache: Cache;

describe("an Answer format in a pane", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    stored = {};
    cache = new Map();
    api.createArtifact.mockReset();
    api.fetchCardText
      .mockReset()
      .mockImplementation(async ([, , artifactId]: string[]) => ({
        text: JSON.stringify({ value: stored[artifactId!] }),
        truncated: false,
      }));
    open();
  });
  afterEach(async () => {
    await close();
  });

  function open() {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  async function close() {
    await React.act(async () => root.unmount());
    host.remove();
  }

  async function render(
    artifactId: string,
    props: Partial<ArtifactPaneRendererProps> = {},
  ) {
    const Pane = SCHEMA_ENTRY.PaneRenderer;
    await React.act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => cache }}>
          <PaneShell ariaLabel="Answer format" headerLeading={null}>
            <Pane
              workspaceId="ws"
              artifact={formatRef(artifactId)}
              previewKind="text"
              title="Answer format"
              canEdit
              editing={false}
              {...props}
            />
          </PaneShell>
        </SWRConfig>,
      );
    });
  }

  function nameField(): HTMLInputElement {
    const input = host.querySelector<HTMLInputElement>(
      'input[aria-label="Name for field 1"]',
    );
    if (!input) throw new Error("no field to name");
    return input;
  }
  async function rename(value: string) {
    const input = nameField();
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  function button(label: string): HTMLButtonElement {
    const found = [...host.querySelectorAll("button")].find(
      (element) => element.textContent === label,
    );
    if (!found) throw new Error(`no ${label} button`);
    return found;
  }

  it("saves in place of the card's format and goes on editing", async () => {
    stored.first = format("entry");
    const onReplaceArtifact = vi.fn();
    await render("first", { onReplaceArtifact });
    expect(nameField().value).toBe("entry");
    expect(button("Save").disabled).toBe(true);

    await rename("event");
    expect(host.textContent).toContain("Unsaved changes");
    api.createArtifact.mockResolvedValue({
      ...formatRef("second"),
      media_type: "application/json",
    });
    await React.act(async () => button("Save").click());

    const [, request] = api.createArtifact.mock.calls[0]!;
    expect(request.derived_from_artifact_id).toBe("first");
    expect(JSON.parse(request.payload.value).required).toEqual(["event"]);
    expect(onReplaceArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ artifact_id: "second" }),
    );

    const input = nameField();
    await render("second", { onReplaceArtifact });
    expect(nameField()).toBe(input);
    expect(nameField().value).toBe("event");
    expect(host.textContent).not.toContain("Unsaved changes");
    expect(api.fetchCardText).toHaveBeenCalledTimes(1);
  });

  it("keeps unsaved edits while the pane is closed", async () => {
    stored.kept = format("entry");
    const onReplaceArtifact = vi.fn();
    await render("kept", { onReplaceArtifact });
    await rename("event");
    await close();
    open();
    await render("kept", { onReplaceArtifact });
    expect(nameField().value).toBe("event");
    expect(host.textContent).toContain("Unsaved changes");

    await React.act(async () => button("Discard changes").click());
    expect(nameField().value).toBe("entry");
    await close();
    open();
    await render("kept", { onReplaceArtifact });
    expect(nameField().value).toBe("entry");
  });

  it("does not save over a format put on the card meanwhile", async () => {
    stored.mine = format("entry");
    stored.theirs = format("person");
    const onReplaceArtifact = vi.fn();
    await render("mine", { onReplaceArtifact });
    await rename("event");
    await render("theirs", { onReplaceArtifact });
    expect(nameField().value).toBe("event");
    expect(host.textContent).toContain(
      "This card now shows a different format.",
    );
    expect(button("Save").disabled).toBe(true);

    await React.act(async () => button("Discard changes").click());
    expect(nameField().value).toBe("person");
  });

  it("follows the card when nothing was edited", async () => {
    stored.before = format("entry");
    stored.after = format("person");
    const onReplaceArtifact = vi.fn();
    await render("before", { onReplaceArtifact });
    await render("after", { onReplaceArtifact });
    expect(nameField().value).toBe("person");
  });

  it("keeps the edits and says why when a save fails", async () => {
    stored.failing = format("entry");
    const onReplaceArtifact = vi.fn();
    api.createArtifact.mockRejectedValue(new Error("No connection"));
    await render("failing", { onReplaceArtifact });
    await rename("event");
    await React.act(async () => button("Save").click());
    expect(host.textContent).toContain("No connection");
    expect(nameField().value).toBe("event");
    expect(onReplaceArtifact).not.toHaveBeenCalled();
    expect(button("Save").disabled).toBe(false);
  });

  it("reads as fields with no controls when it cannot be edited", async () => {
    stored.made = format("entry");
    await render("made");
    expect(host.querySelector("input:not([type=radio])")).toBeNull();
    expect(host.textContent).toContain("Parish register");
    expect(host.textContent).toContain("entry");
    expect(host.textContent).toContain("Required");
    expect(host.textContent).toContain("baptism, burial");
    expect(host.textContent).toContain("As written in the source");
    expect(host.textContent).not.toContain('"properties"');

    const json = [...host.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (option) => option.textContent === "JSON",
    );
    await React.act(async () => json?.click());
    expect(host.textContent).toContain('"properties"');
  });
});
