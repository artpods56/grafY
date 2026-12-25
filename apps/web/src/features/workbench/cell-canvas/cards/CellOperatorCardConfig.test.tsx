// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { canvasKeysReachingWindow } from "../../test/canvas-keys";

import type {
  CreateCredential,
  Credential,
  CredentialVerification,
  NodeSpec,
} from "@/lib/api";
import { ApiError } from "@/lib/api/client";
import { pickSelectOption } from "@/components/ui/select.test-helpers";

import { ConfigDraftTrackerContext } from "../../config-ui/CommitOnBlur";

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
  draftTracker: ((id: string, dirty: boolean) => void) | null = null,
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
      <ConfigDraftTrackerContext.Provider value={draftTracker}>
        <CellOperatorCard
          card={cards[0]!}
          surface={secretInputs ? { ...surface, secretInputs } : surface}
          selected
          dragging={false}
          {...props}
        />
      </ConfigDraftTrackerContext.Provider>,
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

/** The same node, with a model id its family can offer suggestions for. */
const askModelWithChoicesSpec: NodeSpec = {
  ...askModelSpec,
  config_schema: {
    ...askModelSpec.config_schema,
    properties: {
      ...(askModelSpec.config_schema.properties as Record<string, unknown>),
      model: {
        type: "string",
        title: "Model",
        "x-grafy-dynamic-options": true,
      },
    },
  },
};

describe("CellOperatorCard config interactions", () => {
  it.each(["switch", "checkbox", "radio"])(
    "keeps canvas shortcuts inside the config %s",
    (role) => {
      const spec = structuredClone(vectorLayerSpec);
      if (role === "checkbox") {
        const fields = spec.config_schema.properties as Record<
          string,
          Record<string, unknown>
        >;
        delete fields.visible!["x-grafy-widget"];
      }
      const container = mount(
        spec,
        { title: "Roads" },
        { onConfigChange: vi.fn() },
      );
      const control = container.querySelector<HTMLElement>(
        `[data-config-band] [role="${role}"]`,
      )!;

      const escaped = canvasKeysReachingWindow(control);

      expect(escaped).toEqual([]);
    },
  );

  it("keeps a comma-separated draft during IME confirmation", () => {
    const spec = {
      ...vectorLayerSpec,
      config_schema: {
        type: "object",
        properties: {
          labels: {
            type: "array",
            title: "Labels",
            items: { anyOf: [{ type: "string" }, { type: "number" }] },
          },
        },
      },
    };
    const onConfigChange = vi.fn();
    const container = mount(spec, { labels: ["First"] }, { onConfigChange });
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Labels"]',
    )!;
    type(input, "First, Second");

    React.act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          isComposing: true,
        }),
      );
    });

    expect(onConfigChange).not.toHaveBeenCalled();
    expect(input.value).toBe("First, Second");
  });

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

  it("draws a dense select when the `Style` branch titles are class names", async () => {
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
    const picker = union?.querySelector<HTMLElement>(
      'button[aria-label="Style mode"]',
    );
    expect(picker?.title).toBe("GeoVectorStyle");
    click(picker ?? null);
    expect(
      [...document.body.querySelectorAll('[role="option"]')].map(
        (option) => option.textContent,
      ),
    ).toEqual(["GeoVectorStyle", "GeoCategorizedPointStyle"]);
    click(picker ?? null);
    await pickSelectOption(picker!, "GeoCategorizedPointStyle");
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

  it("asks the family of a card's own field for its choices", async () => {
    const listOptions = vi.fn(async () => ({
      curated: false,
      status: "ok" as const,
      options: [{ value: "vision-pro", label: null }],
      total_count: 1,
      truncated: false,
      message: null,
    }));
    const onConfigChange = vi.fn();
    const container = mount(
      askModelWithChoicesSpec,
      { model: "gpt-4.1-mini" },
      { onListFieldOptions: listOptions, onConfigChange },
    );

    // Nothing is dialled for a card that only draws.
    expect(listOptions).not.toHaveBeenCalled();
    await React.act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Choose Model"]')
        ?.click();
    });
    expect(listOptions).toHaveBeenCalledWith("node", "model", false);

    const option = document.querySelector<HTMLElement>('[role="option"]');
    expect(option?.textContent).toBe("vision-pro");
    await React.act(async () => {
      (option as HTMLElement).click();
    });
    expect(onConfigChange).toHaveBeenCalledWith("node", "model", "vision-pro");
  });

  it("asks nothing of a field whose family offers no choices", () => {
    const listOptions = vi.fn(async () => ({
      curated: false,
      status: "ok" as const,
      options: [],
      total_count: 0,
      truncated: false,
      message: null,
    }));
    const container = mount(
      askModelSpec,
      { model: "gpt-4.1-mini" },
      { onListFieldOptions: listOptions, onConfigChange: vi.fn() },
    );

    expect(
      container.querySelector('button[aria-label="Choose Model"]'),
    ).toBeNull();
    expect(
      container.querySelector<HTMLInputElement>(
        '[data-config-field="model"] input',
      )?.value,
    ).toBe("gpt-4.1-mini");
  });

  it("draws every control disabled on a card that cannot be edited", () => {
    const container = mount(vectorLayerSpec, { title: "Roads" });
    const title = container.querySelector<HTMLInputElement>(
      '[data-config-field="title"] input',
    );
    expect(title?.disabled).toBe(true);
  });
});

describe("CellOperatorCard unsaved drafts", () => {
  function mountTracked() {
    const tracker = vi.fn();
    const container = mount(
      vectorLayerSpec,
      { title: "Roads" },
      { onConfigChange: vi.fn() },
      undefined,
      tracker,
    );
    const input = container.querySelector<HTMLInputElement>(
      '[data-config-field="title"] input',
    )!;
    React.act(() => input.focus());
    return { tracker, input };
  }

  it("tells the shell while a field is being typed in", () => {
    const { tracker, input } = mountTracked();

    type(input, "Rivers");
    const callsWhileTyping = [...tracker.mock.calls];
    React.act(() => input.blur());

    const id = callsWhileTyping[0]?.[0];
    expect(callsWhileTyping).toEqual([[expect.any(String), true]]);
    expect(tracker.mock.calls).toEqual([
      [id, true],
      [id, false],
    ]);
  });

  it("lets go when the card leaves with an uncommitted draft", () => {
    const { tracker, input } = mountTracked();
    type(input, "Rivers");
    const id = tracker.mock.calls[0]?.[0];

    React.act(() => roots.pop()!.unmount());

    expect(tracker.mock.calls).toEqual([
      [id, true],
      [id, false],
    ]);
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

  const geminiKey: Credential = {
    ...sharedKey,
    id: "research-gemini",
    label: "Research Gemini",
    key_hint: "••••9876",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
  };

  const unreachableKey: Credential = {
    ...sharedKey,
    id: "ops-openai",
    label: "OpenAI production",
    key_hint: "••••a7f2",
    base_url: "https://api.openai.com/v1",
    verification_status: "unreachable",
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
        canVerify: true,
        canManageShared: false,
        credentials: [sharedKey, geminiKey, unreachableKey],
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
          deployment_default_available: false,
          ...status,
        },
      },
    };
  }

  const COMPATIBILITY =
    "Works with OpenRouter, OpenAI, Anthropic, Gemini, Mistral, DeepSeek, Groq, xAI, Ollama and other compatible providers";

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

  function row(root: ParentNode, id: string) {
    return root.querySelector<HTMLButtonElement>(`[data-connection="${id}"]`);
  }

  function rowWrap(root: ParentNode, id: string) {
    return root.querySelector<HTMLElement>(`[data-connection-row="${id}"]`);
  }

  function openDraft(dialog: HTMLElement): HTMLElement {
    click(buttonNamed(dialog, "Add a key…"));
    expect(dialog.querySelector('[data-vault-view="draft"]')).not.toBeNull();
    return only(dialog, "[data-vault-draft]");
  }

  function draftField(draft: ParentNode, label: string) {
    return draft.querySelector<HTMLInputElement>(
      `input[aria-label="${label}"]`,
    );
  }

  function draftSubmit(draft: ParentNode) {
    const submit = draft.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    );
    if (!submit) throw new Error("no submit on the draft row");
    return submit;
  }

  /** Opens the provider menu from the row's mark and picks one. */
  async function pickProvider(draft: HTMLElement, preset: string) {
    const trigger = draft.querySelector<HTMLElement>(
      "[data-vault-draft-provider]",
    );
    expect(trigger).not.toBeNull();
    await React.act(async () => trigger!.click());
    const choices = document.body.querySelectorAll("[data-vault-draft-choice]");
    expect(choices.length).toBe(10);
    const choice = document.body.querySelector<HTMLElement>(
      `[data-vault-draft-choice="${preset}"]`,
    );
    expect(choice).not.toBeNull();
    await React.act(async () => choice!.click());
  }

  it("lists the Workspace's keys and marks the node's one binding", async () => {
    const input = vaultInput();
    const { container, dialog } = openDialog([input]);
    expect(
      container.querySelector('[data-credentials-trigger="configured"]'),
    ).not.toBeNull();
    // The dialog says what it holds, anchored on the node it belongs to.
    expect(dialog.querySelector("h2")?.textContent).toBe("Provider key");
    const describedBy = dialog.getAttribute("aria-describedby");
    expect(
      describedBy && document.getElementById(describedBy)?.textContent,
    ).toBe("Ask a model");
    expect(dialog.textContent).not.toContain(COMPATIBILITY);
    // One key: no per-key heading. No scopes, no owner groups.
    expect(dialog.querySelector("[data-vault-credential] h3")).toBeNull();
    expect(dialog.textContent).not.toMatch(
      /For me|For everyone|Shared in workspace|Only you|everyone's default|Each person/,
    );
    expect(dialog.querySelector("[data-connection-group]")).toBeNull();
    expect(dialog.textContent).not.toContain("·");
    expect(
      only(dialog, "[data-credential-source]").getAttribute(
        "data-credential-source",
      ),
    ).toBe("shared_credential");

    const list = only(dialog, '[aria-label="Choose API key"]');
    const team = row(list, "credential:vault-key");
    expect(team?.getAttribute("aria-checked")).toBe("true");
    // Name over provider and key tail; a healthy key says nothing more.
    expect(team?.textContent).toBe("Team gatewayOpenRouter••••1234");
    expect(team?.getAttribute("title")).toBe("OpenRouter  openrouter.ai");
    expect(
      team?.querySelector('[data-provider-icon="openrouter"]'),
    ).not.toBeNull();
    // The chosen row carries a check; the others carry nothing on the right.
    expect(
      rowWrap(list, "credential:vault-key")?.querySelector(
        '[data-connection-mark="chosen"]',
      ),
    ).not.toBeNull();
    expect(
      rowWrap(list, "credential:research-gemini")?.querySelector(
        "[data-connection-mark]",
      ),
    ).toBeNull();
    expect(
      row(list, "credential:research-gemini")?.querySelector(
        '[data-provider-icon="gemini"]',
      ),
    ).not.toBeNull();
    // A troubled key says so in words, even when it is not the chosen one.
    expect(
      row(list, "credential:ops-openai")?.querySelector(
        '[data-connection-status="health:unreachable"]',
      )?.textContent,
    ).toBe("Unreachable");
    // Someone who cannot manage keys cannot re-verify another key.
    expect(
      dialog.querySelector('[aria-label="Re-verify OpenAI production"]'),
    ).toBeNull();

    await React.act(async () =>
      row(list, "credential:research-gemini")?.click(),
    );
    expect(input.vault?.select).toHaveBeenLastCalledWith({
      mode: "credential",
      credential_id: "research-gemini",
    });
  });

  /** Which glyph the row's one right-hand mark shows. */
  function glyph(root: ParentNode, id: string) {
    return rowWrap(root, id)
      ?.querySelector("[data-slot-glyph]")
      ?.getAttribute("data-slot-glyph");
  }

  function hover(element: Element | null | undefined, on: boolean) {
    React.act(() => {
      element?.dispatchEvent(
        new MouseEvent(on ? "pointerover" : "pointerout", { bubbles: true }),
      );
    });
  }

  it("makes the chosen check, re-verify and spinner one mark", async () => {
    const input = vaultInput({}, { canManageShared: true });
    const { dialog } = openDialog([input]);
    const team = "credential:vault-key";
    // At rest: the chosen row's check, nothing on the others.
    expect(glyph(dialog, team)).toBe("check");
    expect(glyph(dialog, "credential:research-gemini")).toBe("none");
    // The check is the re-verify control: under the pointer it turns.
    const mark = dialog.querySelector<HTMLButtonElement>(
      '[aria-label="Re-verify Team gateway"]',
    );
    expect(mark?.getAttribute("data-connection-mark")).toBe("chosen");
    hover(mark, true);
    expect(glyph(dialog, team)).toBe("refresh");
    hover(mark, false);
    expect(glyph(dialog, team)).toBe("check");
    // Another row shows its arrow as soon as the row is hovered.
    hover(rowWrap(dialog, "credential:research-gemini"), true);
    expect(glyph(dialog, "credential:research-gemini")).toBe("refresh");

    let answer: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        () => new Promise<Response>((resolve) => (answer = resolve)),
      ),
    );
    try {
      await React.act(async () => mark?.click());
      expect(glyph(dialog, team)).toBe("spinner");
      expect(mark?.getAttribute("data-connection-mark")).toBe("busy");
      await React.act(async () => answer(Response.json(sharedKey)));
      expect(glyph(dialog, team)).toBe("check");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  function statusWord(root: ParentNode, id: string) {
    return rowWrap(root, id)?.querySelector<HTMLElement>(
      "[data-connection-status]",
    );
  }

  it("turns a troubled key's status into Verifying… and then the answer", async () => {
    const input = vaultInput({}, { canManageShared: true });
    const { dialog } = openDialog([input]);
    const reverify = dialog.querySelector<HTMLButtonElement>(
      '[aria-label="Re-verify OpenAI production"]',
    );
    expect(reverify).not.toBeNull();
    expect(statusWord(dialog, "credential:ops-openai")?.textContent).toBe(
      "Unreachable",
    );
    let answer: (response: Response) => void = () => {};
    const fetcher = vi.fn<typeof fetch>(
      () => new Promise<Response>((resolve) => (answer = resolve)),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      await React.act(async () => reverify?.click());
      // The same slot says what is happening, in place of the old word.
      expect(statusWord(dialog, "credential:ops-openai")?.textContent).toBe(
        "Verifying…",
      );
      expect(fetcher).toHaveBeenCalledWith(
        "/api/v1/workspaces/workspace/credentials/ops-openai/verify",
        expect.objectContaining({ method: "POST" }),
      );
      await React.act(async () =>
        answer(
          Response.json({
            ...unreachableKey,
            verification_status: "valid",
            verification_message: "42 models available",
          }),
        ),
      );
      expect(input.vault?.refresh).toHaveBeenCalled();
      // A key that is fine says nothing: the old word goes, none replaces it.
      expect(statusWord(dialog, "credential:ops-openai")).toBeNull();
      expect(glyph(dialog, "credential:ops-openai")).toBe("none");
      // Nothing is pushed in above the list or under the row.
      expect(dialog.querySelector("[data-credential-callout]")).toBeNull();
      expect(
        rowWrap(dialog, "credential:ops-openai")?.querySelector("p"),
      ).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says a failed check in the status slot of the row that was checked", async () => {
    const { dialog } = openDialog([vaultInput({}, { canManageShared: true })]);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("Provider timed out", { status: 502 }),
      );
    vi.stubGlobal("fetch", fetcher);
    try {
      await React.act(async () =>
        dialog
          .querySelector<HTMLButtonElement>(
            '[aria-label="Re-verify OpenAI production"]',
          )
          ?.click(),
      );
      const failed = statusWord(dialog, "credential:ops-openai");
      expect(failed?.textContent).toBe("Server error");
      expect(failed?.getAttribute("title")).toContain("Provider timed out");
      expect(dialog.querySelector("[data-credential-callout]")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("lets an editor pick a key but leaves adding one to an owner", () => {
    const { dialog } = openDialog([
      vaultInput({}, { canManageShared: false, settingsHref: "/settings" }),
    ]);
    expect(buttonNamed(dialog, "New key")).toBeNull();
    expect(row(dialog, "credential:research-gemini")?.disabled).toBe(false);
    const manage = [...dialog.querySelectorAll("a")].find(
      (link) => link.textContent === "Manage in Settings",
    );
    expect(manage?.getAttribute("href")).toBe("/settings");
    // Settings opens beside the canvas, not over it.
    expect(manage?.getAttribute("target")).toBe("_blank");
    expect(manage?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("shows the list read-only to someone who cannot edit the graph", () => {
    const { dialog } = openDialog([vaultInput({}, { canEditShared: false })]);
    expect(row(dialog, "credential:research-gemini")?.disabled).toBe(true);
    expect(
      row(dialog, "credential:vault-key")?.getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("offers the server's key under its own quiet caption", async () => {
    const input = vaultInput({ deployment_default_available: true });
    const { dialog } = openDialog([input]);
    const list = only(dialog, '[aria-label="Choose API key"]');
    expect(
      [...list.querySelectorAll("[data-connection-group]")].map(
        (group) => group.textContent,
      ),
    ).toEqual(["Built in"]);
    const server = row(list, "deployment_default");
    expect(
      server?.querySelector('[data-provider-icon="server"]'),
    ).not.toBeNull();
    expect(server?.textContent).toBe("Server keySet up by your admin");
    expect(server?.getAttribute("aria-checked")).toBe("false");
    await React.act(async () => server?.click());
    expect(input.vault?.select).toHaveBeenLastCalledWith({
      mode: "deployment_default",
    });
  });

  it("says when the bound key was removed from the Workspace", () => {
    const { dialog } = openDialog([
      vaultInput({
        configured: false,
        shared_credential_id: "gone",
        shared_credential_missing: true,
      }),
    ]);
    expect(dialog.textContent).toContain("This node's key was removed");
    expect(dialog.querySelector('[aria-checked="true"]')).toBeNull();
  });

  it("invites an owner to add the first key", () => {
    const unbound = {
      configured: false,
      effective_source: "none" as const,
      effective_credential_id: null,
      effective_verification_status: null,
      shared_binding_mode: "none" as const,
      shared_credential_id: null,
    };
    const owner = openDialog([
      vaultInput(unbound, { credentials: [], canManageShared: true }),
    ]).dialog;
    const empty = only(owner, '[data-connection-empty="owner"]');
    expect(empty.textContent).toContain(COMPATIBILITY);
    expect(empty.querySelector("[data-vault-draft]")).not.toBeNull();
    expect(owner.querySelector('[role="radiogroup"]')).toBeNull();
  });

  it("tells an editor whom to ask for the first key", () => {
    const { dialog } = openDialog([
      vaultInput(
        { configured: false, shared_binding_mode: "none" },
        { credentials: [], canManageShared: false },
      ),
    ]);
    expect(only(dialog, '[data-connection-empty="member"]').textContent).toBe(
      "No keys in this workspace yet. Ask someone who manages API keys to add one.",
    );
    expect(buttonNamed(dialog, "New key")).toBeNull();
  });

  it("opens a draft row under the Workspace's keys and keeps the list", () => {
    const { dialog } = openDialog([
      vaultInput(
        { deployment_default_available: true },
        { canManageShared: true },
      ),
    ]);
    const draft = openDraft(dialog);
    // The list stays: every key, and the server's own under its caption.
    const list = only(dialog, '[role="radiogroup"]');
    expect(row(dialog, "credential:vault-key")).not.toBeNull();
    expect(row(dialog, "deployment_default")).not.toBeNull();
    expect(list.contains(draft)).toBe(true);
    // The draft is the last of the Workspace's keys, above "Built in".
    const builtIn = only(dialog, '[data-connection-group="server"]');
    expect(
      draft.compareDocumentPosition(builtIn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      rowWrap(dialog, "credential:ops-openai")!.compareDocumentPosition(draft) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // One draft at a time: the ghost row steps aside.
    expect(buttonNamed(dialog, "Add a key…")).toBeNull();
    // The key is what to paste, so the caret is already there.
    expect(document.activeElement).toBe(draftField(draft, "API key"));
    expect(draftField(draft, "API key")?.placeholder).toBe("sk-or-…");
    expect(draftField(draft, "API key")?.type).toBe("password");
    expect(draftField(draft, "Key name")?.value).toBe("OpenRouter");
    // A preset's endpoint is fixed: nothing to type.
    expect(draftField(draft, "Base URL")).toBeNull();
    const submit = draftSubmit(draft);
    expect(submit.getAttribute("aria-label")).toBe("Verify and save");
    expect(submit.disabled).toBe(true);
    type(draftField(draft, "API key"), "synthetic-key");
    expect(submit.disabled).toBe(false);
  });

  it("switches provider from the mark's menu, the name following until it is typed", async () => {
    const { dialog } = openDialog([vaultInput({}, { canManageShared: true })]);
    const draft = openDraft(dialog);
    await pickProvider(draft, "gemini");
    expect(draft.getAttribute("data-provider-preset")).toBe("gemini");
    expect(draftField(draft, "Key name")?.value).toBe("Gemini");
    expect(draftField(draft, "API key")?.placeholder).toBe("AIza…");
    expect(
      draft
        .querySelector("[data-vault-draft-provider]")
        ?.getAttribute("aria-label"),
    ).toBe("Provider: Gemini");

    type(draftField(draft, "Key name"), "Research");
    await pickProvider(draft, "openai");
    expect(draft.getAttribute("data-provider-preset")).toBe("openai");
    expect(draftField(draft, "Key name")?.value).toBe("Research");
  });

  it("picks the provider from a pasted key's prefix until one is chosen", async () => {
    const { dialog } = openDialog([vaultInput({}, { canManageShared: true })]);
    const draft = openDraft(dialog);
    type(draftField(draft, "API key"), "sk-proj-synthetic");
    expect(draft.getAttribute("data-provider-preset")).toBe("openai");
    expect(draftField(draft, "Key name")?.value).toBe("OpenAI");
    type(draftField(draft, "API key"), "AIzaSynthetic");
    expect(draft.getAttribute("data-provider-preset")).toBe("gemini");
    expect(draftField(draft, "Key name")?.value).toBe("Gemini");
    type(draftField(draft, "API key"), "sk-or-synthetic");
    expect(draft.getAttribute("data-provider-preset")).toBe("openrouter");

    // A provider picked by hand is kept, whatever the key looks like.
    await pickProvider(draft, "ollama");
    type(draftField(draft, "API key"), "AIzaSynthetic");
    expect(draft.getAttribute("data-provider-preset")).toBe("ollama");
  });

  it("asks Custom for its endpoint and names the key after its host", async () => {
    const create = vi.fn(async (body: CreateCredential) => ({
      ...sharedKey,
      id: "lab-key",
      label: body.label,
    }));
    const input = vaultInput({}, { canManageShared: true, create });
    const { dialog } = openDialog([input]);
    const draft = openDraft(dialog);
    await pickProvider(draft, "custom");
    const url = draftField(draft, "Base URL");
    expect(url?.type).toBe("url");
    expect(url?.required).toBe(true);
    expect(url?.placeholder).toBe("https://…");
    // "Custom" is no name: the field waits for the endpoint's host.
    const name = draftField(draft, "Key name");
    expect(name?.value).toBe("");
    expect(name?.placeholder).toBe("Custom");
    type(url, "https://gateway.lab.example.org/v1");
    expect(name?.placeholder).toBe("gateway.lab.example.org");

    type(draftField(draft, "API key"), "synthetic-lab-key");
    expect(draftSubmit(draft).disabled).toBe(false);
    type(url, "");
    expect(draftSubmit(draft).disabled).toBe(true);
    type(url, "https://gateway.lab.example.org/v1");

    // Enter in the row submits it.
    await React.act(async () => (draft as HTMLFormElement).requestSubmit());
    expect(create).toHaveBeenCalledWith({
      provider_kind: "openai_compatible",
      label: "gateway.lab.example.org",
      value: "synthetic-lab-key",
      verify: true,
      verify_config: { base_url: "https://gateway.lab.example.org/v1" },
      save_if_unverified: false,
    });
    expect(dialog.querySelector("[data-vault-draft]")).toBeNull();
    expect(input.vault?.select).toHaveBeenCalledWith({
      mode: "credential",
      credential_id: "lab-key",
    });
  });

  it("saves an unreachable Workspace key anyway and binds the node to it", async () => {
    // The list as it reads after the save: the new key has its own row.
    const saved: Credential = {
      ...sharedKey,
      id: "team-key",
      label: "Team key",
      verification_status: "unreachable",
      verification_message: "Saved without verification.",
    };
    const input = vaultInput(
      {},
      {
        canManageShared: true,
        credentials: [sharedKey, geminiKey, unreachableKey, saved],
      },
    );
    const { dialog } = openDialog([input]);
    const draft = openDraft(dialog);
    type(draftField(draft, "API key"), "synthetic-workspace-key");
    type(draftField(draft, "Key name"), "Team key");

    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          {
            detail: "Provider unreachable.",
            can_save_unverified: true,
            verification: {
              status: "unreachable",
              message: "Provider unreachable.",
              account_hint: null,
            },
          },
          { status: 422 },
        ),
      )
      .mockResolvedValueOnce(Response.json(saved, { status: 201 }));
    vi.stubGlobal("fetch", fetcher);
    try {
      await React.act(async () => draftSubmit(draft).click());
      expect(fetcher).toHaveBeenLastCalledWith(
        "/api/v1/workspaces/workspace/credentials",
        expect.objectContaining({
          body: expect.stringContaining(
            '"verify_config":{"base_url":"https://openrouter.ai/api/v1"}',
          ),
        }),
      );
      // The answer is said on the row, with the way to keep the key anyway.
      const message = only(draft, '[data-vault-draft-message="warning"]');
      expect(message.textContent).toContain("Provider unreachable.");
      expect(dialog.querySelector("[data-credential-callout]")).toBeNull();
      const saveAnyway = buttonNamed(message, "Save anyway");
      expect(saveAnyway).not.toBeNull();
      await React.act(async () => saveAnyway?.click());
      expect(fetcher).toHaveBeenLastCalledWith(
        "/api/v1/workspaces/workspace/credentials",
        expect.objectContaining({
          body: expect.stringContaining('"save_if_unverified":true'),
        }),
      );
      // The draft is put away, the node runs with the new key.
      expect(dialog.querySelector("[data-vault-draft]")).toBeNull();
      expect(dialog.querySelector('[data-vault-view="pick"]')).not.toBeNull();
      expect(input.vault?.select).toHaveBeenCalledTimes(1);
      expect(input.vault?.select).toHaveBeenCalledWith({
        mode: "credential",
        credential_id: "team-key",
      });
      expect(input.vault?.refresh).toHaveBeenCalled();
      // What the save found is said in the new key's own status slot.
      const word = statusWord(dialog, "credential:team-key");
      expect(word?.textContent).toBe("Unreachable");
      expect(word?.getAttribute("title")).toBe(
        "Saved and now in use. Saved without verification.",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says a refused key on its row and offers no Save anyway", async () => {
    const create = vi.fn(async (): Promise<Credential> => {
      throw new ApiError(
        422,
        "The key could not be verified.",
        "credential.verification_failed",
        {
          extensions: {
            can_save_unverified: false,
            verification: {
              status: "invalid",
              message: "The provider rejected this key.",
              account_hint: null,
            },
          },
        },
      );
    });
    const { dialog } = openDialog([
      vaultInput({}, { canManageShared: true, create }),
    ]);
    const draft = openDraft(dialog);
    type(draftField(draft, "API key"), "synthetic-refused-key");
    await React.act(async () => draftSubmit(draft).click());
    const message = only(draft, '[data-vault-draft-message="danger"]');
    expect(message.textContent).toBe("The provider rejected this key.");
    expect(buttonNamed(draft, "Save anyway")).toBeNull();
    // The row is still the draft, with what was typed.
    expect(draftField(draft, "API key")?.value).toBe("synthetic-refused-key");
    // Editing retracts a message that no longer describes the row.
    type(draftField(draft, "API key"), "synthetic-other-key");
    expect(draft.querySelector("[data-vault-draft-message]")).toBeNull();
  });

  it("leaves the key draft open on composing Escape", () => {
    const { dialog } = openDialog([vaultInput({}, { canManageShared: true })]);
    const draft = openDraft(dialog);
    const field = draftField(draft, "API key")!;

    React.act(() => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          isComposing: true,
          bubbles: true,
        }),
      );
    });

    expect(draft.isConnected).toBe(true);
  });

  it("puts the draft away on Escape or picking another key and keeps the dialog open", () => {
    const { dialog } = openDialog([vaultInput({}, { canManageShared: true })]);
    let draft = openDraft(dialog);
    type(draftField(draft, "API key"), "synthetic-key");
    React.act(() => {
      draftField(draft, "API key")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(dialog.querySelector("[data-vault-draft]")).toBeNull();
    expect(
      document.querySelector('[data-credentials-dialog="node"]'),
    ).not.toBeNull();
    expect(row(dialog, "credential:vault-key")).not.toBeNull();
    // Focus goes back to the ghost row.
    expect(document.activeElement).toBe(buttonNamed(dialog, "Add a key…"));

    draft = openDraft(dialog);
    // A fresh draft: nothing of the last one survives.
    expect(draftField(draft, "API key")?.value).toBe("");
    click(row(dialog, "credential:ops-openai"));
    expect(dialog.querySelector("[data-vault-draft]")).toBeNull();
    expect(buttonNamed(dialog, "Add a key…")).not.toBeNull();
  });

  it("opens the first key's draft by default when the workspace has none", () => {
    const { dialog } = openDialog([
      vaultInput(
        {
          configured: false,
          effective_source: "none",
          effective_credential_id: null,
          effective_verification_status: null,
          shared_binding_mode: "none",
          shared_credential_id: null,
        },
        { credentials: [], canManageShared: true },
      ),
    ]);
    expect(
      dialog.querySelector('[data-connection-empty="owner"]'),
    ).not.toBeNull();
    expect(dialog.querySelector("[data-vault-draft]")).not.toBeNull();
    expect(dialog.querySelector('[role="radiogroup"]')).toBeNull();
  });

  it("draws a single-provider kind's mark bare, with no menu", () => {
    const { dialog } = openDialog([
      vaultInput(
        { provider_kind: "mistral" },
        {
          canManageShared: true,
          credentials: [
            { ...sharedKey, provider_kind: "mistral", base_url: null },
          ],
          provider: { kind: "mistral", fields: [] },
        },
      ),
    ]);
    const draft = openDraft(dialog);
    expect(draft.querySelector("[data-vault-draft-provider]")).toBeNull();
    expect(draftField(draft, "Key name")?.value).toBe("Mistral");
    expect(draftField(draft, "API key")?.placeholder).toBe("Paste key");
    expect(draftField(draft, "Base URL")).toBeNull();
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

  it("shows a read-only status while the node is unsaved", () => {
    const { dialog } = openDialog([
      { ...configured, state: "unknown", ready: false },
    ]);
    expect(dialog.querySelector('[role="status"]')?.textContent).toBe(
      "Save node first",
    );
    expect(dialog.querySelector('input[type="password"]')).toBeNull();
  });

  it("closes on Escape", () => {
    const { dialog } = openDialog([vaultInput()]);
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
        name: "mistral_api_key",
        title: "Mistral API key",
      },
      {
        ...vaultInput(),
        name: "reducto_api_key",
        title: "Reducto API key",
      },
    ]);
    expect(
      dialog.querySelector('[data-vault-credential="mistral_api_key"]'),
    ).not.toBeNull();
    expect(
      dialog.querySelector('[data-vault-credential="reducto_api_key"]'),
    ).not.toBeNull();
    // Several keys: the dialog says so, and each one is named.
    expect(dialog.querySelector("h2")?.textContent).toBe("Provider keys");
    expect(
      [...dialog.querySelectorAll("[data-vault-credential] h3")].map(
        (heading) => heading.textContent,
      ),
    ).toEqual(["Mistral API key", "Reducto API key"]);
  });
});
