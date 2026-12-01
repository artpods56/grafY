// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Credential, CredentialVerification, NodeSpec } from "@/lib/api";

import {
  askModelSpec,
  fixtureDocument,
  fixtureNode,
  richRegistry,
  vectorLayerSpec,
} from "../cell-config-fixtures.test-support";
import type { CellSecretInputSpec } from "../cell-contracts";
import { buildOperatorCardsAndSurfaces } from "../cell-operator-adapter";
import {
  CellOperatorCard,
  type CellOperatorCardProps,
} from "./CellOperatorCard";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function mount(
  spec: NodeSpec,
  config: Record<string, unknown>,
  props: Partial<CellOperatorCardProps> = {},
  secretInputs?: readonly CellSecretInputSpec[],
) {
  const registry = {
    ...richRegistry,
    nodes: richRegistry.nodes.map((node) =>
      node.operator_id === spec.operator_id ? spec : node,
    ),
  };
  const { cards, surfaces } = buildOperatorCardsAndSurfaces(
    fixtureDocument([fixtureNode("node", spec, config)]),
    registry,
  );
  const surface = surfaces.get("node");
  if (surface?.kind !== "operator") throw new Error("operator surface");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => {
    root.render(
      <CellOperatorCard
        card={cards[0]!}
        surface={secretInputs ? { ...surface, secretInputs } : surface}
        selected
        dragging={false}
        {...props}
      />,
    );
  });
  return container;
}

function click(element: Element | null) {
  expect(element).not.toBeNull();
  React.act(() => {
    (element as HTMLElement).click();
  });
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

describe("CellOperatorCard config interactions", () => {
  it("asks to open the advanced fold for its own card", () => {
    const onToggleConfigSection = vi.fn();
    const container = mount(
      vectorLayerSpec,
      { title: "Roads" },
      { onToggleConfigSection, onConfigChange: vi.fn() },
    );
    click(container.querySelector('[data-config-section="advanced"]'));
    expect(onToggleConfigSection).toHaveBeenCalledWith(
      "node",
      "advanced",
      true,
    );
  });

  it("commits the whole `Style` value when the branch changes", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      vectorLayerSpec,
      { title: "Roads" },
      { onConfigChange },
    );
    const byCategory = [
      ...container.querySelectorAll('[aria-label="Style mode"] [role="radio"]'),
    ].find((radio) => radio.textContent === "By category");
    click(byCategory ?? null);
    expect(onConfigChange).toHaveBeenCalledTimes(1);
    const [cardId, fieldId, value] = onConfigChange.mock.calls[0]!;
    expect([cardId, fieldId]).toEqual(["node", "style"]);
    expect(value).toMatchObject({
      kind: "categorized_points",
      categories: [{ title: "Category 1", color: "#ff8800" }],
    });
  });

  it("draws a dense select when the `Style` branch titles are class names", () => {
    const longTitles = structuredClone(vectorLayerSpec);
    const defs = longTitles.config_schema.$defs as Record<
      string,
      { title?: string }
    >;
    defs.GeoVectorStyle!.title = "GeoVectorStyle";
    defs.GeoCategorizedPointStyle!.title = "GeoCategorizedPointStyle";
    const onConfigChange = vi.fn();
    const container = mount(longTitles, { title: "Roads" }, { onConfigChange });
    const union = container.querySelector('[data-config-union="style"]');
    expect(union?.querySelector('[role="radio"]')).toBeNull();
    const picker = union?.querySelector<HTMLSelectElement>(
      'select[aria-label="Style mode"]',
    );
    expect(picker?.title).toBe("GeoVectorStyle");
    expect([...(picker?.options ?? [])].map((option) => option.text)).toEqual([
      "GeoVectorStyle",
      "GeoCategorizedPointStyle",
    ]);
    React.act(() => {
      picker!.value = "categorized_points";
      picker!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onConfigChange).toHaveBeenCalledWith(
      "node",
      "style",
      expect.objectContaining({ kind: "categorized_points" }),
    );
  });

  it("keeps short `Style` branch titles as truncating segments", () => {
    const container = mount(vectorLayerSpec, { title: "Roads" });
    const labels = [
      ...container.querySelectorAll(
        '[aria-label="Style mode"] [role="radio"] span[title]',
      ),
    ].map((label) => label.getAttribute("title"));
    expect(labels).toEqual(["Simple", "By category"]);
  });

  it("adds an item to an object list with a fresh id and a numbered title", () => {
    const onConfigChange = vi.fn();
    const style = {
      kind: "categorized_points",
      categories: [{ id: "c1", title: "Roads", color: "#ff0000" }],
    };
    const container = mount(
      vectorLayerSpec,
      { title: "Roads", style },
      { onConfigChange },
    );
    const add = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Add category",
    );
    click(add ?? null);
    const [, fieldId, value] = onConfigChange.mock.calls[0]!;
    expect(fieldId).toBe("style");
    const categories = (value as typeof style).categories;
    expect(categories).toHaveLength(2);
    expect(categories[1]).toMatchObject({ title: "Category 2" });
    expect(typeof (categories[1] as { id?: unknown }).id).toBe("string");
  });

  it("commits a nested colour once its hex is whole", () => {
    const onConfigChange = vi.fn();
    const container = mount(
      vectorLayerSpec,
      { title: "Roads" },
      { onConfigChange },
    );
    const hex = container.querySelector<HTMLInputElement>(
      'input[aria-label="Fill hex"]',
    );
    type(hex, "#12");
    expect(onConfigChange).not.toHaveBeenCalled();
    type(hex, "#1188FF");
    expect(onConfigChange).toHaveBeenLastCalledWith(
      "node",
      "style",
      expect.objectContaining({ kind: "simple", fill: "#1188ff" }),
    );
  });

  it("draws every control disabled on a card that cannot be edited", () => {
    const container = mount(vectorLayerSpec, { title: "Roads" });
    const title = container.querySelector<HTMLInputElement>(
      '[data-config-field="title"] input',
    );
    expect(title?.disabled).toBe(true);
  });
});

describe("CellOperatorCard credentials dialog", () => {
  const configured: CellSecretInputSpec = {
    name: "api_key",
    title: "API key",
    state: "configured",
    ready: true,
    revision: "graph:1",
  };

  function openDialog(
    inputs: readonly CellSecretInputSpec[],
    props: Partial<CellOperatorCardProps> = {},
  ) {
    const container = mount(askModelSpec, {}, props, inputs);
    click(container.querySelector("[data-credentials-trigger]"));
    const dialog = document.querySelector('[data-credentials-dialog="node"]');
    expect(dialog).not.toBeNull();
    return { container, dialog: dialog as HTMLElement };
  }

  const sharedKey: Credential = {
    id: "vault-key",
    scope: "shared",
    provider_kind: "openai_compatible",
    label: "Team gateway",
    key_hint: "••••1234",
    usable: true,
    supports_verification: true,
    verification_status: "valid",
    verification_message: "Verified OpenAI-compatible key.",
    verification_hint: null,
    verified_at: "2026-09-01T10:00:00Z",
    created_at: "2026-09-01T10:00:00Z",
    updated_at: "2026-09-01T10:00:00Z",
    base_url: "https://openrouter.ai/api/v1",
  };

  const personalKey: Credential = {
    ...sharedKey,
    id: "my-gemini",
    scope: "personal",
    label: "My Gemini",
    key_hint: "••••9876",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
  };

  function vaultInput(
    status: Partial<NonNullable<CellSecretInputSpec["vault"]>["status"]> = {},
    vault: Partial<NonNullable<CellSecretInputSpec["vault"]>> = {},
  ): CellSecretInputSpec {
    return {
      ...configured,
      vault: {
        workspaceId: "workspace",
        canEditShared: true,
        canSelectPersonal: true,
        canManageShared: false,
        credentials: [sharedKey, personalKey],
        provider: { kind: "openai_compatible", fields: [] },
        select: vi.fn(async () => {}),
        verify: vi.fn(async (): Promise<CredentialVerification> => ({
          status: "valid",
          message: "Verified.",
          account_hint: null,
        })),
        refresh: vi.fn(async () => {}),
        ...vault,
        status: {
          node_id: "node",
          name: "api_key",
          configured: true,
          provider_kind: "openai_compatible",
          supports_verification: true,
          effective_source: "shared_credential",
          effective_credential_id: sharedKey.id,
          effective_credential_label: sharedKey.label,
          effective_verification_status: "valid",
          shared_binding_mode: "credential",
          shared_credential_id: sharedKey.id,
          shared_credential_label: sharedKey.label,
          shared_credential_missing: false,
          personal_override_mode: "none",
          deployment_default_available: false,
          ...status,
        },
      },
    };
  }

  function buttonNamed(root: ParentNode, text: string) {
    return (
      [...root.querySelectorAll("button")].find(
        (button) => button.textContent === text,
      ) ?? null
    );
  }

  function only(root: ParentNode, selector: string): HTMLElement {
    const element = root.querySelector(selector);
    if (!(element instanceof HTMLElement)) {
      throw new Error(`no ${selector} in the dialog`);
    }
    return element;
  }

  /** A "My runs" or "Graph default" tab, when the person may set the default. */
  function tab(root: ParentNode, text: string) {
    return (
      [
        ...root.querySelectorAll<HTMLElement>(
          '[aria-label="Who API key is chosen for"] [role="radio"]',
        ),
      ].find((radio) => radio.textContent === text) ?? null
    );
  }

  function row(root: ParentNode, id: string) {
    return root.querySelector<HTMLButtonElement>(`[data-connection="${id}"]`);
  }

  function openAdd(dialog: HTMLElement, preset: string) {
    click(buttonNamed(dialog, "New key"));
    expect(dialog.querySelector('[data-vault-view="add"]')).not.toBeNull();
    // The picker steps aside while the add flow is open.
    expect(dialog.querySelector('[role="radiogroup"]')).toBeNull();
    click(
      dialog.querySelector(
        `[data-provider-choice="openai_compatible:${preset}"]`,
      ),
    );
  }

  it("lists every key by owner and marks the chosen one with its status", async () => {
    const input = vaultInput();
    const { container, dialog } = openDialog([input]);
    expect(
      container.querySelector('[data-credentials-trigger="configured"]'),
    ).not.toBeNull();
    // The dialog says what it holds and which providers a key can be.
    expect(dialog.querySelector("h2")?.textContent).toBe("Provider key");
    expect(dialog.textContent).toContain(
      "Works with OpenRouter, OpenAI, Gemini, Ollama and other compatible providers",
    );
    expect(dialog.textContent).not.toContain("Ask a model");
    // One key: no per-key heading, no summary box above the list.
    expect(dialog.querySelector("[data-vault-credential] h3")).toBeNull();
    expect(
      only(dialog, "[data-credential-source]").getAttribute(
        "data-credential-source",
      ),
    ).toBe("shared_credential");

    // For me first: I run everyone's default until I pick another key.
    const list = only(dialog, '[aria-label="Choose API key"]');
    expect(list.getAttribute("data-connection-scope")).toBe("personal");
    expect(
      [...list.querySelectorAll("[data-connection-group]")].map(
        (group) => group.textContent,
      ),
    ).toEqual(["Shared in workspace", "Only you"]);
    const team = row(list, "credential:vault-key");
    expect(team?.getAttribute("aria-checked")).toBe("true");
    // One line: the name, that everyone runs it, and which provider it is.
    expect(team?.textContent).toBe("Team gatewayeveryone's defaultOpenRouter");
    expect(team?.getAttribute("title")).toBe("openrouter.ai  ••••1234");
    expect(
      team?.querySelector('[data-provider-icon="openrouter"]'),
    ).not.toBeNull();
    // The chosen row carries what runs: its verification, and re-verify.
    expect(
      team?.querySelector('[data-verification-dot="valid"]'),
    ).not.toBeNull();
    expect(
      dialog.querySelector('[aria-label="Re-verify API key"]'),
    ).not.toBeNull();
    expect(
      row(list, "credential:my-gemini")?.querySelector(
        '[data-provider-icon="gemini"]',
      ),
    ).not.toBeNull();
    expect(dialog.textContent).not.toContain("·");
    await React.act(async () => row(list, "credential:my-gemini")?.click());
    expect(input.vault?.select).toHaveBeenLastCalledWith({
      scope: "personal",
      binding: { mode: "credential", credential_id: "my-gemini" },
    });

    // For everyone: Workspace and Server keys only.
    click(tab(dialog, "For everyone"));
    const graph = only(dialog, '[aria-label="Choose API key"]');
    expect(graph.getAttribute("data-connection-scope")).toBe("shared");
    expect(
      row(graph, "credential:vault-key")?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(row(graph, "credential:my-gemini")).toBeNull();
    expect(row(graph, "personal")?.textContent).toContain(
      "Each person picks their own",
    );
    await React.act(async () => row(graph, "personal")?.click());
    expect(input.vault?.select).toHaveBeenLastCalledWith({
      scope: "shared",
      binding: { mode: "personal" },
    });
  });

  it("has no tabs for someone who cannot set the default for everyone", () => {
    const { dialog } = openDialog([
      vaultInput({}, { canEditShared: false, settingsHref: "/settings" }),
    ]);
    expect(tab(dialog, "For everyone")).toBeNull();
    expect(
      only(dialog, '[aria-label="Choose API key"]').getAttribute(
        "data-connection-scope",
      ),
    ).toBe("personal");
    expect(
      [...dialog.querySelectorAll("a")]
        .find((link) => link.textContent === "Manage in Settings")
        ?.getAttribute("href"),
    ).toBe("/settings");
  });

  it("offers the server's key and goes back to everyone's default", async () => {
    const input = vaultInput({
      effective_source: "deployment_default",
      effective_credential_id: null,
      effective_credential_label: null,
      personal_override_mode: "deployment_default",
      deployment_default_available: true,
    });
    const { dialog } = openDialog([input]);
    const list = only(dialog, '[aria-label="Choose API key"]');
    const server = row(list, "deployment_default");
    expect(
      server?.querySelector('[data-provider-icon="server"]'),
    ).not.toBeNull();
    expect(server?.textContent).toContain("Set up by your admin");
    expect(server?.getAttribute("aria-checked")).toBe("true");
    const team = row(list, "credential:vault-key");
    expect(team?.getAttribute("aria-checked")).toBe("false");
    // Picking everyone's default drops my own pick.
    await React.act(async () => team?.click());
    expect(input.vault?.select).toHaveBeenCalledWith({
      scope: "personal",
      binding: { mode: "none" },
    });
  });

  it("names a default for everyone that points at a removed key", () => {
    const { dialog } = openDialog([
      vaultInput(
        { shared_credential_id: "gone", shared_credential_missing: true },
        { canSelectPersonal: false },
      ),
    ]);
    expect(dialog.textContent).toContain("Everyone's default key is gone");
    // Without a personal pick, the list edits the default for everyone only.
    expect(tab(dialog, "For me")).toBeNull();
    const missing = row(dialog, "credential:missing");
    expect(missing?.textContent).toContain("Key unavailable");
    expect(missing?.getAttribute("aria-checked")).toBe("true");
    expect(missing?.disabled).toBe(true);
    expect(buttonNamed(dialog, "New key")).toBeNull();
  });

  it("saves an unreachable Personal key anyway and selects it for my runs", async () => {
    const input = vaultInput();
    const { dialog } = openDialog([input]);
    openAdd(dialog, "openrouter");
    expect(dialog.querySelector('[aria-label="Credential scope"]')).toBeNull();
    // A preset's endpoint is filled in and kept out of the way.
    expect(only(dialog, '[data-credential-url="fixed"]').textContent).toContain(
      "https://openrouter.ai/api/v1",
    );
    expect(
      dialog.querySelector<HTMLInputElement>('input[name="value"]')
        ?.placeholder,
    ).toBe("sk-or-…");
    type(
      dialog.querySelector<HTMLInputElement>('input[name="value"]'),
      "synthetic-personal-key",
    );
    type(
      dialog.querySelector<HTMLInputElement>('input[name="label"]'),
      "My key",
    );

    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          {
            detail: {
              can_save_unverified: true,
              verification: {
                status: "unreachable",
                message: "Provider unreachable.",
                account_hint: null,
              },
            },
          },
          { status: 422 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            ...sharedKey,
            id: "my-key",
            label: "My key",
            scope: "personal",
            verification_status: "unreachable",
            verification_message: "Saved without verification.",
          },
          { status: 201 },
        ),
      );
    vi.stubGlobal("fetch", fetcher);
    try {
      await React.act(async () => {
        dialog
          .querySelector<HTMLButtonElement>('button[type="submit"]')
          ?.click();
      });
      expect(fetcher).toHaveBeenLastCalledWith(
        "/api/v1/me/credentials",
        expect.objectContaining({
          body: expect.stringContaining(
            '"verify_config":{"base_url":"https://openrouter.ai/api/v1"}',
          ),
        }),
      );
      expect(dialog.textContent).toContain("Provider unreachable.");
      const saveAnyway = buttonNamed(dialog, "Save anyway");
      expect(saveAnyway).not.toBeNull();
      await React.act(async () => saveAnyway?.click());
      expect(fetcher).toHaveBeenLastCalledWith(
        "/api/v1/me/credentials",
        expect.objectContaining({
          body: expect.stringContaining('"save_if_unverified":true'),
        }),
      );
      // Back on the picker, with what was saved and what now runs.
      expect(dialog.querySelector('[data-vault-view="pick"]')).not.toBeNull();
      expect(dialog.textContent).toContain("Saved without verification.");
      expect(dialog.querySelector('input[name="value"]')).toBeNull();
      expect(input.vault?.select).toHaveBeenCalledWith({
        scope: "personal",
        binding: { mode: "credential", credential_id: "my-key" },
      });
      expect(input.vault?.refresh).toHaveBeenCalled();
      expect(dialog.textContent).toContain("Now using “My key”.");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("makes a new Shared key the graph default and drops my override", async () => {
    const input = vaultInput(
      { personal_override_mode: "deployment_default" },
      { canManageShared: true },
    );
    const { dialog } = openDialog([input]);
    openAdd(dialog, "openai");
    const shared = [
      ...dialog.querySelectorAll(
        '[aria-label="Who can use this key"] [role="radio"]',
      ),
    ].find((radio) => radio.textContent === "Workspace");
    click(shared ?? null);
    // No name: the key takes its provider's.
    expect(
      dialog.querySelector<HTMLInputElement>('input[name="label"]')
        ?.placeholder,
    ).toBe("OpenAI");
    type(dialog.querySelector<HTMLInputElement>('input[name="value"]'), "k");
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { ...sharedKey, id: "ops", label: "OpenAI" },
          { status: 201 },
        ),
      );
    vi.stubGlobal("fetch", fetcher);
    try {
      await React.act(async () => {
        dialog
          .querySelector<HTMLButtonElement>('button[type="submit"]')
          ?.click();
      });
      expect(fetcher).toHaveBeenCalledWith(
        "/api/v1/workspaces/workspace/credentials",
        expect.objectContaining({
          body: expect.stringContaining('"label":"OpenAI"'),
        }),
      );
      expect(input.vault?.select).toHaveBeenNthCalledWith(1, {
        scope: "shared",
        binding: { mode: "credential", credential_id: "ops" },
      });
      expect(input.vault?.select).toHaveBeenNthCalledWith(2, {
        scope: "personal",
        binding: { mode: "none" },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("goes back from either step without saving", () => {
    const { dialog } = openDialog([vaultInput()]);
    click(buttonNamed(dialog, "New key"));
    expect(dialog.querySelectorAll("[data-provider-choice]").length).toBe(5);
    click(
      dialog.querySelector('[data-provider-choice="openai_compatible:custom"]'),
    );
    // Custom has no endpoint to assume: its field is open and required.
    const url = dialog.querySelector<HTMLInputElement>(
      'input[name="base_url"]',
    );
    expect(url?.type).toBe("url");
    expect(url?.required).toBe(true);
    expect(url?.value).toBe("");
    click(buttonNamed(dialog, "Change"));
    expect(
      dialog.querySelector('[data-credential-form="choosing"]'),
    ).not.toBeNull();
    click(buttonNamed(dialog, "Back"));
    expect(dialog.querySelector('[data-vault-view="pick"]')).not.toBeNull();
  });

  it("tests a pasted key without saving it", async () => {
    const { dialog } = openDialog([vaultInput()]);
    openAdd(dialog, "openrouter");
    type(dialog.querySelector<HTMLInputElement>('input[name="value"]'), "k");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        status: "valid",
        message: "42 models available",
        account_hint: null,
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      await React.act(async () => buttonNamed(dialog, "Test")?.click());
      expect(fetcher).toHaveBeenCalledWith(
        "/api/v1/me/credentials/verify",
        expect.objectContaining({
          body: expect.stringContaining('"provider_kind":"openai_compatible"'),
        }),
      );
      expect(
        dialog.querySelector('[data-credential-callout="success"]')
          ?.textContent,
      ).toBe("Verified42 models available");
      // Renaming keeps the result; a new key clears it.
      type(dialog.querySelector<HTMLInputElement>('input[name="label"]'), "A");
      expect(dialog.querySelector("[data-credential-callout]")).not.toBeNull();
      type(dialog.querySelector<HTMLInputElement>('input[name="value"]'), "k2");
      expect(dialog.querySelector("[data-credential-callout]")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("marks the header key red for a refused or missing key", () => {
    const invalid = mount(askModelSpec, {}, {}, [
      vaultInput({ effective_verification_status: "invalid" }),
    ]);
    expect(
      invalid.querySelector('[data-credentials-trigger="error"]'),
    ).not.toBeNull();
    const missing = mount(askModelSpec, {}, {}, [
      vaultInput({ shared_credential_missing: true }),
    ]);
    expect(
      missing.querySelector('[data-credentials-trigger="error"]'),
    ).not.toBeNull();
    const unreachable = mount(askModelSpec, {}, {}, [
      vaultInput({ effective_verification_status: "unreachable" }),
    ]);
    expect(
      unreachable.querySelector('[data-credentials-trigger="needed"]'),
    ).not.toBeNull();
    const unset = mount(askModelSpec, {}, {}, [
      vaultInput({
        configured: false,
        effective_source: "none",
        effective_verification_status: null,
      }),
    ]);
    expect(
      unset.querySelector('[data-credentials-trigger="needed"]'),
    ).not.toBeNull();
  });

  it("opens from the header key and lists each key with its status", () => {
    const { container, dialog } = openDialog([configured]);
    expect(
      container.querySelector('[data-credentials-trigger="configured"]'),
    ).not.toBeNull();
    expect(dialog.querySelector("h2")?.textContent).toBe("Provider key");
    expect(dialog.textContent).toContain("API key");
    expect(
      dialog.querySelector('[data-secret-status="configured"]')?.textContent,
    ).toBe("Configured");
    const input = dialog.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    expect(input?.value).toBe("");
    expect(input?.autocomplete).toBe("off");
  });

  it("applies a pasted key and clears the input once it is saved", async () => {
    let resolve: (applied: boolean) => void = () => {};
    const applied = new Promise<boolean>((done) => {
      resolve = done;
    });
    const onApplySecret = vi.fn(() => applied);
    const { dialog } = openDialog([{ ...configured, state: "unconfigured" }], {
      onApplySecret,
    });
    expect(dialog.textContent).toContain("Not set");
    const input = dialog.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    type(input, "sk-test");
    const apply = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent === "Apply",
    );
    expect(apply?.disabled).toBe(false);
    click(apply ?? null);
    expect(onApplySecret).toHaveBeenCalledWith("node", "api_key", "sk-test");
    await React.act(async () => {
      resolve(true);
      await applied;
    });
    expect(input?.value).toBe("");
  });

  it("removes a configured key", () => {
    const onRemoveSecret = vi.fn(() => Promise.resolve(true));
    const { dialog } = openDialog([configured], { onRemoveSecret });
    const remove = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent === "Remove",
    );
    expect(remove?.disabled).toBe(false);
    click(remove ?? null);
    expect(onRemoveSecret).toHaveBeenCalledWith("node", "api_key");
  });

  it("asks for a save before a key can be written to an unsaved node", () => {
    const { container, dialog } = openDialog(
      [{ ...configured, state: "unknown", ready: false }],
      { onApplySecret: vi.fn(), onRemoveSecret: vi.fn() },
    );
    expect(
      container.querySelector('[data-credentials-trigger="needed"]'),
    ).not.toBeNull();
    expect(dialog.textContent).toContain("Save node first");
    expect(dialog.textContent).toContain("Save this node before adding a key.");
    expect(
      dialog.querySelector<HTMLInputElement>('input[type="password"]')
        ?.disabled,
    ).toBe(true);
    const remove = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent === "Remove",
    );
    expect(remove?.disabled).toBe(true);
  });

  it("closes on Escape", () => {
    const { dialog } = openDialog([configured]);
    React.act(() => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(
      document.querySelector('[data-credentials-dialog="node"]'),
    ).toBeNull();
  });

  it("names the endpoint the stored key is bound to", () => {
    const { dialog } = openDialog([
      vaultInput(
        {},
        {
          provider: {
            kind: "openai_compatible",
            fields: ["base_url"],
            defaults: { base_url: "https://api.openai.com/v1" },
          },
        },
      ),
    ]);
    const bindings = dialog.querySelector('[data-credential-bindings="true"]');
    expect(bindings?.textContent).toContain("Base URL");
    expect(bindings?.textContent).toContain("https://api.openai.com/v1");
  });

  it("stacks every key a node declares", () => {
    const { dialog } = openDialog([
      {
        ...vaultInput(),
        name: "label_studio_token",
        title: "Label Studio API token",
      },
      {
        ...vaultInput(),
        name: "s3_secret_key",
        title: "MinIO / S3 secret access key",
      },
    ]);
    expect(
      dialog.querySelector('[data-vault-credential="label_studio_token"]'),
    ).not.toBeNull();
    expect(
      dialog.querySelector('[data-vault-credential="s3_secret_key"]'),
    ).not.toBeNull();
    // Several keys: the dialog says so, and each one is named.
    expect(dialog.querySelector("h2")?.textContent).toBe("Provider keys");
    expect(
      [...dialog.querySelectorAll("[data-vault-credential] h3")].map(
        (heading) => heading.textContent,
      ),
    ).toEqual(["Label Studio API token", "MinIO / S3 secret access key"]);
  });

  it("asks before discarding a typed key and keeps it when told not to", () => {
    const { dialog } = openDialog([{ ...configured, state: "unconfigured" }], {
      onApplySecret: vi.fn(() => Promise.resolve(true)),
    });
    const field = () =>
      dialog.querySelector<HTMLInputElement>('input[type="password"]');
    type(field(), "sk-keep-me");

    React.act(() => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(
      document.querySelector('[data-credentials-dialog="node"]'),
    ).not.toBeNull();
    const ask = only(dialog, '[data-credentials-discard="ask"]');
    expect(ask.textContent).toContain("was not saved");

    click(buttonNamed(ask, "Keep editing"));
    expect(dialog.querySelector('[data-credentials-discard="ask"]')).toBeNull();
    expect(field()?.value).toBe("sk-keep-me");
  });

  it("closes and drops the draft when the key is discarded on purpose", () => {
    const { dialog } = openDialog([{ ...configured, state: "unconfigured" }], {
      onApplySecret: vi.fn(() => Promise.resolve(true)),
    });
    type(dialog.querySelector('input[type="password"]'), "sk-drop-me");
    React.act(() => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    click(
      buttonNamed(
        only(dialog, '[data-credentials-discard="ask"]'),
        "Discard and close",
      ),
    );
    expect(
      document.querySelector('[data-credentials-dialog="node"]'),
    ).toBeNull();
  });
});
