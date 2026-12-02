"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import type {
  CreateCredential,
  Credential,
  CredentialVerification,
  NodeCredentialStatus,
} from "@/lib/api";
import { ApiError } from "@/lib/api/client";
import {
  CellCredentialsBody,
  CellCredentialsDialog,
  credentialsTitle,
} from "@/features/workbench/cell-canvas/cards/CellCredentialsDialog";
import type { CellSecretInputSpec } from "@/features/workbench/cell-canvas/cell-contracts";
import type {
  NodeCredentialSelection,
  WorkflowNodeSecretState,
} from "@/features/workbench/authoring/node-secrets";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { SandboxShell } from "../../SandboxShell";

/**
 * Every face of a node's credentials dialog, in one place.
 *
 * This draws the credentials dialog with a fixture Workspace vault beside the
 * card whose key button opens it.
 */

const s = stylex.create({
  stage: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-start",
    gap: "24px",
    minHeight: "420px",
  },
  plate: {
    width: "300px",
    minHeight: "150px",
    padding: "12px",
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurface,
    boxShadow: `0 0 0 1px ${tokens.colorBorder}, 0 18px 40px rgba(0,0,0,0.35)`,
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: "6px",
  },
  title: {
    marginRight: "auto",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
  },
  /** `DialogContent size="form"`, drawn in place: its width, edge and spacing. */
  frame: {
    boxSizing: "border-box",
    width: "min(520px, 100%)",
    borderRadius: tokens.radiusLg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    backgroundColor: tokens.colorSurface,
    boxShadow: "0 18px 40px rgba(0,0,0,0.18)",
  },
  frameHeader: {
    paddingTop: tokens.space4,
    paddingRight: tokens.space6,
    paddingBottom: tokens.space2,
    paddingLeft: tokens.space4,
  },
  frameTitle: {
    margin: 0,
    color: tokens.colorText,
    fontSize: tokens.fontSizeLg,
    fontWeight: 700,
    lineHeight: 1.3,
  },
  frameNote: {
    margin: 0,
    marginTop: tokens.space1,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
  frameBody: {
    paddingTop: tokens.space2,
    paddingRight: tokens.space4,
    paddingBottom: tokens.space4,
    paddingLeft: tokens.space4,
  },
});

const NODE_TITLE = "Ask a model";

const openRouterKey: Credential = {
  id: "vault-openrouter",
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

const openAiKey: Credential = {
  ...openRouterKey,
  id: "vault-openai",
  label: "OpenAI production",
  key_hint: "••••a7f2",
  base_url: "https://api.openai.com/v1",
  verification_status: "unreachable",
  verification_message: "The provider could not be reached.",
};

const geminiKey: Credential = {
  ...openRouterKey,
  id: "vault-gemini",
  label: "Research Gemini",
  key_hint: "••••9876",
  base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
};

const ollamaKey: Credential = {
  ...openRouterKey,
  id: "vault-ollama",
  label: "Ollama Cloud",
  key_hint: "••••5c2a",
  base_url: "https://ollama.com/v1",
  verification_status: "unverified",
  verification_message: null,
};

const customKey: Credential = {
  ...openRouterKey,
  id: "vault-custom",
  label: "Lab gateway with a long name that has to truncate cleanly",
  key_hint: "••••c0de",
  base_url: "https://gateway.lab.example.org/v1",
  verification_status: "invalid",
  verification_message: "The provider rejected this key.",
};

const WORKSPACE_KEYS = [
  openRouterKey,
  openAiKey,
  geminiKey,
  ollamaKey,
  customKey,
];

const baseStatus: NodeCredentialStatus = {
  node_id: "ask-model",
  name: "api_key",
  configured: true,
  provider_kind: "openai_compatible",
  supports_verification: true,
  supports_model_listing: true,
  effective_source: "shared_credential",
  effective_credential_id: openRouterKey.id,
  effective_credential_label: openRouterKey.label,
  effective_verification_status: "valid",
  shared_binding_mode: "credential",
  shared_credential_id: openRouterKey.id,
  shared_credential_label: openRouterKey.label,
  shared_credential_missing: false,
  deployment_default_available: false,
};

const UNBOUND: Partial<NodeCredentialStatus> = {
  configured: false,
  effective_source: "none",
  effective_credential_id: null,
  effective_credential_label: null,
  effective_verification_status: null,
  shared_binding_mode: "none",
  shared_credential_id: null,
  shared_credential_label: null,
};

const settle = () =>
  new Promise<void>((resolve) => window.setTimeout(resolve, 900));

function vault(
  status: Partial<NodeCredentialStatus>,
  over: Partial<NonNullable<CellSecretInputSpec["vault"]>> = {},
): NonNullable<CellSecretInputSpec["vault"]> {
  return {
    workspaceId: "workspace",
    canEditShared: true,
    canVerify: true,
    canManageShared: true,
    settingsHref: "/workspaces/sandbox/settings#credentials",
    credentials: WORKSPACE_KEYS,
    provider: { kind: "openai_compatible", fields: [] },
    // Slow enough to see the chosen row's spinner.
    select: settle,
    verify: async (): Promise<CredentialVerification> => {
      await settle();
      return { status: "valid", message: "Verified.", account_hint: null };
    },
    refresh: async () => {},
    ...over,
    status: { ...baseStatus, ...status },
  };
}

function credentialSlot(state: WorkflowNodeSecretState): CellSecretInputSpec {
  return {
    name: "api_key",
    title: "API key",
    description: "Write-only key for the provider behind this node.",
    state,
    ready: true,
    revision: "rev-1",
  };
}

interface Variant {
  id: string;
  label: string;
  caption: string;
  inputs: () => readonly CellSecretInputSpec[];
}

const VARIANTS: readonly Variant[] = [
  {
    id: "vault-workspace",
    label: "Workspace keys",
    caption:
      "A provider node in a Workspace with five keys and the deployment's Server key. The chosen row has a tinted surface and a check; a troubled key says so in words with a re-verify beside it; a healthy one says nothing. Picking a row spins on that row until the binding saves. “New key” opens a draft row under the Workspace's keys: a key with `offline` in it offers “Save anyway”, one with `bad` in it is refused.",
    inputs: () => [
      {
        ...credentialSlot("configured"),
        vault: vault({ deployment_default_available: true }),
      },
    ],
  },
  {
    id: "vault-empty-owner",
    label: "Empty, owner",
    caption:
      "No keys yet, seen by someone who may add one: what a key here can be, and a primary “New key” that opens the draft row in place.",
    inputs: () => [
      {
        ...credentialSlot("unconfigured"),
        vault: vault(UNBOUND, { credentials: [] }),
      },
    ],
  },
  {
    id: "vault-empty-editor",
    label: "Empty, editor",
    caption:
      "No keys yet, seen by a Team editor who cannot add one: who to ask, and the way to Settings.",
    inputs: () => [
      {
        ...credentialSlot("unconfigured"),
        vault: vault(UNBOUND, { credentials: [], canManageShared: false }),
      },
    ],
  },
  {
    id: "vault-invalid",
    label: "Invalid key",
    caption:
      "The bound key was refused by the provider: an error on the card, the word on its row, and a re-verify right there.",
    inputs: () => [
      {
        ...credentialSlot("configured"),
        vault: vault({
          effective_verification_status: "invalid",
          effective_credential_id: customKey.id,
          effective_credential_label: customKey.label,
          shared_credential_id: customKey.id,
          shared_credential_label: customKey.label,
        }),
      },
    ],
  },
  {
    id: "vault-missing",
    label: "Missing key",
    caption:
      "The node is bound to a key that was deleted from the Workspace, so it cannot run until someone picks another.",
    inputs: () => [
      {
        ...credentialSlot("configured"),
        vault: vault({
          configured: false,
          effective_verification_status: null,
          effective_credential_id: null,
          effective_credential_label: null,
          shared_credential_id: "deleted-key",
          shared_credential_label: null,
          shared_credential_missing: true,
        }),
      },
    ],
  },
  {
    id: "vault-multi",
    label: "Two keys",
    caption:
      "ocr.export_label_studio declares two keys. Both stack in one dialog under their own names; the title turns plural.",
    inputs: () => [
      {
        ...credentialSlot("configured"),
        name: "label_studio_token",
        title: "Label Studio API token",
        vault: vault(
          {
            name: "label_studio_token",
            provider_kind: "label_studio",
            effective_credential_id: "labelling",
            effective_credential_label: "Labelling service",
            shared_credential_id: "labelling",
            shared_credential_label: "Labelling service",
          },
          {
            credentials: [
              {
                ...openRouterKey,
                id: "labelling",
                provider_kind: "label_studio",
                label: "Labelling service",
                base_url: null,
              },
            ],
            provider: {
              kind: "label_studio",
              fields: ["label_studio_url"],
              defaults: { label_studio_url: "https://label.example.internal" },
            },
          },
        ),
      },
      {
        ...credentialSlot("configured"),
        name: "s3_secret_key",
        title: "MinIO / S3 secret access key",
        vault: vault(
          {
            name: "s3_secret_key",
            provider_kind: "s3",
            supports_verification: false,
            effective_verification_status: null,
            effective_credential_id: "bucket",
            effective_credential_label: "Bucket writer",
            shared_credential_id: "bucket",
            shared_credential_label: "Bucket writer",
          },
          {
            credentials: [
              {
                ...openRouterKey,
                id: "bucket",
                provider_kind: "s3",
                label: "Bucket writer",
                key_hint: "••••b0b0",
                base_url: null,
                supports_verification: false,
                verification_status: "unsupported",
              },
            ],
            provider: { kind: "s3", fields: [] },
          },
        ),
      },
    ],
  },
];

/** A 422 the way the API says a key was refused or its provider unreachable. */
function refused(message: string, canSave: boolean) {
  return new ApiError(
    422,
    JSON.stringify({
      detail: {
        can_save_unverified: canSave,
        verification: {
          status: canSave ? "unreachable" : "invalid",
          message,
          account_hint: null,
        },
      },
    }),
  );
}

/**
 * The fixture's "Verify & save": a key with `offline` in it cannot be checked
 * (so "Save anyway" shows), one with `bad` in it is refused, any other saves.
 */
async function createFixtureKey(body: CreateCredential): Promise<Credential> {
  await settle();
  if (body.value.includes("bad")) {
    throw refused("The provider rejected this key.", false);
  }
  if (body.value.includes("offline") && !body.save_if_unverified) {
    throw refused("The provider could not be reached.", true);
  }
  const now = new Date().toISOString();
  const unchecked = body.save_if_unverified === true;
  return {
    ...openRouterKey,
    id: `vault-new-${Date.now()}`,
    provider_kind: body.provider_kind,
    label: body.label,
    key_hint: `••••${body.value.slice(-4)}`,
    base_url:
      typeof body.verify_config?.base_url === "string"
        ? body.verify_config.base_url
        : null,
    verification_status: unchecked ? "unreachable" : "valid",
    verification_message: unchecked
      ? "Saved without verification."
      : "Verified OpenAI-compatible key.",
    verified_at: unchecked ? null : now,
    created_at: now,
    updated_at: now,
  };
}

/**
 * A fixture vault whose `select` really moves the node's binding and whose
 * "New key" really adds a row.
 */
function pickable(
  input: CellSecretInputSpec,
  picked: Readonly<Record<string, NodeCredentialSelection>>,
  setPicked: React.Dispatch<
    React.SetStateAction<Readonly<Record<string, NodeCredentialSelection>>>
  >,
  added: readonly Credential[],
  setAdded: React.Dispatch<React.SetStateAction<readonly Credential[]>>,
): NonNullable<CellSecretInputSpec["vault"]> {
  const base = input.vault!;
  const vault = {
    ...base,
    credentials: [
      ...base.credentials,
      ...added.filter((key) => key.provider_kind === base.provider.kind),
    ],
  };
  const selection = picked[input.name];
  const bound =
    selection?.mode === "credential"
      ? vault.credentials.find((key) => key.id === selection.credential_id)
      : undefined;
  return {
    ...vault,
    create: async (body) => {
      const saved = await createFixtureKey(body);
      setAdded((current) => [...current, saved]);
      return saved;
    },
    select: async (next) => {
      await settle();
      setPicked((current) => ({ ...current, [input.name]: next }));
    },
    status: !selection
      ? vault.status
      : {
          ...vault.status,
          configured: selection.mode !== "none",
          shared_credential_missing: false,
          shared_binding_mode: selection.mode,
          shared_credential_id: bound?.id ?? null,
          shared_credential_label: bound?.label ?? null,
          effective_source:
            selection.mode === "credential"
              ? "shared_credential"
              : selection.mode === "deployment_default"
                ? "deployment_default"
                : "none",
          effective_credential_id: bound?.id ?? null,
          effective_credential_label: bound?.label ?? null,
          effective_verification_status: bound?.verification_status ?? null,
        },
  };
}

export function CredentialsSpike() {
  const [variant, setVariant] = React.useState<string>(VARIANTS[0]!.id);
  const current = VARIANTS.find((item) => item.id === variant) ?? VARIANTS[0]!;
  const pick = (id: string) => {
    setVariant(id);
    setPicked({});
    setAdded([]);
  };

  // A pick is kept for the variant, so the chosen row's spinner settles into
  // its check the way it does over a real binding.
  const [picked, setPicked] = React.useState<
    Readonly<Record<string, NodeCredentialSelection>>
  >({});
  const [added, setAdded] = React.useState<readonly Credential[]>([]);
  const inputs = current.inputs().map((input) =>
    input.vault
      ? {
          ...input,
          vault: pickable(input, picked, setPicked, added, setAdded),
        }
      : input,
  );
  return (
    <SandboxShell
      title="Node credentials dialog"
      note={current.caption}
      variants={VARIANTS.map(({ id, label }) => ({ id, label }))}
      activeVariant={current.id}
      onVariant={pick}
    >
      <div {...stylex.props(s.stage)}>
        <div {...stylex.props(s.plate)}>
          <div {...stylex.props(s.header)}>
            <span {...stylex.props(s.title)}>{NODE_TITLE}</span>
            <CellCredentialsDialog
              key={current.id}
              cardId="ask-model"
              cardTitle={NODE_TITLE}
              inputs={inputs}
            />
          </div>
        </div>
        <div {...stylex.props(s.frame)}>
          <div {...stylex.props(s.frameHeader)}>
            <h2 {...stylex.props(s.frameTitle)}>{credentialsTitle(inputs)}</h2>
            <p {...stylex.props(s.frameNote)}>{NODE_TITLE}</p>
          </div>
          <div {...stylex.props(s.frameBody)}>
            <CellCredentialsBody key={current.id} inputs={inputs} />
          </div>
        </div>
      </div>
    </SandboxShell>
  );
}
