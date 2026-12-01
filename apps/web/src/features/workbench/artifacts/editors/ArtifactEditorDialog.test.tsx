// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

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

function authorableType(id: string, title: string): ArtifactTypeSpec {
  return {
    key: { id, schema_version: 1 },
    title,
    authorable: true,
  } as ArtifactTypeSpec;
}

describe("ArtifactEditorDialog create picker", () => {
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
            authorableType("text.markdown", "Markdown"),
            authorableType("html.page", "Web page"),
          ]}
          onSaved={() => {}}
          onClose={() => {}}
        />,
      );
    });
    const options = [...document.body.querySelectorAll("option")].map(
      (option) => [option.textContent, option.disabled],
    );
    expect(options).toEqual([
      ["Choose a type", true],
      ["Markdown", false],
      ["Web page (not supported yet)", true],
    ]);
  });
});
