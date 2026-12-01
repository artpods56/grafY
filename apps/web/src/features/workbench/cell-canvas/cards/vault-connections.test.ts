import { describe, expect, it } from "vitest";

import type { Credential, NodeCredentialStatus } from "@/lib/api";

import { connectionRows } from "./vault-connections";

const key = (over: Partial<Credential>): Credential => ({
  id: "k",
  scope: "shared",
  provider_kind: "openai_compatible",
  label: "Key",
  key_hint: "••••1111",
  usable: true,
  supports_verification: true,
  verification_status: "valid",
  verification_message: null,
  verification_hint: null,
  verified_at: null,
  created_at: "2026-09-01T10:00:00Z",
  updated_at: "2026-09-01T10:00:00Z",
  ...over,
});

const status: NodeCredentialStatus = {
  node_id: "n",
  name: "api_key",
  configured: false,
  provider_kind: "openai_compatible",
  supports_verification: true,
  effective_source: "none",
  effective_credential_id: null,
  effective_credential_label: null,
  effective_verification_status: null,
  shared_binding_mode: "none",
  shared_credential_id: null,
  shared_credential_label: null,
  shared_credential_missing: false,
  personal_override_mode: "none",
  personal_credential_id: null,
  deployment_default_available: false,
};

const credentials = [
  key({ id: "team", label: "Team", base_url: "https://openrouter.ai/api/v1" }),
  key({ id: "mine", scope: "personal", label: "Mine", base_url: null }),
  key({ id: "broken", label: "Broken", usable: false }),
];

describe("connectionRows", () => {
  it("groups keys by owner and marks the personal pick", () => {
    const rows = connectionRows({
      scope: "personal",
      status: {
        ...status,
        shared_binding_mode: "credential",
        shared_credential_id: "team",
        personal_override_mode: "credential",
        personal_credential_id: "mine",
      },
      credentials,
    });
    expect(rows.map((row) => [row.group, row.id, row.active])).toEqual([
      ["workspace", "credential:team", false],
      ["workspace", "credential:broken", false],
      ["personal", "credential:mine", true],
    ]);
    // Each key says which provider it is for; host and tail go to the tooltip.
    expect(rows[0]).toMatchObject({
      icon: "openrouter",
      aside: "OpenRouter",
      tooltip: "openrouter.ai  ••••1111",
      everyonesDefault: true,
      // Picking everyone's default is following it.
      selection: { scope: "personal", binding: { mode: "none" } },
    });
    // An OpenAI-compatible key saved without an endpoint runs against OpenAI.
    expect(rows[2]).toMatchObject({
      icon: "openai",
      aside: "OpenAI",
      everyonesDefault: false,
    });
    expect(rows[1]?.disabled).toBe(true);
  });

  it("chooses everyone's default for someone who has not picked", () => {
    const rows = connectionRows({
      scope: "personal",
      status: {
        ...status,
        shared_binding_mode: "credential",
        shared_credential_id: "team",
      },
      credentials,
    });
    expect(rows.filter((row) => row.active).map((row) => row.id)).toEqual([
      "credential:team",
    ]);
  });

  it("sets the default for everyone from shared and server keys only", () => {
    const rows = connectionRows({
      scope: "shared",
      status: {
        ...status,
        shared_binding_mode: "deployment_default",
        deployment_default_available: true,
      },
      credentials,
    });
    // A personal key can never be everyone's default, so it is not offered.
    expect(rows.map((row) => row.id)).toEqual([
      "personal",
      "credential:team",
      "credential:broken",
      "deployment_default",
    ]);
    expect(rows.at(-1)).toMatchObject({
      active: true,
      selection: { scope: "shared", binding: { mode: "deployment_default" } },
    });
  });

  it("keeps a chosen server key visible after the server drops it", () => {
    const rows = connectionRows({
      scope: "personal",
      status: { ...status, personal_override_mode: "deployment_default" },
      credentials: [],
    });
    expect(rows.at(-1)).toMatchObject({
      id: "deployment_default",
      active: true,
      disabled: true,
    });
  });
});
