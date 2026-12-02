import {
  credentialHost,
  inferPreset,
  type ProviderIconName,
} from "@/features/credentials/provider-presets";
import type {
  Credential,
  CredentialVerificationStatus,
  NodeCredentialStatus,
} from "@/lib/api";
import type { NodeCredentialSelection } from "../../authoring/node-secrets";

/**
 * The rows of a node's key picker, as data: the Workspace's keys and, when the
 * deployment has one, its built-in Server key. A node's key slot has one
 * binding for everyone in the Workspace, so the chosen row is the same for
 * every person who opens the picker. Pure, so the picker draws it and a test
 * reads it directly.
 */

export type ConnectionGroup = "workspace" | "server";

export interface ConnectionRow {
  id: string;
  group: ConnectionGroup;
  label: string;
  /** Second line: who provides the key (`OpenRouter`, `Set up by your admin`). */
  provider: string;
  /** Second line, after the provider: an endpoint the person typed. */
  host: string | null;
  /** Second line, last: the key's tail, only where it tells keys apart. */
  keyHint: string | null;
  /** Which provider and endpoint, for the row's tooltip. */
  tooltip: string | null;
  icon: ProviderIconName;
  /** The Workspace key behind the row, for re-verifying it in place. */
  credentialId: string | null;
  verification: CredentialVerificationStatus | null;
  active: boolean;
  disabled: boolean;
  /** Why a row cannot be picked, for its tooltip. */
  reason?: string;
  selection: NodeCredentialSelection;
}

/** `openrouter.ai`: the host a key is sent to, when it has one. */
export function credentialEndpoint(credential: Credential): string | null {
  const host = credentialHost(credential.base_url);
  if (host) return host;
  if (credential.provider_kind !== "openai_compatible") return null;
  return credentialHost(inferPreset(credential.provider_kind, null).baseUrl);
}

/**
 * The endpoint worth saying on the row: one the person typed (a local Ollama,
 * a Custom gateway). A known provider's own endpoint goes without saying.
 */
function typedEndpoint(credential: Credential): string | null {
  const preset = inferPreset(credential.provider_kind, credential.base_url);
  return preset.editUrl ? credentialEndpoint(credential) : null;
}

/** A health worth saying in words: anything but a key the provider accepted. */
export function troubledVerification(
  status: CredentialVerificationStatus | null,
): boolean {
  return (
    status === "invalid" ||
    status === "unreachable" ||
    status === "egress_blocked"
  );
}

export function connectionRows({
  status,
  credentials,
}: {
  status: NodeCredentialStatus;
  credentials: readonly Credential[];
}): ConnectionRow[] {
  const binding = status.shared_binding_mode;
  const chosenId =
    binding === "credential" ? (status.shared_credential_id ?? null) : null;

  const rows: ConnectionRow[] = credentials.map((credential) => {
    const preset = inferPreset(credential.provider_kind, credential.base_url);
    const active = credential.id === chosenId;
    const reason = credential.usable
      ? undefined
      : "This server cannot read this key.";
    const keyHint = credential.key_hint;
    return {
      id: `credential:${credential.id}`,
      group: "workspace",
      label: credential.label,
      provider: preset.name,
      host: typedEndpoint(credential),
      keyHint: keyHint ?? null,
      tooltip:
        [preset.name, credentialEndpoint(credential)]
          .filter(Boolean)
          .join("  ") || null,
      icon: preset.icon,
      credentialId: credential.id,
      verification:
        active && status.effective_source === "shared_credential"
          ? (status.effective_verification_status ??
            credential.verification_status)
          : credential.verification_status,
      active,
      disabled: reason !== undefined,
      ...(reason ? { reason } : {}),
      selection: { mode: "credential", credential_id: credential.id },
    };
  });

  const serverChosen = binding === "deployment_default";
  if (status.deployment_default_available || serverChosen) {
    rows.push({
      id: "deployment_default",
      group: "server",
      label: "Server key",
      provider: status.deployment_default_available
        ? "Set up by your admin"
        : "No longer available",
      host: null,
      keyHint: null,
      tooltip: null,
      icon: "server",
      credentialId: null,
      verification: null,
      active: serverChosen,
      disabled: !status.deployment_default_available,
      selection: { mode: "deployment_default" },
    });
  }
  return rows;
}
