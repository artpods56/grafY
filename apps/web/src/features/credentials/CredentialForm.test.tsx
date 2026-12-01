// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CredentialForm, type CredentialProvider } from "./CredentialForm";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function mount(providers: readonly CredentialProvider[]) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => {
    root.render(
      <CredentialForm
        workspaceId="workspace"
        providers={providers}
        scopes={["personal"]}
        onSaved={async () => {}}
      />,
    );
  });
  return container;
}

function click(element: Element | null | undefined) {
  expect(element).toBeTruthy();
  React.act(() => (element as HTMLElement).click());
}

function button(root: ParentNode, text: string) {
  return [...root.querySelectorAll("button")].find(
    (item) => item.textContent === text,
  );
}

function type(input: HTMLInputElement | null, value: string) {
  expect(input).not.toBeNull();
  React.act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("CredentialForm", () => {
  it("goes straight to the key for a provider with no presets", () => {
    const container = mount([{ kind: "mistral", fields: [] }]);
    click(button(container, "Add credential"));
    expect(container.querySelector("[data-provider-choice]")).toBeNull();
    const form = container.querySelector("form");
    expect(form?.getAttribute("data-provider-preset")).toBe("mistral");
    expect(form?.textContent).toContain("Mistral");
    expect(button(container, "Change")).toBeUndefined();
    expect(container.querySelector('input[name="base_url"]')).toBeNull();
    const key = container.querySelector<HTMLInputElement>(
      'input[name="value"]',
    );
    expect(key?.type).toBe("password");
    expect(key?.autocomplete).toBe("off");
    expect(key?.hasAttribute("data-1p-ignore")).toBe(true);
  });

  it("lays every provider out as a tile and keeps a preset's endpoint quiet until asked", async () => {
    const container = mount([
      { kind: "mistral", fields: [] },
      { kind: "openai_compatible", fields: [] },
    ]);
    click(button(container, "Add credential"));
    const tiles = [...container.querySelectorAll("[data-provider-choice]")];
    expect(tiles.map((tile) => tile.textContent)).toEqual([
      "MistralMistral AI platform",
      "OpenRouter200+ models, one key",
      "OpenAIGPT-4.1, o3, vision",
      "GeminiGoogle AI Studio",
      "OllamaLocal model server",
      "CustomAny compatible endpoint",
    ]);

    click(
      container.querySelector(
        '[data-provider-choice="openai_compatible:gemini"]',
      ),
    );
    const hidden = container.querySelector<HTMLInputElement>(
      'input[name="base_url"]',
    );
    expect(hidden?.type).toBe("hidden");
    expect(hidden?.value).toBe(
      "https://generativelanguage.googleapis.com/v1beta/openai",
    );
    click(container.querySelector('[aria-label="Edit endpoint"]'));
    const url = container.querySelector<HTMLInputElement>(
      'input[name="base_url"]',
    );
    expect(url?.type).toBe("url");
    type(url, "https://gateway.example.org/v1beta/openai");
    type(container.querySelector<HTMLInputElement>('input[name="value"]'), "k");

    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        status: "valid",
        message: "ok",
        account_hint: null,
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    await React.act(async () => button(container, "Test key")?.click());
    expect(fetcher).toHaveBeenCalledWith(
      "/api/v1/me/credentials/verify",
      expect.objectContaining({
        body: expect.stringContaining(
          '"base_url":"https://gateway.example.org/v1beta/openai"',
        ),
      }),
    );

    // Back to the tiles, and Ollama opens its endpoint from the start.
    click(button(container, "Change"));
    click(
      container.querySelector(
        '[data-provider-choice="openai_compatible:ollama"]',
      ),
    );
    expect(
      container.querySelector<HTMLInputElement>('input[name="base_url"]')
        ?.value,
    ).toBe("http://localhost:11434/v1");
    click(button(container, "Cancel"));
    expect(button(container, "Add credential")).toBeDefined();
  });
});
