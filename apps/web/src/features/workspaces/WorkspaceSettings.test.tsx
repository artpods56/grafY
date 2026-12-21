// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CatalogPack,
  Credential,
  PersonalAccessToken,
  PersonalAccessTokenCreated,
  Workspace,
} from "@/lib/api";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  listPacks: vi.fn(),
  setPack: vi.fn(),
  request: vi.fn(),
  listCredentials: vi.fn(),
  deleteCredential: vi.fn(),
  reverifyCredential: vi.fn(),
  updateCredential: vi.fn(),
  listCredentialFieldOptions: vi.fn(),
  createToken: vi.fn(),
  listTokens: vi.fn(),
  revokeToken: vi.fn(),
  clipboardWrite: vi.fn(),
  workspace: null as Workspace | null,
}));

vi.mock("@/lib/api", () => ({
  workspacePacksPath: (id: string) => `/v1/workspaces/${id}/packs`,
  listWorkspacePacks: mocks.listPacks,
  setWorkspacePack: mocks.setPack,
  listCredentials: mocks.listCredentials,
  deleteCredential: mocks.deleteCredential,
  reverifyCredential: mocks.reverifyCredential,
  updateCredential: mocks.updateCredential,
  listCredentialFieldOptions: mocks.listCredentialFieldOptions,
  createPersonalAccessToken: mocks.createToken,
  listPersonalAccessTokens: mocks.listTokens,
  revokePersonalAccessToken: mocks.revokeToken,
}));

vi.mock("@/lib/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/client")>()),
  request: mocks.request,
}));

vi.mock("./workspace-context", () => ({
  useWorkspaceContext: () => ({ workspace: mocks.workspace }),
  workspaceCanManageMembers: (workspace: Workspace) =>
    workspace.capabilities.includes("manage_members"),
  workspaceDisplayName: (workspace: Workspace) => workspace.name,
}));

vi.mock("./WorkspaceMembersDialog", () => ({
  WorkspaceMembersSection: () => <p>Members list</p>,
}));

import {
  WorkspaceSettings,
  type WorkspaceSettingsSection,
} from "./WorkspaceSettings";

const ALL_SECTIONS: readonly WorkspaceSettingsSection[] = [
  "general",
  "packs",
  "keys",
  "members",
  "tokens",
  "mcp",
];

const roots = new Set<Root>();

function workspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: "workspace-1",
    name: "Operations",
    slug: "operations",
    kind: "shared",
    role: "owner",
    capabilities: [
      "view_project",
      "view_artifacts",
      "view_runs",
      "view_runs",
      "view_runs",
      "create_project",
      "edit_project",
      "checkpoint_project",
      "start_run",
      "cancel_run",
      "manage_secrets",
      "edit_project",
      "manage_members",
      "manage_packs",
    ],
    ...overrides,
  };
}

function token(
  overrides: Partial<PersonalAccessToken> = {},
): PersonalAccessToken {
  return {
    id: "token-1",
    workspace_id: "workspace-1",
    public_prefix: "nrt_existing",
    label: "Existing publisher",
    scopes: ["edit_project"],
    created_at: "2026-09-01T09:00:00Z",
    last_used_at: null,
    expires_at: "2026-09-20T09:00:00Z",
    revoked_at: null,
    ...overrides,
  };
}

function credential(overrides: Partial<Credential> = {}): Credential {
  return {
    id: "team-key",
    provider_kind: "openai_compatible",
    label: "Team key",
    key_hint: "••••abcd",
    usable: true,
    supports_verification: true,
    verification_status: "valid",
    verification_message: null,
    verification_hint: null,
    verified_at: null,
    created_at: "2026-09-01T10:00:00Z",
    updated_at: "2026-09-01T10:00:00Z",
    ...overrides,
  };
}

/** Every section body at once, as the old single Settings page drew them. */
async function renderSettings(
  cache = new Map<string, { data?: unknown }>(),
  sections: readonly WorkspaceSettingsSection[] = ALL_SECTIONS,
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  await React.act(async () => {
    root.render(
      <SWRConfig
        value={{
          provider: () => cache,
          dedupingInterval: 0,
          revalidateOnFocus: false,
        }}
      >
        {sections.map((section) => (
          <WorkspaceSettings key={section} section={section} />
        ))}
      </SWRConfig>,
    );
  });
  return container;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

afterEach(async () => {
  for (const root of roots) {
    await React.act(async () => root.unmount());
  }
  roots.clear();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.clearAllMocks();
});

beforeEach(() => {
  mocks.workspace = workspace();
  mocks.listTokens.mockResolvedValue([token()]);
  mocks.listPacks.mockResolvedValue([]);
  mocks.listCredentials.mockResolvedValue([]);
  mocks.revokeToken.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: mocks.clipboardWrite },
  });
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

const essentials: CatalogPack = {
  slug: "essentials",
  title: "Essentials",
  description: "Import tables and work with images.",
  always_on: true,
  subscribed: true,
  operator_count: 8,
  provider_count: 0,
  includes_project_graphs: false,
};
const maps: CatalogPack = {
  ...essentials,
  slug: "maps",
  title: "Maps & GIS",
  description: "Assemble map layers.",
  always_on: false,
  subscribed: false,
  operator_count: 10,
};

function packSwitch(container: HTMLElement, title: string): HTMLElement {
  const control = [
    ...container.querySelectorAll<HTMLElement>('[role="switch"]'),
  ].find((element) => {
    const label = element.getAttribute("aria-labelledby");
    return label && document.getElementById(label)?.textContent === title;
  });
  if (!control) throw new Error(`Expected pack switch for ${title}`);
  return control;
}

describe("WorkspaceSettings", () => {
  it("updates a Pack subscription and refreshes the Workspace node registry", async () => {
    mocks.listPacks.mockResolvedValue([essentials, maps]);
    mocks.setPack.mockImplementation(async () => {
      const subscribed = { ...maps, subscribed: true };
      mocks.listPacks.mockResolvedValue([essentials, subscribed]);
      return subscribed;
    });
    const registry = {
      packs: [essentials, { ...maps, subscribed: true }],
      plugins: [],
      nodes: [],
      artifact_types: [],
      artifact_conversions: [],
    };
    mocks.request.mockResolvedValue(registry);
    const cache = new Map<string, { data?: unknown }>();
    const container = await renderSettings(cache);
    expect(container.querySelector("#tool-packs")?.textContent).toContain(
      "Always on",
    );
    const required = packSwitch(container, "Essentials");
    expect(required.getAttribute("aria-checked")).toBe("true");
    expect(required.hasAttribute("data-disabled")).toBe(true);

    const optional = packSwitch(container, "Maps & GIS");
    expect(optional.getAttribute("aria-checked")).toBe("false");
    await React.act(async () => optional.click());

    expect(mocks.setPack).toHaveBeenCalledWith("workspace-1", "maps", {
      subscribed: true,
    });
    expect(cache.get("/v1/workspaces/workspace-1/nodes")?.data).toEqual(
      registry,
    );
    expect(optional.getAttribute("aria-checked")).toBe("true");
  });

  it("shows read-only Pack subscriptions to members without manage_packs", async () => {
    mocks.workspace = workspace({
      role: "editor",
      capabilities: ["view_project"],
    });
    mocks.listPacks.mockResolvedValue([essentials, maps]);
    const container = await renderSettings();
    const optional = packSwitch(container, "Maps & GIS");
    expect(optional.hasAttribute("data-disabled")).toBe(true);
    await React.act(async () => optional.click());
    expect(mocks.setPack).not.toHaveBeenCalled();
  });

  it("lists a Workspace credential and re-verifies it from Settings", async () => {
    const row: Credential = {
      id: "provider-key",
      provider_kind: "mistral",
      label: "My OCR key",
      key_hint: "••••1234",
      usable: true,
      supports_verification: true,
      verification_status: "unverified",
      verification_message: null,
      verification_hint: null,
      verified_at: null,
      created_at: "2026-09-01T10:00:00Z",
      updated_at: "2026-09-01T10:00:00Z",
    };
    mocks.listCredentials.mockResolvedValue([row]);
    mocks.reverifyCredential.mockResolvedValue({
      ...row,
      verification_status: "valid",
      verification_message: "Verified Mistral key.",
    });
    const container = await renderSettings();
    const panel = container.querySelector("#keys");
    expect(panel?.textContent).toContain("My OCR key");
    expect(panel?.textContent).toContain("Mistral");
    expect(panel?.textContent).toContain("••••1234");
    expect(panel?.textContent).toContain("Unverified");
    const reverify = panel?.querySelector<HTMLButtonElement>(
      '[aria-label="Re-verify My OCR key"]',
    );
    expect(reverify).not.toBeNull();
    await React.act(async () => reverify?.click());
    expect(mocks.reverifyCredential).toHaveBeenCalledWith(
      "workspace-1",
      "provider-key",
    );
    expect(panel?.textContent).toContain("Verified Mistral key.");
  });

  it("adds a credential from provider tiles built from the node registry", async () => {
    const secret = (
      provider_kind: string,
      curatable_fields: string[] = [],
    ) => ({
      name: "api_key",
      title: "API key",
      provider_kind,
      config_dependencies: [],
      supports_verification: true,
      curatable_fields,
    });
    const cache = new Map<string, { data?: unknown }>();
    cache.set("/v1/workspaces/workspace-1/nodes", {
      data: {
        packs: [],
        plugins: [],
        nodes: [
          {
            operator_id: "llm.ask",
            secret_inputs: [secret("openai_compatible", ["model"])],
          },
          { operator_id: "ocr.mistral", secret_inputs: [secret("mistral")] },
        ],
        artifact_types: [],
        artifact_conversions: [],
      },
    });
    mocks.listCredentials.mockResolvedValue([
      credential({ base_url: "https://openrouter.ai/api/v1" }),
    ]);
    const container = await renderSettings(cache);
    const shared = container.querySelector("#keys")!;
    // A saved key names the preset its endpoint belongs to.
    const row = shared.querySelector('[data-credential-row="team-key"]');
    expect(
      row?.querySelector('[data-provider-icon="openrouter"]'),
    ).not.toBeNull();
    expect(row?.textContent).toContain("OpenRouter");
    expect(row?.textContent).toContain("openrouter.ai");

    const add = [...shared.querySelectorAll("button")].find(
      (button) => button.textContent === "Add credential",
    );
    await React.act(async () => add?.click());
    expect(
      [...shared.querySelectorAll("[data-provider-choice]")].map((tile) =>
        tile.getAttribute("data-provider-choice"),
      ),
    ).toEqual([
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
    await React.act(async () =>
      shared
        .querySelector<HTMLButtonElement>(
          '[data-provider-choice="openai_compatible:openrouter"]',
        )
        ?.click(),
    );
    const form = shared.querySelector('form[aria-label="Add credential"]');
    expect(form?.getAttribute("data-provider-preset")).toBe("openrouter");
    expect(form?.textContent).toContain("Curated models");
    // A key made in a Workspace belongs to it: no "who can use it" choice.
    expect(
      form?.querySelector('[aria-label="Who can use this key"]'),
    ).toBeNull();
    expect(
      form?.querySelector('[data-credential-url="fixed"]')?.textContent,
    ).toContain("https://openrouter.ai/api/v1");
  });

  it("deletes a credential only after an inline confirm", async () => {
    mocks.listCredentials.mockResolvedValue([credential()]);
    mocks.deleteCredential.mockResolvedValue(undefined);
    const container = await renderSettings();
    const panel = container.querySelector("#keys")!;
    expect(panel.textContent).toContain("only owners can change them");
    await React.act(async () =>
      panel
        .querySelector<HTMLButtonElement>('[aria-label="Delete Team key"]')
        ?.click(),
    );
    expect(mocks.deleteCredential).not.toHaveBeenCalled();
    const cancel = [...panel.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel",
    );
    await React.act(async () => cancel?.click());
    expect(panel.textContent).not.toContain("Confirm delete");
    await React.act(async () =>
      panel
        .querySelector<HTMLButtonElement>('[aria-label="Delete Team key"]')
        ?.click(),
    );
    const confirm = [...panel.querySelectorAll("button")].find(
      (button) => button.textContent === "Confirm delete",
    );
    await React.act(async () => confirm?.click());
    expect(mocks.deleteCredential).toHaveBeenCalledWith(
      "workspace-1",
      "team-key",
    );
  });

  it("renames and rotates a credential inline", async () => {
    mocks.listCredentials.mockResolvedValue([credential()]);
    mocks.updateCredential.mockResolvedValue(
      credential({
        label: "Ops key",
        verification_message: "Rotated and verified.",
      }),
    );
    const container = await renderSettings();
    const panel = container.querySelector("#keys")!;
    await React.act(async () =>
      panel
        .querySelector<HTMLButtonElement>('[aria-label="Edit Team key"]')
        ?.click(),
    );
    const form = panel.querySelector<HTMLFormElement>(
      'form[aria-label="Edit Team key"]',
    )!;
    expect(form).not.toBeNull();
    await React.act(async () => {
      setInputValue(
        form.querySelector<HTMLInputElement>('input[name="label"]')!,
        "Ops key",
      );
      setInputValue(
        form.querySelector<HTMLInputElement>('input[name="value"]')!,
        "new-secret",
      );
    });
    await React.act(async () =>
      form.querySelector<HTMLButtonElement>('button[type="submit"]')?.click(),
    );
    expect(mocks.updateCredential).toHaveBeenCalledWith(
      "workspace-1",
      "team-key",
      {
        label: "Ops key",
        value: "new-secret",
        verify: true,
        save_if_unverified: false,
      },
    );
    expect(panel.textContent).toContain("Rotated and verified.");
    expect(panel.querySelector('form[aria-label="Edit Team key"]')).toBeNull();
  });

  it("searches a saved credential's provider catalog and saves a cleared selection", async () => {
    mocks.listCredentials.mockResolvedValue([
      credential({
        curatable_fields: ["model"],
        field_option_filters: { model: ["custom/legacy"] },
      }),
    ]);
    mocks.listCredentialFieldOptions.mockResolvedValue({
      status: "ok",
      options: [
        { value: "model-a", label: "Alpha" },
        { value: "model-b", label: "Beta" },
      ],
      total_count: 2,
      truncated: false,
      curated: false,
    });
    mocks.updateCredential.mockResolvedValue(credential());
    const container = await renderSettings();
    const panel = container.querySelector("#keys")!;
    await React.act(async () =>
      panel
        .querySelector<HTMLButtonElement>('[aria-label="Edit Team key"]')
        ?.click(),
    );
    const form = panel.querySelector<HTMLFormElement>("form");
    if (!form) throw new Error("Missing credential edit form");
    const button = (text: string) =>
      [...form.querySelectorAll("button")].find(
        (item) => item.textContent === text,
      );
    await React.act(async () => button("Load provider catalog")?.click());
    expect(mocks.listCredentialFieldOptions).toHaveBeenCalledWith(
      "workspace-1",
      "team-key",
      "model",
    );
    const search = form.querySelector<HTMLInputElement>(
      'input[aria-label="Search models"]',
    );
    if (!search) throw new Error("Missing catalog search");
    await React.act(async () => setInputValue(search, "Beta"));
    expect(form.textContent).not.toContain("Alpha");
    expect(form.textContent).toContain("Beta · model-b");
    const option = form.querySelector<HTMLElement>('[role="checkbox"]');
    await React.act(async () => option?.click());
    expect(option?.getAttribute("aria-checked")).toBe("true");
    expect(form.textContent).toContain("2 selected");
    await React.act(async () => button("Use all models")?.click());
    expect(form.textContent).toContain("All models");
    await React.act(async () => button("Save changes")?.click());
    expect(mocks.updateCredential).toHaveBeenCalledWith(
      "workspace-1",
      "team-key",
      {
        label: null,
        value: null,
        verify: true,
        save_if_unverified: false,
        field_option_filters: {},
      },
    );
    expect(panel.textContent).toContain("Curated options saved.");
  });

  it("saves an unchecked-everything selection as no models, not the catalog", async () => {
    mocks.listCredentials.mockResolvedValue([
      credential({
        curatable_fields: ["model"],
        field_option_filters: { model: ["custom/legacy"] },
      }),
    ]);
    mocks.updateCredential.mockResolvedValue(credential());
    const container = await renderSettings();
    const panel = container.querySelector("#keys")!;
    await React.act(async () =>
      panel
        .querySelector<HTMLButtonElement>('[aria-label="Edit Team key"]')
        ?.click(),
    );
    const form = panel.querySelector<HTMLFormElement>("form");
    if (!form) throw new Error("Missing credential edit form");
    expect(form.textContent).toContain("1 selected");
    const option = form.querySelector<HTMLElement>('[role="checkbox"]');
    await React.act(async () => option?.click());
    // Unchecking the last curated row removes the row itself.
    expect(option?.isConnected).toBe(false);
    expect(form.textContent).toContain("None selected");
    expect(form.textContent).toContain("Use all models");
    await React.act(async () =>
      form.querySelector<HTMLButtonElement>('button[type="submit"]')?.click(),
    );
    expect(mocks.updateCredential).toHaveBeenCalledWith(
      "workspace-1",
      "team-key",
      {
        label: null,
        value: null,
        verify: true,
        save_if_unverified: false,
        field_option_filters: { model: [] },
      },
    );
    expect(panel.textContent).toContain("Curated options saved.");
  });

  it("says so when no credential is saved yet", async () => {
    const container = await renderSettings();
    const panel = container.querySelector("#keys");
    expect(panel?.textContent).toContain("No keys in this workspace yet.");
    expect(panel?.textContent).not.toContain("Personal");
  });

  it("tells a member without manage_secrets whom to ask", async () => {
    mocks.workspace = workspace({
      role: "editor",
      capabilities: ["view_project", "edit_project"],
    });
    const container = await renderSettings();
    const panel = container.querySelector("#keys");
    expect(panel?.textContent).toContain(
      "No keys in this workspace yet. Ask someone who manages API keys to add one.",
    );
    expect(
      [...(panel?.querySelectorAll("button") ?? [])].some(
        (button) => button.textContent === "Add credential",
      ),
    ).toBe(false);
  });

  it("expires each active token on time without enabling revoked tokens", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-20T08:59:59Z"));
    mocks.listTokens.mockResolvedValue([
      token(),
      token({
        id: "later",
        label: "Later",
        expires_at: "2026-09-20T09:00:01Z",
      }),
      token({ id: "revoked", revoked_at: "2026-09-19T00:00:00Z" }),
    ]);
    const container = await renderSettings();
    const revoke = container.querySelector<HTMLButtonElement>(
      "[aria-label='Revoke Existing publisher']",
    );
    expect(revoke?.disabled).toBe(false);

    await React.act(async () => vi.advanceTimersByTimeAsync(1000));

    expect(revoke?.disabled).toBe(true);
    expect(container.querySelectorAll('[data-state="expired"]')).toHaveLength(
      1,
    );
    expect(container.textContent).toContain("Expired Sep");

    await React.act(async () => vi.advanceTimersByTimeAsync(1000));

    expect(container.querySelectorAll('[data-state="expired"]')).toHaveLength(
      2,
    );
    expect(container.querySelectorAll('[data-state="revoked"]')).toHaveLength(
      1,
    );
  });

  it("checks expiry and revalidates tokens when returning to the tab", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-01T12:00:00Z"));
    const container = await renderSettings();
    mocks.listTokens.mockClear();
    vi.setSystemTime(new Date("2026-09-21T12:00:00Z"));

    await React.act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(container.querySelector('[data-state="expired"]')).toBeTruthy();
    expect(mocks.listTokens).toHaveBeenCalled();
  });

  it("creates, reveals, copies, and revokes a graph automation PAT", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-02T12:00:00Z"));
    const created: PersonalAccessTokenCreated = {
      ...token({
        id: "token-created",
        public_prefix: "nrt_created",
        label: "Notarius publisher",
        created_at: "2026-09-02T12:00:00Z",
        expires_at: "2026-09-09T12:00:00Z",
      }),
      token: "nrt_created.secret-value",
    };
    mocks.createToken.mockResolvedValue(created);

    const container = await renderSettings();
    expect(container.textContent).toContain("Operations");
    expect(container.textContent).toContain("Existing publisher");

    const labelInput = container.querySelector<HTMLInputElement>(
      "input[maxlength='160']",
    );
    if (!labelInput) throw new Error("Token label input was not rendered");
    await React.act(async () =>
      setInputValue(labelInput, "Notarius publisher"),
    );

    const form = labelInput.closest("form");
    if (!form) throw new Error("Token form was not rendered");
    await React.act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });

    expect(mocks.createToken).toHaveBeenCalledWith("workspace-1", {
      label: "Notarius publisher",
      scopes: [
        "view_project",
        "view_artifacts",
        "view_runs",
        "create_project",
        "edit_project",
        "checkpoint_project",
        "start_run",
        "cancel_run",
        "manage_secrets",
      ],
      expires_at: "2026-09-09T12:00:00.000Z",
    });
    expect(container.textContent).toContain("nrt_created.secret-value");
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Copy this token now",
    );

    const copyButton = container.querySelector<HTMLButtonElement>(
      "[aria-label='Copy personal access token']",
    );
    await React.act(async () => copyButton?.click());
    expect(mocks.clipboardWrite).toHaveBeenCalledWith(
      "nrt_created.secret-value",
    );

    const revokeButton = container.querySelector<HTMLButtonElement>(
      "[aria-label='Revoke Existing publisher']",
    );
    await React.act(async () => revokeButton?.click());
    expect(mocks.revokeToken).toHaveBeenCalledWith("workspace-1", "token-1");
  });

  it("announces a token that could not be revoked as an alert", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-02T12:00:00Z"));
    mocks.revokeToken.mockRejectedValueOnce(new Error("offline"));

    const container = await renderSettings();
    const revokeButton = container.querySelector<HTMLButtonElement>(
      "[aria-label='Revoke Existing publisher']",
    );
    await React.act(async () => revokeButton?.click());

    expect(container.querySelector("[role='alert']")?.textContent).toContain(
      "The token could not be revoked.",
    );
  });

  it("names the expiry select by its own label and offers no purpose choice", async () => {
    const container = await renderSettings();
    const submit = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Create token",
    );
    const form = submit?.closest("form");
    const selects = [
      ...(form?.querySelectorAll<HTMLButtonElement>('[role="combobox"]') ?? []),
    ];
    expect(selects).toHaveLength(1);
    const label = container.querySelector(`label[for="${selects[0]?.id}"]`);
    expect(label?.textContent?.trim()).toContain("Expires in");
    expect(selects[0]?.textContent).toBe("7 days");
    expect(container.textContent).not.toContain("Module publishing");
  });

  it("does not offer token creation without a supported purpose", async () => {
    mocks.workspace = workspace({
      role: "viewer",
      capabilities: ["view_project"],
    });

    const container = await renderSettings();

    expect(container.textContent).toContain(
      "Your role does not allow the supported automation workflows",
    );
    expect(container.querySelector("form")).toBeNull();
  });

  it("draws Members only in a shared workspace and never prints roles or scopes", async () => {
    const container = await renderSettings();
    expect(container.querySelector("#members")).not.toBeNull();
    expect(container.textContent).not.toMatch(/\bowner\b/);
    expect(container.textContent).not.toContain("edit_project");

    mocks.workspace = workspace({
      kind: "personal",
      name: "Personal workspace",
    });
    const personal = await renderSettings(undefined, ["members"]);
    expect(personal.querySelector("#members")).toBeNull();
    expect(personal.querySelector("#general")).not.toBeNull();
  });

  it("tells a member who cannot manage members that only owners can", async () => {
    mocks.workspace = workspace({
      capabilities: ["view_project"],
    });
    const container = await renderSettings(undefined, ["members"]);
    expect(container.textContent).toContain("Only owners can change this.");
    expect(container.textContent).not.toContain("Members list");
  });
});
