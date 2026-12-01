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
 * The rows of a node's connection picker, as data: which keys a person can
 * run the node with, grouped by who owns them, and which one is chosen in the
 * scope they are editing — their own runs, or the graph's default for
 * everyone. Pure, so the picker draws it and a test reads it directly.
 */

/** Whose choice the picker edits: this person's override, or the graph default. */
export type ConnectionScope = "personal" | "shared";

export type ConnectionGroup = "default" | "workspace" | "personal" | "server";

export type ConnectionIcon = ProviderIconName | "graph" | "user" | "none";

export interface ConnectionRow {
  id: string;
  group: ConnectionGroup;
  label: string;
  /** The endpoint's host and the key's last characters, or what the row means. */
  detail: string | null;
  icon: ConnectionIcon;
  verification: CredentialVerificationStatus | null;
  active: boolean;
  disabled: boolean;
  /** Why a row cannot be picked, for its tooltip. */
  reason?: string;
  selection: NodeCredentialSelection | null;
}

export const CONNECTION_GROUP_LABEL: Record<
  Exclude<ConnectionGroup, "default">,
  string
> = {
  workspace: "Workspace",
  personal: "Personal",
  server: "Server",
};

/** `openrouter.ai · ••••1234`: where a key goes and which key it is. */
export function credentialDetail(credential: Credential): string | null {
  const host =
    credentialHost(credential.base_url) ??
    (credential.provider_kind === "openai_compatible"
      ? credentialHost(inferPreset(credential.provider_kind, null).baseUrl)
      : null);
  const parts = [host, credential.key_hint].filter((part): part is string =>
    Boolean(part),
  );
  return parts.length > 0 ? parts.join(" · ") : null;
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

function credentialRow(
  credential: Credential,
  scope: ConnectionScope,
  activeId: string | null,
): ConnectionRow {
  const personalOnly = scope === "shared" && credential.scope === "personal";
  const reason = !credential.usable
    ? "This server cannot read this key."
    : personalOnly
      ? "A personal key can only run your own runs."
      : undefined;
  return {
    id: `credential:${credential.id}`,
    group: credential.scope === "shared" ? "workspace" : "personal",
    label: credential.label,
    detail: credentialDetail(credential),
    icon: inferPreset(credential.provider_kind, credential.base_url).icon,
    verification: credential.verification_status,
    active: credential.id === activeId,
    disabled: reason !== undefined,
    ...(reason ? { reason } : {}),
    selection: selectionFor(scope, {
      mode: "credential",
      credential_id: credential.id,
    }),
  };
}

function missingRow(label: string): ConnectionRow {
  return {
    id: "credential:missing",
    group: "default",
    label,
    detail: "Removed or no longer shared",
    icon: "none",
    verification: null,
    active: true,
    disabled: true,
    selection: null,
  };
}

/** What the graph's default is now, in words for the personal "Graph default" row. */
function graphDefaultDetail(status: NodeCredentialStatus): string {
  switch (status.shared_binding_mode) {
    case "credential":
      return status.shared_credential_label ?? "A shared key";
    case "deployment_default":
      return "Server key";
    case "personal":
      return "Each person's own key";
    default:
      return "Not set";
  }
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
  const mode =
    scope === "personal"
      ? status.personal_override_mode
      : status.shared_binding_mode;
  const chosenId =
    mode !== "credential"
      ? null
      : scope === "personal"
        ? (status.personal_credential_id ?? null)
        : (status.shared_credential_id ?? null);

  if (scope === "personal") {
    rows.push({
      id: "none",
      group: "default",
      label: "Graph default",
      detail: graphDefaultDetail(status),
      icon: "graph",
      verification: null,
      // A legacy "use the shared binding" override means the same thing.
      active: mode === "none" || mode === "shared",
      disabled: false,
      selection: selectionFor(scope, { mode: "none" }),
    });
  } else {
    rows.push(
      {
        id: "none",
        group: "default",
        label: "No graph default",
        detail: "Everyone picks their own key",
        icon: "none",
        verification: null,
        active: mode === "none",
        disabled: false,
        selection: selectionFor(scope, { mode: "none" }),
      },
      {
        id: "personal",
        group: "default",
        label: "Each person's own key",
        detail: "Runs with whoever starts the run",
        icon: "user",
        verification: null,
        active: mode === "personal",
        disabled: false,
        selection: { scope, binding: { mode: "personal" } },
      },
    );
  }

  // The chosen key is gone: say so where the choice is, above the keys left.
  const known = credentials.some((credential) => credential.id === chosenId);
  if (mode === "credential" && !known) {
    rows.push(
      missingRow(
        scope === "shared"
          ? "Shared key unavailable"
          : "Selected key unavailable",
      ),
    );
  }
  for (const group of ["workspace", "personal"] as const) {
    for (const credential of credentials) {
      const owner = credential.scope === "shared" ? "workspace" : "personal";
      if (owner === group)
        rows.push(credentialRow(credential, scope, chosenId));
    }
  }

  const serverChosen = mode === "deployment_default";
  if (status.deployment_default_available || serverChosen) {
    rows.push({
      id: "deployment_default",
      group: "server",
      label: "Server key",
      detail: status.deployment_default_available
        ? "The deployment's own key"
        : "Not available on this server",
      icon: "server",
      verification: null,
      active: serverChosen,
      disabled: !status.deployment_default_available,
      selection: selectionFor(scope, { mode: "deployment_default" }),
    });
  }
  return rows;
}
