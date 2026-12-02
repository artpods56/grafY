import { describe, expect, it } from "vitest";

import {
  choiceFields,
  credentialHost,
  inferPreset,
  providerChoices,
} from "./provider-presets";

describe("provider presets", () => {
  it("names a saved key's provider from its endpoint", () => {
    const id = (kind: string, url: string | null) => inferPreset(kind, url).id;
    expect(id("openai_compatible", "https://openrouter.ai/api/v1")).toBe(
      "openrouter",
    );
    expect(id("openai_compatible", "https://api.openai.com/v1")).toBe("openai");
    // The server runs a key saved without an endpoint against OpenAI.
    expect(id("openai_compatible", null)).toBe("openai");
    expect(id("openai_compatible", "https://api.anthropic.com/v1")).toBe(
      "anthropic",
    );
    expect(
      id(
        "openai_compatible",
        "https://generativelanguage.googleapis.com/v1beta/openai",
      ),
    ).toBe("gemini");
    expect(id("openai_compatible", "https://api.mistral.ai/v1")).toBe(
      "mistral",
    );
    expect(id("openai_compatible", "https://api.deepseek.com/v1")).toBe(
      "deepseek",
    );
    expect(id("openai_compatible", "https://api.groq.com/openai/v1")).toBe(
      "groq",
    );
    expect(id("openai_compatible", "https://api.x.ai/v1")).toBe("xai");
    expect(id("openai_compatible", "https://ollama.com/v1")).toBe("ollama");
    expect(id("openai_compatible", "https://llm.example.org/v1")).toBe(
      "custom",
    );
    expect(id("openai_compatible", "not a url")).toBe("custom");
    expect(inferPreset("mistral", null)).toMatchObject({
      name: "Mistral",
      icon: "mistral",
    });
    expect(inferPreset("reducto", null).icon).toBe("key");
  });

  it("offers each OpenAI-compatible preset and one tile per other kind", () => {
    const choices = providerChoices([
      { kind: "mistral", fields: [] },
      { kind: "openai_compatible", fields: [] },
    ]);
    expect(choices.map(({ id }) => id)).toEqual([
      "mistral:mistral",
      "openai_compatible:openrouter",
      "openai_compatible:openai",
      "openai_compatible:anthropic",
      "openai_compatible:gemini",
      "openai_compatible:mistral",
      "openai_compatible:deepseek",
      "openai_compatible:groq",
      "openai_compatible:xai",
      "openai_compatible:ollama",
      "openai_compatible:custom",
    ]);
    expect(choiceFields(choices[0]!)).toEqual([]);
    expect(choiceFields(choices[1]!)).toEqual(["base_url"]);
    expect(
      providerChoices([
        { kind: "label_studio", fields: ["label_studio_url"] },
      ]).map(choiceFields),
    ).toEqual([["label_studio_url"]]);
  });

  it("reads a host, or nothing", () => {
    expect(credentialHost("https://openrouter.ai/api/v1")).toBe(
      "openrouter.ai",
    );
    expect(credentialHost("")).toBeNull();
    expect(credentialHost("::")).toBeNull();
  });
});
