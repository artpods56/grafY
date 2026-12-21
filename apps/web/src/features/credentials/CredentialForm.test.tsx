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
  it("only offers curation for a provider that advertises the field", () => {
    const container = mount([
      { kind: "label_studio", fields: ["base_url"] },
      { kind: "openai_compatible", fields: [], curatableFields: ["model"] },
    ]);
    click(button(container, "Add credential"));
    click(
      container.querySelector(
        '[data-provider-choice="label_studio:label_studio"]',
      ),
    );
    expect(container.textContent).not.toContain("Curated models");
    click(button(container, "Providers"));
    click(
      container.querySelector(
        '[data-provider-choice="openai_compatible:openai"]',
      ),
    );
    expect(container.textContent).toContain("Curated models");
    expect(container.textContent).toContain("All models");
    expect(button(container, "Load provider catalog")?.disabled).toBe(true);
  });

  it("selects, clears, and submits models loaded from the candidate provider catalog", async () => {
    const container = mount([
      {
        kind: "openai_compatible",
        fields: ["base_url"],
        curatableFields: ["model"],
      },
    ]);
    click(button(container, "Add credential"));
    click(
      container.querySelector(
        '[data-provider-choice="openai_compatible:openrouter"]',
      ),
    );

    const loadButton = button(container, "Load provider catalog");
    expect(loadButton).not.toBeUndefined();
    expect(loadButton?.disabled).toBe(true);
    expect(
      container.querySelector('input[aria-label="Custom model ID"]'),
    ).toBeNull();

    type(
      container.querySelector<HTMLInputElement>('input[name="value"]'),
      "sk-or-test-key",
    );
    expect(button(container, "Load provider catalog")?.disabled).toBe(false);

    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          status: "ok",
          options: [
            { value: "anthropic/claude-3.7-sonnet", label: null },
            { value: "google/gemini-2.5-flash", label: null },
          ],
          total_count: 2,
          truncated: false,
          curated: false,
          message: null,
        }),
      )
      .mockResolvedValueOnce(Response.json({}, { status: 500 }));
    vi.stubGlobal("fetch", fetcher);

    await React.act(async () =>
      button(container, "Load provider catalog")?.click(),
    );
    expect(String(fetcher.mock.calls[0]?.[0])).toContain(
      "/credentials/field-options/model",
    );
    const catalogReq = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    expect(catalogReq).toEqual({
      provider_kind: "openai_compatible",
      value: "sk-or-test-key",
      config: { base_url: "https://openrouter.ai/api/v1" },
    });
    expect(container.textContent).toContain("anthropic/claude-3.7-sonnet");

    const checkboxes = container.querySelectorAll('[role="checkbox"]');
    click(checkboxes[0] ?? null);
    expect(container.textContent).toContain("1 selected");
    click(button(container, "Use all models"));
    expect(container.textContent).toContain("All models");

    click(checkboxes[1] ?? null);
    await React.act(async () => button(container, "Verify & save")?.click());
    const createReq = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    expect(createReq.field_option_filters).toEqual({
      model: ["google/gemini-2.5-flash"],
    });
  });

  it("submits an empty curated selection as no models rather than all", async () => {
    const container = mount([
      {
        kind: "openai_compatible",
        fields: ["base_url"],
        curatableFields: ["model"],
      },
    ]);
    click(button(container, "Add credential"));
    click(
      container.querySelector(
        '[data-provider-choice="openai_compatible:openrouter"]',
      ),
    );
    type(
      container.querySelector<HTMLInputElement>('input[name="value"]'),
      "sk-or-test-key",
    );

    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        status: "ok",
        options: [{ value: "anthropic/claude-3.7-sonnet", label: null }],
        total_count: 1,
        truncated: false,
        curated: false,
        message: null,
      }),
    );
    vi.stubGlobal("fetch", fetcher);

    await React.act(async () =>
      button(container, "Load provider catalog")?.click(),
    );
    const checkbox = container.querySelector('[role="checkbox"]');
    click(checkbox);
    expect(container.textContent).toContain("1 selected");
    click(checkbox);
    expect(container.textContent).toContain("None selected");
    expect(button(container, "Use all models")).not.toBeUndefined();

    await React.act(async () => button(container, "Verify & save")?.click());
    const createReq = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    expect(createReq.field_option_filters).toEqual({ model: [] });
  });

  it("goes straight to the key for a provider with no presets", () => {
    const container = mount([{ kind: "mistral", fields: [] }]);
    click(button(container, "Add credential"));
    expect(container.querySelector("[data-provider-choice]")).toBeNull();
    const form = container.querySelector("form");
    expect(form?.getAttribute("data-provider-preset")).toBe("mistral");
    expect(form?.textContent).toContain("Mistral");
    // Nowhere to go back to: the form closes itself with Cancel.
    expect(container.querySelector("[data-credential-back]")).toBeNull();
    expect(button(container, "Test")).toBeUndefined();
    expect(container.querySelector('input[name="base_url"]')).toBeNull();
    const key = container.querySelector<HTMLInputElement>(
      'input[name="value"]',
    );
    expect(key?.type).toBe("password");
    expect(key?.autocomplete).toBe("off");
    expect(key?.hasAttribute("data-1p-ignore")).toBe(true);
  });

  it("lays every provider out as a tile and fixes a preset's endpoint", async () => {
    const container = mount([
      { kind: "mistral", fields: [] },
      { kind: "openai_compatible", fields: [] },
    ]);
    click(button(container, "Add credential"));
    const tiles = [...container.querySelectorAll("[data-provider-choice]")];
    expect(tiles.map((tile) => tile.textContent)).toEqual([
      "MistralMistral AI platform",
      "OpenRouter200+ models, one key",
      "OpenAIOpenAI platform",
      "AnthropicClaude models",
      "GeminiGoogle AI Studio",
      "MistralMistral AI platform",
      "DeepSeekDeepSeek platform",
      "GroqFast inference",
      "xAIGrok models",
      "OllamaOllama Cloud",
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
    // A known provider's endpoint is its own: there is nothing to edit.
    expect(container.querySelector('[aria-label="Edit endpoint"]')).toBeNull();
    expect(container.querySelector('input[type="url"]')).toBeNull();
    // The endpoint is said beside the provider's name, not as a field.
    expect(
      container.querySelector('[data-credential-url="fixed"]')?.textContent,
    ).toBe("https://generativelanguage.googleapis.com/v1beta/openai");
    // One way back, and nothing else to press but the save.
    expect(
      [...container.querySelectorAll("[data-credential-back]")].map(
        (item) => item.textContent,
      ),
    ).toEqual(["Providers"]);
    expect(button(container, "Test")).toBeUndefined();
    type(container.querySelector<HTMLInputElement>('input[name="value"]'), "k");

    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json(
        {
          detail: {
            verification: { status: "unreachable", message: "No answer." },
            can_save_unverified: true,
          },
        },
        { status: 422 },
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    await React.act(async () => button(container, "Verify & save")?.click());
    expect(fetcher).toHaveBeenCalledWith(
      "/api/v1/workspaces/workspace/credentials",
      expect.objectContaining({
        body: expect.stringContaining(
          '"base_url":"https://generativelanguage.googleapis.com/v1beta/openai"',
        ),
      }),
    );

    // An unreachable provider leaves the key to be saved on purpose.
    expect(container.textContent).toContain("No answer.");
    expect(button(container, "Save anyway")).toBeDefined();

    // Back to the tiles, and Custom opens its endpoint from the start.
    click(button(container, "Providers"));
    expect(
      container
        .querySelector('[data-provider-choice][aria-pressed="true"]')
        ?.getAttribute("data-provider-choice"),
    ).toBe("openai_compatible:gemini");
    click(
      container.querySelector(
        '[data-provider-choice="openai_compatible:custom"]',
      ),
    );
    expect(
      container.querySelector<HTMLInputElement>('input[name="base_url"]')
        ?.value,
    ).toBe("");
    click(button(container, "Cancel"));
    expect(button(container, "Add credential")).toBeDefined();
  });

  it("asks for a typed endpoint first and names an unnamed key after its host", async () => {
    const container = mount([{ kind: "openai_compatible", fields: [] }]);
    click(button(container, "Add credential"));
    click(
      container.querySelector(
        '[data-provider-choice="openai_compatible:custom"]',
      ),
    );
    const names = [...container.querySelectorAll("form input")].map((input) =>
      input.getAttribute("name"),
    );
    expect(names).toEqual(["base_url", "value", "label"]);
    type(
      container.querySelector<HTMLInputElement>('input[name="base_url"]'),
      "https://gateway.lab.example.org/v1",
    );
    type(container.querySelector<HTMLInputElement>('input[name="value"]'), "k");
    expect(
      container.querySelector<HTMLInputElement>('input[name="label"]')
        ?.placeholder,
    ).toBe("gateway.lab.example.org");

    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}, { status: 500 }));
    vi.stubGlobal("fetch", fetcher);
    await React.act(async () => button(container, "Verify & save")?.click());
    const sent = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    expect(sent.label).toBe("gateway.lab.example.org");
  });
});
