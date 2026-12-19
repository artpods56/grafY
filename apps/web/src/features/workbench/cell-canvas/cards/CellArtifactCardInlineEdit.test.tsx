// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  createArtifact: vi.fn(),
  fetchCardText: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/artifacts")>();
  return {
    ...actual,
    createArtifact: apiMocks.createArtifact,
  };
});

vi.mock(
  "../../artifacts/artifact-renderers/card-text",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../artifacts/artifact-renderers/card-text")
      >();
    return {
      ...actual,
      fetchCardText: apiMocks.fetchCardText,
    };
  },
);

import type { ArtifactRef } from "@/lib/api";
import type { ArtifactCardSurfaceData } from "../cell-contracts";
import type { CellCardModel } from "../cell-model";
import { CellArtifactCard } from "./CellArtifactCard";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

const TEXT_ARTIFACT: ArtifactRef = {
  artifact_id: "art-text-1",
  artifact_type: "scalar.text",
  schema_version: 1,
};

function textCard(title = "Text"): CellCardModel {
  return {
    id: "artifact-viewer-1",
    kind: "artifact",
    title,
    subtitle: "Text",
    col: 0,
    row: 0,
    widthCells: 11,
    heightCells: 6,
    ports: [
      {
        id: "artifact",
        name: "artifact",
        direction: "output",
        rowOffset: 5,
        artifactTypeId: "scalar.text",
        shape: "one",
      },
    ],
    resizable: true,
  };
}

function textSurface(
  overrides: Partial<ArtifactCardSurfaceData> = {},
): ArtifactCardSurfaceData {
  return {
    kind: "artifact",
    previewKind: "text",
    artifactTypeId: "scalar.text",
    typeLabel: "Text",
    workspaceId: "ws-1",
    artifact: TEXT_ARTIFACT,
    authorable: true,
    ...overrides,
  };
}

function setInputValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("CellArtifactCard inline text editing and renaming", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    apiMocks.fetchCardText.mockReset();
    apiMocks.createArtifact.mockReset();
    apiMocks.fetchCardText.mockResolvedValue({
      text: JSON.stringify({ value: "Initial instructions" }),
      truncated: false,
      contentType: "application/json",
    });
  });

  afterEach(async () => {
    await React.act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it.each([
    {
      type: "scalar.integer",
      text: '{"value":2}',
      control: "input[type=text]",
      value: "2",
    },
    {
      type: "json.raw",
      text: '{"value":2}',
      control: "textarea",
      value: '{\n  "value": 2\n}',
    },
  ])(
    "opens the inline $type editor through the card preview",
    async ({ type, text, control, value }) => {
      apiMocks.fetchCardText.mockResolvedValue({ text, truncated: false });
      await React.act(async () => {
        root.render(
          <SWRConfig value={{ provider: () => new Map() }}>
            <CellArtifactCard
              card={textCard()}
              surface={textSurface({
                artifactTypeId: type,
                artifact: { ...TEXT_ARTIFACT, artifact_type: type },
              })}
              selected={false}
              dragging={false}
              inlineEditingCardId={textCard().id}
              onInlineArtifactSaved={vi.fn()}
            />
          </SWRConfig>,
        );
      });
      const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        control,
      );
      expect(field?.value).toBe(value);
      expect(document.activeElement).toBe(field);
    },
  );

  it.each(["blur", "Save"])("saves via %s", async (action) => {
    apiMocks.createArtifact.mockResolvedValue({
      artifact_id: "art-text-2",
      artifact_type: "scalar.text",
      schema_version: 1,
    });
    const onInlineArtifactSaved = vi.fn();

    await React.act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <CellArtifactCard
            card={textCard()}
            surface={textSurface()}
            selected={true}
            dragging={false}
            onInlineArtifactSaved={onInlineArtifactSaved}
          />
        </SWRConfig>,
      );
    });

    const textarea = host.querySelector("textarea")!;
    expect(textarea).not.toBeNull();
    expect(textarea.value).toBe("Initial instructions");

    await React.act(async () => {
      textarea.focus();
      setInputValue(textarea, "Updated instructions");
    });
    expect(textarea.value).toBe("Updated instructions");

    const header = host.querySelector("[data-card-header]");
    const save = [...(header?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "Save",
    )!;
    expect(save).toBeDefined();
    if (action === "Save") {
      await React.act(async () => save.focus());
      expect(document.activeElement).toBe(save);
      expect(apiMocks.createArtifact).not.toHaveBeenCalled();
      await React.act(async () => save.click());
    } else {
      await React.act(async () => textarea.blur());
    }

    expect(apiMocks.createArtifact).toHaveBeenCalledTimes(1);
    expect(apiMocks.createArtifact).toHaveBeenCalledWith("ws-1", {
      artifact_type: "scalar.text",
      schema_version: 1,
      payload: { value: "Updated instructions" },
      derived_from_artifact_id: "art-text-1",
    });
    expect(onInlineArtifactSaved).toHaveBeenCalledWith("artifact-viewer-1", {
      artifact_id: "art-text-2",
      artifact_type: "scalar.text",
      schema_version: 1,
      content_hash: null,
    });
  });

  it.each(["Escape", "Cancel"])("cancels via %s", async (action) => {
    const onInlineArtifactSaved = vi.fn();

    await React.act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <CellArtifactCard
            card={textCard()}
            surface={textSurface()}
            selected={true}
            dragging={false}
            onInlineArtifactSaved={onInlineArtifactSaved}
          />
        </SWRConfig>,
      );
    });

    const textarea = host.querySelector("textarea")!;
    await React.act(async () => {
      textarea.focus();
      setInputValue(textarea, "Temporary draft");
    });
    if (action === "Cancel") {
      const header = host.querySelector("[data-card-header]");
      const cancel = [...(header?.querySelectorAll("button") ?? [])].find(
        (button) => button.textContent === "Cancel",
      )!;
      expect(cancel).toBeDefined();
      const press = new MouseEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
      });
      cancel.dispatchEvent(press);
      expect(press.defaultPrevented).toBe(true);
      await React.act(async () => cancel.focus());
      expect(document.activeElement).toBe(cancel);
      await React.act(async () => cancel.click());
    } else {
      await React.act(async () => {
        textarea.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
    }

    expect(apiMocks.createArtifact).not.toHaveBeenCalled();
    expect(onInlineArtifactSaved).not.toHaveBeenCalled();
    expect(textarea.value).toBe("Initial instructions");
  });

  it("renames an artifact card inline from its header title pill and clears on blank", async () => {
    const onRename = vi.fn();

    await React.act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <CellArtifactCard
            card={textCard("Text")}
            surface={textSurface()}
            selected={true}
            dragging={false}
            onRename={onRename}
          />
        </SWRConfig>,
      );
    });

    const titlePill = host.querySelector('[data-card-title="selected"]');
    expect(titlePill?.textContent).toBe("Text");

    await React.act(async () => {
      titlePill!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });

    const input = host.querySelector<HTMLInputElement>(
      '[data-card-title-input="true"]',
    );
    expect(input).not.toBeNull();
    expect(input?.placeholder).toBe("Text");

    await React.act(async () => {
      setInputValue(input!, "Prompt Template");
    });
    await React.act(async () => {
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });

    expect(onRename).toHaveBeenCalledWith(
      "artifact-viewer-1",
      "Prompt Template",
    );

    // Re-render with custom title and clear it back to default.
    await React.act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <CellArtifactCard
            card={textCard("Prompt Template")}
            surface={textSurface({ customTitle: "Prompt Template" })}
            selected={true}
            dragging={false}
            onRename={onRename}
          />
        </SWRConfig>,
      );
    });

    const renamedPill = host.querySelector('[data-card-title="selected"]');
    expect(renamedPill?.textContent).toBe("Prompt Template");

    await React.act(async () => {
      renamedPill!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const clearInput = host.querySelector<HTMLInputElement>(
      '[data-card-title-input="true"]',
    )!;
    expect(clearInput.value).toBe("Prompt Template");

    await React.act(async () => {
      setInputValue(clearInput, "   ");
    });
    await React.act(async () => {
      clearInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });

    expect(onRename).toHaveBeenLastCalledWith("artifact-viewer-1", null);
  });
});
