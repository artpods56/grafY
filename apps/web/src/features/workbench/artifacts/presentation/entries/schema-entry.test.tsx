// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig, type Cache } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import { PaneShell } from "../PaneShell";
import type {
  ArtifactPaneEditScope,
  ArtifactPaneRendererProps,
  ReplaceArtifactResult,
} from "../types";
import { SCHEMA_ENTRY } from "./schema-entry";
import { defaultSchemaDraftStore } from "./schema-entry-reducer";

const api = vi.hoisted(() => ({
  createArtifact: vi.fn(),
  fetchCardText: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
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

function scope(
  cardId = "card-1",
  projectId = "proj-1",
  workspaceId = "ws",
): ArtifactPaneEditScope {
  return { workspaceId, projectId, cardId };
}

let stored: Record<string, string>;
let cache: Cache;

describe("an Answer format in a pane", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    defaultSchemaDraftStore.clearAll();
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
    defaultSchemaDraftStore.clearAll();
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
    const opening = !host.hasChildNodes();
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
              editScope={scope()}
              {...props}
            />
          </PaneShell>
        </SWRConfig>,
      );
    });
    if (opening) await React.act(async () => vi.dynamicImportSettled());
  }

  function nameField(container: HTMLElement = host): HTMLInputElement {
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Name for field 1"]',
    );
    if (!input) throw new Error("no field to name");
    return input;
  }
  async function rename(value: string, container: HTMLElement = host) {
    const input = nameField(container);
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  function button(
    label: string,
    container: HTMLElement = host,
  ): HTMLButtonElement {
    const found = [...container.querySelectorAll("button")].find(
      (element) => element.textContent === label,
    );
    if (!found) throw new Error(`no ${label} button`);
    return found;
  }

  it("saves in place of the card's format and goes on editing", async () => {
    stored.first = format("entry");
    const onReplaceArtifact = vi.fn((): ReplaceArtifactResult => ({
      ok: true,
    }));
    await render("first", { onReplaceArtifact });
    expect(nameField().value).toBe("entry");
    expect(button("Save").disabled).toBe(true);
    expect(button("Save").closest("header")).not.toBeNull();
    expect(button("Discard changes").closest("header")).not.toBeNull();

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
      "first",
    );

    const input = nameField();
    await render("second", { onReplaceArtifact });
    expect(nameField()).toBe(input);
    expect(nameField().value).toBe("event");
    expect(host.textContent).not.toContain("Unsaved changes");
    expect(api.fetchCardText).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      target: '[aria-label="Name for field 1"]',
      keys: { ctrlKey: true, isComposing: true },
    },
    { target: '[role="combobox"]', keys: { metaKey: true } },
  ])(
    "keeps a pane draft open on $keys + Enter in $target",
    async ({ target, keys }) => {
      stored.first = format("entry");
      const onReplaceArtifact = vi.fn((): ReplaceArtifactResult => ({
        ok: true,
      }));
      api.createArtifact.mockResolvedValue(formatRef("saved"));
      await render("first", { onReplaceArtifact });
      await rename("event");
      const field = host.querySelector<HTMLElement>(target)!;

      await React.act(async () => {
        field.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            ...keys,
            bubbles: true,
          }),
        );
      });

      expect(api.createArtifact).not.toHaveBeenCalled();
      expect(button("Save").disabled).toBe(false);
    },
  );

  async function saveAndReturnToCanvas() {
    stored.original = format("city");
    const request = Promise.withResolvers<ArtifactRef>();
    api.createArtifact.mockReturnValue(request.promise);
    const replace = vi.fn((): ReplaceArtifactResult => ({ ok: true }));
    await render("original", { onReplaceArtifact: replace });
    await rename("town");
    await React.act(async () => button("Save").click());
    expect(host.textContent).toContain("Saving…");
    await close();
    open();
    return {
      replace,
      finish: () => React.act(async () => request.resolve(formatRef("saved"))),
      fail: () => React.act(async () => request.reject(new Error("Offline"))),
    };
  }

  it("commits a requested save to the card after returning to the canvas", async () => {
    const { replace, finish } = await saveAndReturnToCanvas();
    await finish();
    expect(replace).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ artifact_id: "saved" }),
      "original",
    );
    expect(defaultSchemaDraftStore.get(scope(), "original")).toBeNull();
  });

  it("leaves a newer draft in a reopened pane alone when an earlier save returns", async () => {
    const { replace, finish } = await saveAndReturnToCanvas();
    await render("original", { onReplaceArtifact: replace });
    expect(nameField().value).toBe("town");
    await rename("county");
    await finish();
    expect(replace).not.toHaveBeenCalled();
    expect(nameField().value).toBe("county");
    expect(button("Save").disabled).toBe(false);
  });

  it("drops the pending save when the project closes", async () => {
    const { replace, finish } = await saveAndReturnToCanvas();
    defaultSchemaDraftStore.clearProject("ws", "proj-1");
    await finish();
    expect(replace).not.toHaveBeenCalled();
  });

  it("keeps a failed save available for retry after returning to the canvas", async () => {
    const { replace, fail } = await saveAndReturnToCanvas();
    await fail();
    await render("original", { onReplaceArtifact: replace });
    expect(replace).not.toHaveBeenCalled();
    expect(nameField().value).toBe("town");
    expect(button("Save").disabled).toBe(false);
  });

  it("keeps unsaved edits while the pane is closed", async () => {
    stored.kept = format("entry");
    const onReplaceArtifact = vi.fn((): ReplaceArtifactResult => ({
      ok: true,
    }));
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

  it("does not leak unsaved edits between independent cards sharing one artifact", async () => {
    stored.shared = format("entry");
    const onReplaceArtifact = vi.fn((): ReplaceArtifactResult => ({
      ok: true,
    }));
    await render("shared", { editScope: scope("card-a"), onReplaceArtifact });
    await rename("event");
    await close();

    open();
    await render("shared", { editScope: scope("card-b"), onReplaceArtifact });
    expect(nameField().value).toBe("entry");
    expect(host.textContent).not.toContain("Unsaved changes");
  });

  async function renderSharedPanes() {
    stored.shared = format("entry");
    const onReplaceArtifact = vi.fn((): ReplaceArtifactResult => ({
      ok: true,
    }));
    const Pane = SCHEMA_ENTRY.PaneRenderer;
    const sharedScope = scope("card-same");
    await React.act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => cache }}>
          <div data-pane-a="true">
            <PaneShell ariaLabel="Pane A" headerLeading={null}>
              <Pane
                workspaceId="ws"
                artifact={formatRef("shared")}
                previewKind="text"
                title="Answer format"
                canEdit
                editing={false}
                editScope={sharedScope}
                onReplaceArtifact={onReplaceArtifact}
              />
            </PaneShell>
          </div>
          <div data-pane-b="true">
            <PaneShell ariaLabel="Pane B" headerLeading={null}>
              <Pane
                workspaceId="ws"
                artifact={formatRef("shared")}
                previewKind="text"
                title="Answer format"
                canEdit
                editing={false}
                editScope={sharedScope}
                onReplaceArtifact={onReplaceArtifact}
              />
            </PaneShell>
          </div>
        </SWRConfig>,
      );
    });
    await React.act(async () => vi.dynamicImportSettled());
    return {
      paneA: host.querySelector<HTMLElement>('[data-pane-a="true"]')!,
      paneB: host.querySelector<HTMLElement>('[data-pane-b="true"]')!,
      onReplaceArtifact,
    };
  }

  it("synchronizes edits and discard across two mounted panes on the same card", async () => {
    const { paneA, paneB } = await renderSharedPanes();
    await rename("event", paneA);
    expect(nameField(paneB).value).toBe("event");
    expect(paneB.textContent).toContain("Unsaved changes");

    await React.act(async () => button("Discard changes", paneB).click());
    expect(nameField(paneA).value).toBe("entry");
    expect(nameField(paneB).value).toBe("entry");
  });

  it.each(["edit", "discard"])(
    "respects a later %s in another pane while saving",
    async (action) => {
      const { paneA, paneB, onReplaceArtifact } = await renderSharedPanes();
      const request = Promise.withResolvers<ArtifactRef>();
      api.createArtifact.mockReturnValue(request.promise);
      await rename("town", paneA);
      await React.act(async () => button("Save", paneA).click());
      if (action === "edit") await rename("county", paneB);
      else
        await React.act(async () => button("Discard changes", paneB).click());
      await React.act(async () => request.resolve(formatRef("saved")));
      expect(onReplaceArtifact).not.toHaveBeenCalled();
      expect(nameField(paneA).value).toBe(
        action === "edit" ? "county" : "entry",
      );
      expect(nameField(paneB).value).toBe(nameField(paneA).value);
      expect(button("Save", paneA).disabled).toBe(action === "discard");
    },
  );

  it("evicts unsaved drafts when switching to another project", async () => {
    stored.projArt = format("entry");
    const onReplaceArtifact = vi.fn((): ReplaceArtifactResult => ({
      ok: true,
    }));
    await render("projArt", {
      editScope: scope("card-1", "proj-1"),
      onReplaceArtifact,
    });
    await rename("event");
    await close();

    // Opening a pane in another project prunes proj-1 drafts.
    open();
    await render("projArt", {
      editScope: scope("card-1", "proj-2"),
      onReplaceArtifact,
    });
    await close();

    open();
    await render("projArt", {
      editScope: scope("card-1", "proj-1"),
      onReplaceArtifact,
    });
    expect(nameField().value).toBe("entry");
  });

  it("does not save over a format put on the card before Save", async () => {
    stored.mine = format("entry");
    stored.theirs = format("person");
    const onReplaceArtifact = vi.fn((): ReplaceArtifactResult => ({
      ok: true,
    }));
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

  it("refuses to overwrite a collaborator's replacement arriving during an in-flight Save", async () => {
    stored.mine = format("entry");
    stored.theirs = format("person");
    const onReplaceArtifact = vi.fn((): ReplaceArtifactResult => ({
      ok: true,
    }));
    let resolveCreate: (value: unknown) => void = () => {};
    api.createArtifact.mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );

    await render("mine", { onReplaceArtifact });
    await rename("event");
    await React.act(async () => button("Save").click());
    expect(host.textContent).toContain("Saving…");

    // Collaborator replaces mine -> theirs while createArtifact is still pending.
    await render("theirs", { onReplaceArtifact });
    await React.act(async () => {
      resolveCreate({
        ...formatRef("mine-saved"),
        media_type: "application/json",
      });
      await Promise.resolve();
    });

    expect(onReplaceArtifact).not.toHaveBeenCalled();
    expect(nameField().value).toBe("event");
    expect(host.textContent).toContain(
      "This card now shows a different format.",
    );
    expect(button("Save").disabled).toBe(true);

    await React.act(async () => button("Discard changes").click());
    expect(nameField().value).toBe("person");
  });

  it("keeps edits dirty and shows conflict when the card commit refuses", async () => {
    stored.mine = format("entry");
    const onReplaceArtifact = vi.fn((): ReplaceArtifactResult => ({
      ok: false,
      reason: "conflict",
    }));
    api.createArtifact.mockResolvedValue({
      ...formatRef("mine-saved"),
      media_type: "application/json",
    });

    await render("mine", { onReplaceArtifact });
    await rename("event");
    await React.act(async () => button("Save").click());

    expect(onReplaceArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ artifact_id: "mine-saved" }),
      "mine",
    );
    expect(nameField().value).toBe("event");
    expect(host.textContent).toContain(
      "This card now shows a different format.",
    );
    expect(button("Save").disabled).toBe(true);
  });

  it("follows the card when nothing was edited", async () => {
    stored.before = format("entry");
    stored.after = format("person");
    const onReplaceArtifact = vi.fn((): ReplaceArtifactResult => ({
      ok: true,
    }));
    await render("before", { onReplaceArtifact });
    await render("after", { onReplaceArtifact });
    expect(nameField().value).toBe("person");
  });

  it("keeps the edits and says why when a save fails", async () => {
    stored.failing = format("entry");
    const onReplaceArtifact = vi.fn((): ReplaceArtifactResult => ({
      ok: true,
    }));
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
