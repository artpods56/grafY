import { providerDisplayName } from "./credential-display";

/**
 * Which provider a key belongs to, said the way a person picks one: OpenRouter,
 * OpenAI, Gemini, a local Ollama, or any other OpenAI-compatible endpoint. A
 * preset fills the endpoint so the key is the only thing to paste, and the
 * same table names a saved key back from its `(provider_kind, base_url)`.
 */

/** One vault provider kind, and the settings a key of that kind is bound to. */
export interface CredentialProvider {
  kind: string;
  fields: readonly string[];
  defaults?: Readonly<Record<string, string>>;
  /** Whether the provider can check a key; one that cannot is saved unchecked. */
  supportsVerification?: boolean;
  curatableFields?: readonly string[];
}

export type ProviderIconName =
  | "openrouter"
  | "openai"
  | "anthropic"
  | "gemini"
  | "mistral"
  | "deepseek"
  | "groq"
  | "xai"
  | "ollama"
  | "globe"
  | "server"
  | "key";

export interface ProviderPreset {
  id: string;
  providerKind: string;
  name: string;
  description: string;
  icon: ProviderIconName;
  /** The endpoint the key is bound to; `null` when the kind has none of its own. */
  baseUrl: string | null;
  /** What the provider's keys start with, as the key field's placeholder. */
  keyHint?: string;
  /** The endpoint is typed in: a local server or any endpoint. Otherwise the preset's endpoint is fixed. */
  editUrl: boolean;
}

/** The field an OpenAI-compatible key is bound to, owned by the credential. */
export const BASE_URL_FIELD = "base_url";

const OPENAI_COMPATIBLE = "openai_compatible";

/** The endpoint the server assumes for an OpenAI-compatible key saved without one. */
const OPENAI_BASE_URL = "https://api.openai.com/v1";

export const OPENAI_COMPATIBLE_PRESETS: readonly ProviderPreset[] = [
  {
    id: "openrouter",
    providerKind: OPENAI_COMPATIBLE,
    name: "OpenRouter",
    description: "200+ models, one key",
    icon: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    keyHint: "sk-or-…",
    editUrl: false,
  },
  {
    id: "openai",
    providerKind: OPENAI_COMPATIBLE,
    name: "OpenAI",
    description: "OpenAI platform",
    icon: "openai",
    baseUrl: OPENAI_BASE_URL,
    keyHint: "sk-proj-…",
    editUrl: false,
  },
  {
    id: "anthropic",
    providerKind: OPENAI_COMPATIBLE,
    name: "Anthropic",
    description: "Claude models",
    icon: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    keyHint: "sk-ant-…",
    editUrl: false,
  },
  {
    id: "gemini",
    providerKind: OPENAI_COMPATIBLE,
    name: "Gemini",
    description: "Google AI Studio",
    icon: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyHint: "AIza…",
    editUrl: false,
  },
  {
    id: "mistral",
    providerKind: OPENAI_COMPATIBLE,
    name: "Mistral",
    description: "Mistral AI platform",
    icon: "mistral",
    baseUrl: "https://api.mistral.ai/v1",
    editUrl: false,
  },
  {
    id: "deepseek",
    providerKind: OPENAI_COMPATIBLE,
    name: "DeepSeek",
    description: "DeepSeek platform",
    icon: "deepseek",
    baseUrl: "https://api.deepseek.com/v1",
    editUrl: false,
  },
  {
    id: "groq",
    providerKind: OPENAI_COMPATIBLE,
    name: "Groq",
    description: "Fast inference",
    icon: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
    keyHint: "gsk_…",
    editUrl: false,
  },
  {
    id: "xai",
    providerKind: OPENAI_COMPATIBLE,
    name: "xAI",
    description: "Grok models",
    icon: "xai",
    baseUrl: "https://api.x.ai/v1",
    keyHint: "xai-…",
    editUrl: false,
  },
  {
    id: "ollama",
    providerKind: OPENAI_COMPATIBLE,
    name: "Ollama",
    description: "Ollama Cloud",
    icon: "ollama",
    baseUrl: "https://ollama.com/v1",
    editUrl: false,
  },
  {
    id: "custom",
    providerKind: OPENAI_COMPATIBLE,
    name: "Custom",
    description: "Any compatible endpoint",
    icon: "globe",
    baseUrl: "",
    editUrl: true,
  },
];

const KIND_ICON: Readonly<Record<string, ProviderIconName>> = {
  mistral: "mistral",
};

const KIND_DESCRIPTION: Readonly<Record<string, string>> = {
  mistral: "Mistral AI platform",
  reducto: "Document parsing",
  label_studio: "Labelling service",
  litellm: "LiteLLM gateway",
  s3: "Object storage",
};

/** A kind with no presets of its own, as a single choice. */
function kindPreset(kind: string): ProviderPreset {
  return {
    id: kind,
    providerKind: kind,
    name: providerDisplayName(kind),
    description: KIND_DESCRIPTION[kind] ?? "Provider key",
    icon: KIND_ICON[kind] ?? "key",
    baseUrl: null,
    editUrl: false,
  };
}

/** The choices a kind offers: its presets, or the kind itself. */
export function providerPresets(kind: string): readonly ProviderPreset[] {
  return kind === OPENAI_COMPATIBLE
    ? OPENAI_COMPATIBLE_PRESETS
    : [kindPreset(kind)];
}

/**
 * Which providers a key of this kind can be, said to someone choosing one:
 * `Works with OpenRouter, OpenAI, Gemini, Ollama and other compatible
 * providers`, or just the provider's name.
 */
export function providerSummary(kind: string): string {
  const names = providerPresets(kind)
    .filter((preset) => preset.id !== "custom")
    .map((preset) => preset.name);
  if (kind !== OPENAI_COMPATIBLE) return names[0] ?? providerDisplayName(kind);
  return `Works with ${names.join(", ")} and other compatible providers`;
}

/** `https://openrouter.ai/api/v1` → `openrouter.ai`; nothing for a bad URL. */
export function credentialHost(baseUrl: string | null | undefined) {
  if (!baseUrl) return null;
  try {
    return new URL(baseUrl).host || null;
  } catch {
    return null;
  }
}

/**
 * The preset a saved key came from. An OpenAI-compatible key with no endpoint
 * runs against OpenAI; known providers match by host; any other endpoint is
 * Custom.
 */
export function inferPreset(
  providerKind: string,
  baseUrl: string | null | undefined,
): ProviderPreset {
  if (providerKind !== OPENAI_COMPATIBLE) return kindPreset(providerKind);
  const host = credentialHost(baseUrl ?? OPENAI_BASE_URL);
  const custom = OPENAI_COMPATIBLE_PRESETS.find(({ id }) => id === "custom")!;
  if (!host) return custom;
  for (const preset of OPENAI_COMPATIBLE_PRESETS) {
    if (preset.id === "custom") continue;
    if (credentialHost(preset.baseUrl) === host) return preset;
  }
  return custom;
}

/** One tile of the add flow's first step: a preset of one vault provider. */
export interface ProviderChoice {
  id: string;
  provider: CredentialProvider;
  preset: ProviderPreset;
}

export function providerChoices(
  providers: readonly CredentialProvider[],
): ProviderChoice[] {
  return providers.flatMap((provider) =>
    providerPresets(provider.kind).map((preset) => ({
      id: `${provider.kind}:${preset.id}`,
      provider,
      preset,
    })),
  );
}

/**
 * The settings a choice's key is bound to: the preset's endpoint first, then
 * whatever else the provider's nodes depend on.
 */
export function choiceFields(choice: ProviderChoice): string[] {
  const fields = choice.provider.fields;
  if (choice.preset.baseUrl === null) return [...fields];
  return [
    BASE_URL_FIELD,
    ...fields.filter((field) => field !== BASE_URL_FIELD),
  ];
}
