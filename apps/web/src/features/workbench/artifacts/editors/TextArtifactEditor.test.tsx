// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MARKDOWN_EDITOR } from "./registry";
import {
  TextArtifactEditor,
  textCounts,
  textPayloadValue,
} from "./TextArtifactEditor";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.replaceChildren();
});

describe("text payload helpers", () => {
  it("reads the string value and counts characters and lines", () => {
    expect(textPayloadValue({ value: "Hi\nthere" }, "value")).toBe("Hi\nthere");
    expect(textPayloadValue({ value: 1 }, "value")).toBe("");
    expect(textPayloadValue({ markdown: "# Hi" }, "markdown")).toBe("# Hi");
    expect(textCounts("Hi\nthere")).toEqual({ characters: 8, lines: 2 });
  });
});

describe("TextArtifactEditor", () => {
  it("saves { value } from the textarea", async () => {
    const onSave = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        <TextArtifactEditor
          workspaceId="ws"
          artifactType="scalar.text"
          schemaVersion={1}
          initialPayload={{ value: "Draft" }}
          onSave={onSave}
          onCancel={() => {}}
        />,
      );
    });
    const textarea = container.querySelector("textarea");
    const save = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Save",
    );
    if (!textarea || !save) throw new Error("missing controls");
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(textarea, "Hello");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("5 characters");
    await act(async () => {
      save.click();
    });
    expect(onSave).toHaveBeenCalledWith({ value: "Hello" });
  });

  it("saves an untouched empty markdown artifact as { markdown }", async () => {
    const onSave = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        <TextArtifactEditor
          workspaceId="ws"
          artifactType="text.markdown"
          schemaVersion={1}
          initialPayload={MARKDOWN_EDITOR.createDefaultPayload()}
          onSave={onSave}
          onCancel={() => {}}
        />,
      );
    });
    const save = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Save",
    );
    if (!save) throw new Error("missing controls");
    await act(async () => {
      save.click();
    });
    expect(onSave).toHaveBeenCalledWith({ markdown: "" });
  });

  it("draws the reading surface filling the pane at reading size", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    act(() => {
      root.render(
        <TextArtifactEditor
          workspaceId="ws"
          artifactType="scalar.text"
          schemaVersion={1}
          surface="reading"
          initialPayload={{ value: "Draft" }}
          onSave={() => {}}
          onCancel={() => {}}
        />,
      );
    });
    const rootDiv = container.firstElementChild as HTMLElement;
    // The reading pane hands the editor the pane's full height at reading
    // size; the dialog stays a self-sizing form (root, editor).
    expect(rootDiv.className).toBe("rootReading");
    const textarea = container.querySelector("textarea");
    if (!textarea) throw new Error("missing textarea");
    expect(textarea.className).toBe("control textarea editorReading");
  });

  it("keeps the dialog surface as the self-sizing form", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    act(() => {
      root.render(
        <TextArtifactEditor
          workspaceId="ws"
          artifactType="scalar.text"
          schemaVersion={1}
          initialPayload={{ value: "Draft" }}
          onSave={() => {}}
          onCancel={() => {}}
        />,
      );
    });
    const rootDiv = container.firstElementChild as HTMLElement;
    expect(rootDiv.className).toBe("root");
    const textarea = container.querySelector("textarea");
    if (!textarea) throw new Error("missing textarea");
    expect(textarea.className).toBe("control textarea editor");
  });
});
