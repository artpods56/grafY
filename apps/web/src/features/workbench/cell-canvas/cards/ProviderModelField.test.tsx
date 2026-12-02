// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ScalarSchemaField } from "../../config-ui/config-schema";
import type { CellSecretInputSpec } from "../cell-contracts";
import {
  ProviderModelField,
  clearProviderModelCache,
} from "./ProviderModelField";

const MODEL_FIELD: ScalarSchemaField = {
  name: "model",
  title: "Model",
  type: "string",
  widget: "provider-model",
  defaultValue: "gpt-4.1-mini",
  required: true,
  nullable: false,
};

function makeConfiguredSecret(
  listModels: () => Promise<{
    status: "ok" | "invalid" | "unreachable" | "egress_blocked" | "unsupported";
    models: string[];
    total_count: number;
    truncated: boolean;
    message?: string | null;
  }>,
): CellSecretInputSpec {
  return {
    name: "api_key",
    title: "API key",
    state: "configured",
    ready: true,
    revision: "proj-1:[]",
    vault: {
      workspaceId: "ws-1",
      canManageShared: true,
      canEditShared: true,
      canVerify: true,
      credentials: [],
      status: {
        node_id: "node-1",
        name: "api_key",
        configured: true,
        provider_kind: "openai_compatible",
        effective_source: "shared_credential",
        effective_credential_id: "cred-1",
        effective_credential_label: "Key A",
        effective_verification_status: "valid",
        shared_binding_mode: "credential",
        shared_credential_id: "cred-1",
        shared_credential_label: "Key A",
        shared_credential_missing: false,
        deployment_default_available: false,
        supports_verification: true,
        supports_model_listing: true,
      },
      provider: { kind: "openai_compatible", fields: [] },
      select: vi.fn(async () => {}),
      verify: vi.fn(async () => ({
        status: "valid" as const,
        message: "ok",
        account_hint: null,
      })),
      listModels,
      refresh: vi.fn(async () => {}),
    },
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  clearProviderModelCache();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe("ProviderModelField", () => {
  it("loads provider models on demand and lets the user pick one", async () => {
    const listModels = vi.fn(async () => ({
      status: "ok" as const,
      models: ["model-alpha", "model-beta"],
      total_count: 2,
      truncated: false,
      message: null,
    }));
    const onChange = vi.fn();

    await act(async () => {
      root.render(
        <ProviderModelField
          field={MODEL_FIELD}
          label="Model"
          value="gpt-4.1-mini"
          readOnly={false}
          secretInputs={[makeConfiguredSecret(listModels)]}
          onChange={onChange}
        />,
      );
    });

    expect(listModels).not.toHaveBeenCalled();

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Choose Model"]',
    );
    expect(trigger).not.toBeNull();

    await act(async () => {
      trigger!.click();
    });

    expect(listModels).toHaveBeenCalledTimes(1);
    const options = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    );
    expect(options.map((el) => el.textContent)).toEqual([
      "model-alpha",
      "model-beta",
    ]);

    await act(async () => {
      options[1]!.click();
    });

    expect(onChange).toHaveBeenCalledWith("model-beta");
  });

  it("stays a plain text input when no credential is configured", async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <ProviderModelField
          field={MODEL_FIELD}
          label="Model"
          value="gpt-4.1-mini"
          readOnly={false}
          secretInputs={[]}
          onChange={onChange}
        />,
      );
    });

    expect(
      container.querySelector('button[aria-label="Choose Model"]'),
    ).toBeNull();
    const input = container.querySelector<HTMLInputElement>("input");
    expect(input?.value).toBe("gpt-4.1-mini");
  });
});
