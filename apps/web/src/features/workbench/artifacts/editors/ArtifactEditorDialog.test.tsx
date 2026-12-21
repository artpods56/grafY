// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactTypeSpec } from "@/lib/api";
import * as artifacts from "@/lib/api/artifacts";

import { ArtifactEditorDialog } from "./ArtifactEditorDialog";
import { filterAndGroupArtifactTypes } from "./artifact-type-picker";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function artifactType(
  id: string,
  title: string,
  authorable: boolean,
  extensions?: readonly string[],
): ArtifactTypeSpec {
  return {
    key: { id, schema_version: 1 },
    title,
    authorable,
    extensions,
  } as ArtifactTypeSpec;
}

function optionNamed(name: string): HTMLButtonElement | undefined {
  return [
    ...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]'),
  ].find((button) => button.textContent?.includes(name));
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("filterAndGroupArtifactTypes", () => {
  const types = [
    artifactType("gis.geotiff", "GeoTIFF", true, [".tif", ".tiff"]),
    artifactType("scalar.text", "Text", true),
    artifactType("scalar.integer", "Number", true),
    artifactType("table.rows", "Table", true, [".csv"]),
  ];

  it("groups by namespace with Basic first and sorts within groups", () => {
    const groups = filterAndGroupArtifactTypes(types, types, "");
    expect(groups.map((g) => g.label)).toEqual(["Basic", "GIS", "Table"]);
    expect(groups[0]?.types.map((t) => t.title)).toEqual(["Number", "Text"]);
  });

  it("filters by title, id, group label, or file extension", () => {
    expect(
      filterAndGroupArtifactTypes(types, types, "tif").flatMap((g) =>
        g.types.map((t) => t.title),
      ),
    ).toEqual(["GeoTIFF"]);
    expect(
      filterAndGroupArtifactTypes(types, types, "csv").flatMap((g) =>
        g.types.map((t) => t.title),
      ),
    ).toEqual(["Table"]);
    expect(filterAndGroupArtifactTypes(types, types, "nonexistent")).toEqual(
      [],
    );
  });
});

describe("ArtifactEditorDialog", () => {
  it("lists grouped authorable types, filters by search, and allows changing type", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        <ArtifactEditorDialog
          session={{ kind: "create", position: { x: 0, y: 0 } }}
          workspaceId="ws"
          artifactTypes={[
            artifactType("scalar.integer", "Number", true),
            artifactType("scalar.text", "Text", true),
            artifactType("gis.geotiff", "GeoTIFF", true, [".tif", ".tiff"]),
            artifactType("file.pdf", "PDF document", false),
          ]}
          onSaved={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    });

    expect(document.body.querySelector("select")).toBeNull();
    const listbox = document.body.querySelector(
      '[role="listbox"][aria-label="Artifact type"]',
    );
    expect(
      [...(listbox?.querySelectorAll('[role="option"]') ?? [])].map((el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(["Number", "Text", "GeoTIFF.tif, .tiff"]);

    // Filter down via search input
    const search = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Search artifact types"]',
    );
    expect(search).not.toBeNull();
    await act(async () => {
      if (search) setInputValue(search, "text");
    });
    expect(
      [...(listbox?.querySelectorAll('[role="option"]') ?? [])].map((el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(["Text"]);

    // Clicking the option opens the editor
    await act(async () => {
      optionNamed("Text")?.click();
    });
    expect(document.body.querySelector("textarea")).not.toBeNull();
    expect(
      document.body.querySelector(
        '[role="listbox"][aria-label="Artifact type"]',
      ),
    ).toBeNull();

    // Clicking "← Change type" returns to the type picker
    const backButton = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Change type"),
    );
    expect(backButton).not.toBeNull();
    await act(async () => {
      backButton?.click();
    });
    expect(
      document.body.querySelector(
        '[role="listbox"][aria-label="Artifact type"]',
      ),
    ).not.toBeNull();
  });

  async function openAnswerFormat() {
    const create = vi.spyOn(artifacts, "createArtifact").mockResolvedValue({
      artifact_id: "schema",
      artifact_type: "json.schema",
      schema_version: 1,
      created_at: "2026-01-01T00:00:00Z",
      derived_from_artifact_id: null,
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        <ArtifactEditorDialog
          session={{ kind: "create", position: { x: 0, y: 0 } }}
          workspaceId="ws"
          artifactTypes={[artifactType("json.schema", "Answer format", true)]}
          onSaved={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    });

    await act(async () => optionNamed("Answer format")?.click());
    await act(async () => vi.dynamicImportSettled());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const name = dialog.querySelector<HTMLInputElement>(
      'input[aria-label="Format name"]',
    )!;
    return { create, dialog, name };
  }

  async function pressEnter(target: HTMLElement, keys: KeyboardEventInit) {
    const event = new KeyboardEvent("keydown", {
      ...keys,
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      target.dispatchEvent(event);
    });
    return event;
  }

  it.each([
    ["Ctrl", { ctrlKey: true }],
    ["Cmd", { metaKey: true }],
  ] as const)(
    "saves Answer format once on %s+Enter in the dialog",
    async (_, keys) => {
      const { create, name } = await openAnswerFormat();
      await act(async () => {
        name.focus();
        setInputValue(name, "Invoice");
      });

      const event = await pressEnter(name, keys);

      expect(create).toHaveBeenCalledOnce();
      expect(event.defaultPrevented).toBe(true);
      const { payload } = create.mock.calls[0]![1];
      expect(JSON.parse(payload.value as string).title).toBe("Invoice");
    },
  );

  it.each(["dialog", "menu", "listbox"])(
    "leaves Answer format unsaved while another %s is open",
    async (role) => {
      const { create, name } = await openAnswerFormat();
      await act(async () => name.focus());
      const popup = document.createElement("div");
      popup.setAttribute("role", role);
      popup.setAttribute("data-open", "");
      document.body.append(popup);

      const event = await pressEnter(name, { ctrlKey: true });

      expect(create).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    },
  );

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    "leaves Cmd+Enter to the IME in Answer format (%j)",
    async (composition) => {
      const { create, name } = await openAnswerFormat();
      await act(async () => name.focus());

      const event = await pressEnter(name, { metaKey: true, ...composition });

      expect(create).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    },
  );

  it("leaves Cmd+Enter to the Type combobox in Answer format", async () => {
    const { create, dialog } = await openAnswerFormat();
    const add = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent === "Add field",
    )!;
    await act(async () => add.click());
    const field = dialog.querySelector<HTMLInputElement>(
      'input[aria-label="Name for field 1"]',
    )!;
    await act(async () => setInputValue(field, "amount"));
    const type = dialog.querySelector<HTMLElement>(
      '[role="combobox"][aria-label="Type for amount"]',
    )!;
    await act(async () => type.focus());

    await pressEnter(type, { metaKey: true });

    expect(create).not.toHaveBeenCalled();
  });

  it("opens Answer format in Fields and gives the schema editor the only mode toggle", async () => {
    await openAnswerFormat();
    const modes = document.body.querySelector(
      '[aria-label="Schema editor mode"]',
    );
    expect(
      modes?.querySelector('[role="radio"][aria-checked="true"]')?.textContent,
    ).toBe("Fields");
    expect(
      document.body.querySelector('[aria-label="Editor mode"]'),
    ).toBeNull();
    expect(document.body.textContent).not.toContain("Raw JSON");
    expect(
      document.body.querySelector('input[aria-label="Format name"]'),
    ).not.toBeNull();
    const jsonMode = Array.from(
      modes?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [],
    ).find((radio) => radio.textContent === "JSON");
    await act(async () => jsonMode?.click());
    expect(
      document.body.querySelector('textarea[aria-label="Schema JSON"]'),
    ).not.toBeNull();
  });

  it("shows a type that cannot be started from nothing as not supported", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        <ArtifactEditorDialog
          session={{ kind: "create", position: { x: 0, y: 0 } }}
          workspaceId="ws"
          artifactTypes={[
            artifactType("text.markdown", "Markdown", true),
            artifactType("html.page", "Web page", true),
          ]}
          onSaved={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    });
    const options = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ].map((option) => [option.textContent?.trim(), option.disabled]);
    expect(options).toEqual([
      ["Web page (not supported yet)", true],
      ["Markdown", false],
    ]);
  });
});
