// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactTypeSpec } from "@/lib/api";

import { ArtifactEditorDialog } from "./ArtifactEditorDialog";
import { filterAndGroupArtifactTypes } from "./artifact-type-picker";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.replaceChildren();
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

describe("ArtifactEditorDialog type picker", () => {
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

  it("opens Answer format in Fields and gives the schema editor the only mode toggle", async () => {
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
