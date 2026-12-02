import { describe, expect, it } from "vitest";

import type { Credential, NodeCredentialStatus } from "@/lib/api";

import { connectionRows, troubledVerification } from "./vault-connections";

const key = (over: Partial<Credential>): Credential => ({
  id: "k",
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
  supports_model_listing: true,
  effective_source: "none",
  effective_credential_id: null,
  effective_credential_label: null,
  effective_verification_status: null,
  shared_binding_mode: "none",
  shared_credential_id: null,
  shared_credential_label: null,
  shared_credential_missing: false,
  deployment_default_available: false,
};

const credentials = [
  key({ id: "team", label: "Team", base_url: "https://openrouter.ai/api/v1" }),
  key({ id: "plain", label: "Plain", base_url: null }),
  key({ id: "broken", label: "Broken", usable: false }),
];

describe("connectionRows", () => {
  it("lists the Workspace's keys and marks the node's one binding", () => {
    const rows = connectionRows({
      status: {
        ...status,
        configured: true,
        effective_source: "shared_credential",
        effective_verification_status: "invalid",
        shared_binding_mode: "credential",
        shared_credential_id: "team",
      },
      credentials,
    });
    expect(rows.map((row) => [row.group, row.id, row.active])).toEqual([
      ["workspace", "credential:team", true],
      ["workspace", "credential:plain", false],
      ["workspace", "credential:broken", false],
    ]);
    // A known provider's endpoint goes without saying; the tail tells keys apart.
    expect(rows[0]).toMatchObject({
      icon: "openrouter",
      provider: "OpenRouter",
      host: null,
      keyHint: "••••1111",
      tooltip: "OpenRouter  openrouter.ai",
      credentialId: "team",
      // The chosen row says how the key that runs the node stands.
      verification: "invalid",
      selection: { mode: "credential", credential_id: "team" },
    });
    // An OpenAI-compatible key saved without an endpoint runs against OpenAI.
    expect(rows[1]).toMatchObject({ icon: "openai", provider: "OpenAI" });
    expect(rows[2]?.disabled).toBe(true);
  });

  it("says an endpoint the person typed, and keeps known providers' key tails", () => {
    const [ollama, custom] = connectionRows({
      status,
      credentials: [
        key({ id: "o", base_url: "https://ollama.com/v1" }),
        key({ id: "c", base_url: "https://gateway.example.org/v1" }),
      ],
    });
    expect(ollama).toMatchObject({
      icon: "ollama",
      provider: "Ollama",
      host: null,
      keyHint: "••••1111",
    });
    expect(custom).toMatchObject({
      icon: "globe",
      provider: "Custom",
      host: "gateway.example.org",
      keyHint: "••••1111",
    });
  });

  it("offers the server key after the Workspace's keys", () => {
    const rows = connectionRows({
      status: {
        ...status,
        shared_binding_mode: "deployment_default",
        deployment_default_available: true,
      },
      credentials,
    });
    expect(rows.map((row) => row.id)).toEqual([
      "credential:team",
      "credential:plain",
      "credential:broken",
      "deployment_default",
    ]);
    expect(rows.at(-1)).toMatchObject({
      group: "server",
      provider: "Set up by your admin",
      keyHint: null,
      active: true,
      selection: { mode: "deployment_default" },
    });
  });

  it("keeps a chosen server key visible after the server drops it", () => {
    const rows = connectionRows({
      status: { ...status, shared_binding_mode: "deployment_default" },
      credentials: [],
    });
    expect(rows.at(-1)).toMatchObject({
      id: "deployment_default",
      provider: "No longer available",
      active: true,
      disabled: true,
    });
  });

  it("marks no row when the bound key is gone", () => {
    const rows = connectionRows({
      status: {
        ...status,
        shared_binding_mode: "credential",
        shared_credential_id: "gone",
        shared_credential_missing: true,
      },
      credentials,
    });
    expect(rows.some((row) => row.active)).toBe(false);
  });
});

describe("troubledVerification", () => {
  it("names only a health worth saying in words", () => {
    expect(troubledVerification("invalid")).toBe(true);
    expect(troubledVerification("unreachable")).toBe(true);
    expect(troubledVerification("egress_blocked")).toBe(true);
    expect(troubledVerification("valid")).toBe(false);
    expect(troubledVerification("unverified")).toBe(false);
    expect(troubledVerification(null)).toBe(false);
  });
});
