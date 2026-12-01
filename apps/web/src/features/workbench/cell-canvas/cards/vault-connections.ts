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
 * The rows of a node's key picker, as data: which keys a person can run the
 * node with, grouped by who owns them, and which one is chosen for the choice
 * they are making — for their own runs, or for everyone. Pure, so the picker
 * draws it and a test reads it directly.
 *
 * "For me" has no separate "follow the default" row. The key everyone runs is
 * marked on its own row, and picking it clears the person's own pick, so they
 * keep following the default when it changes. A person who has not picked a
 * key sees the default's row chosen.
 */

/** Whose choice the picker edits: this person's override, or the graph default. */
export type ConnectionScope = "personal" | "shared";

export type ConnectionGroup = "default" | "workspace" | "personal" | "server";

export type ConnectionIcon = ProviderIconName | "user" | "none";

export interface ConnectionRow {
  id: string;
  group: ConnectionGroup;
  label: string;
  /** After the name: an endpoint the person typed, or what the row means. */
  note: string | null;
  /** Right-aligned: the key's last characters, to tell keys apart. */
  keyHint: string | null;
  /** Which provider and endpoint, for the row's tooltip. */
  tooltip: string | null;
  icon: ConnectionIcon;
  verification: CredentialVerificationStatus | null;
  active: boolean;
  /** "For me": this is the key everyone runs unless they pick their own. */
  everyonesDefault: boolean;
  disabled: boolean;
  /** Why a row cannot be picked, for its tooltip. */
  reason?: string;
  selection: NodeCredentialSelection | null;
}

export const CONNECTION_GROUP_LABEL: Record<
  Exclude<ConnectionGroup, "default">,
  string
> = {
  workspace: "Shared in workspace",
  personal: "Only you",
  server: "Built in",
};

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

type CommonBinding =
  | { mode: "none" }
  | { mode: "deployment_default" }
  | { mode: "credential"; credential_id: string };

function selectionFor(
  scope: ConnectionScope,
  binding: CommonBinding,
): NodeCredentialSelection {
  return scope === "shared" ? { scope, binding } : { scope, binding };
}

function missingRow(): ConnectionRow {
  return {
    id: "credential:missing",
    group: "default",
    label: "Key unavailable",
    note: "Removed or no longer shared",
    keyHint: null,
    tooltip: null,
    icon: "none",
    verification: null,
    active: true,
    everyonesDefault: false,
    disabled: true,
    selection: null,
  };
}

export function connectionRows({
  scope,
  status,
  credentials,
}: {
  scope: ConnectionScope;
  status: NodeCredentialStatus;
  credentials: readonly Credential[];
}): ConnectionRow[] {
  const rows: ConnectionRow[] = [];
  const shared = status.shared_binding_mode;
  const sharedKeyId =
    shared === "credential" ? (status.shared_credential_id ?? null) : null;
  // A legacy "use the shared binding" override means the same as none.
  const following =
    scope === "personal" &&
    (status.personal_override_mode === "none" ||
      status.personal_override_mode === "shared");
  const mode = scope === "personal" ? status.personal_override_mode : shared;
  const chosenId =
    mode === "credential"
      ? scope === "personal"
        ? (status.personal_credential_id ?? null)
        : sharedKeyId
      : null;

  if (scope === "shared") {
    rows.push({
      id: "personal",
      group: "default",
      label: "Each person picks their own",
      note: null,
      keyHint: null,
      tooltip: "Runs with the key of whoever starts the run",
      icon: "user",
      verification: null,
      active: shared === "personal",
      everyonesDefault: false,
      disabled: false,
      selection: { scope, binding: { mode: "personal" } },
    });
  }

  // The chosen key is gone: say so where the choice is, above the keys left.
  const known = credentials.some((credential) => credential.id === chosenId);
  if (mode === "credential" && !known) rows.push(missingRow());

  // A personal key can only run its owner's runs, so it is never a default.
  const groups =
    scope === "shared"
      ? (["workspace"] as const)
      : (["workspace", "personal"] as const);
  for (const group of groups) {
    for (const credential of credentials) {
      const owner = credential.scope === "shared" ? "workspace" : "personal";
      if (owner !== group) continue;
      const everyonesDefault =
        scope === "personal" && credential.id === sharedKeyId;
      const reason = credential.usable
        ? undefined
        : "This server cannot read this key.";
      rows.push({
        id: `credential:${credential.id}`,
        group,
        label: credential.label,
        note: typedEndpoint(credential),
        keyHint: credential.key_hint ?? null,
        tooltip:
          [
            inferPreset(credential.provider_kind, credential.base_url).name,
            credentialEndpoint(credential),
          ]
            .filter(Boolean)
            .join("  ") || null,
        icon: inferPreset(credential.provider_kind, credential.base_url).icon,
        verification: credential.verification_status,
        active: credential.id === chosenId || (following && everyonesDefault),
        everyonesDefault,
        disabled: reason !== undefined,
        ...(reason ? { reason } : {}),
        // Picking everyone's default is following it.
        selection: everyonesDefault
          ? selectionFor(scope, { mode: "none" })
          : selectionFor(scope, {
              mode: "credential",
              credential_id: credential.id,
            }),
      });
    }
  }

  const serverChosen = mode === "deployment_default";
  const serverIsDefault =
    scope === "personal" && shared === "deployment_default";
  if (status.deployment_default_available || serverChosen) {
    rows.push({
      id: "deployment_default",
      group: "server",
      label: "Server key",
      note: status.deployment_default_available
        ? "Set up by your admin"
        : "No longer available",
      keyHint: null,
      tooltip: null,
      icon: "server",
      verification: null,
      active: serverChosen || (following && serverIsDefault),
      everyonesDefault: serverIsDefault,
      disabled: !status.deployment_default_available,
      selection: selectionFor(scope, {
        mode: serverIsDefault ? "none" : "deployment_default",
      }),
    });
  }
  return rows;
}
