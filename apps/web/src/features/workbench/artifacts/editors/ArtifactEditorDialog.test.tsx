// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactTypeSpec } from "@/lib/api";

import { ArtifactEditorDialog } from "./ArtifactEditorDialog";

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
): ArtifactTypeSpec {
  return {
    key: { id, schema_version: 1 },
    title,
    authorable,
  } as ArtifactTypeSpec;
}

function buttonNamed(name: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === name,
  );
}

describe("ArtifactEditorDialog type picker", () => {
  it("lists the authorable types in the dialog and opens the clicked one", async () => {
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
            artifactType("file.pdf", "PDF document", false),
          ]}
          onSaved={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    });

    // A native popup can land under the pointer and take the opening click.
    expect(document.body.querySelector("select")).toBeNull();
    const group = document.body.querySelector(
      '[role="group"][aria-label="Artifact type"]',
    );
    expect(
      [...(group?.querySelectorAll("button") ?? [])].map(
        (button) => button.textContent,
      ),
    ).toEqual(["Number", "Text"]);

    await act(async () => {
      buttonNamed("Text")?.click();
    });

    expect(document.body.querySelector("textarea")).not.toBeNull();
    expect(
      document.body.querySelector('[aria-label="Artifact type"]'),
    ).toBeNull();
  });
});
