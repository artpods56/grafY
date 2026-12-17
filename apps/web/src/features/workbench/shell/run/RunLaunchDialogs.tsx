"use client";

import type { Credential } from "@/lib/api";

import { AddKeyDialog } from "../dialogs/AddKeyDialog";
import { DialogBoundary } from "../dialogs/DialogBoundary";
import { BeforeYouRun } from "./BeforeYouRun";
import { LargeRunDialog } from "./LargeRunDialog";
import type { RunLaunchState } from "./run-launch-reducer";
import type { AddKeyTarget } from "./run-launch-types";
import type {
  PreflightBlock,
  PreflightFix,
  RunPreflight,
} from "./run-preflight";

export interface RunLaunchDialogsProps {
  readonly state: RunLaunchState;
  readonly preflight: RunPreflight;
  readonly compact: boolean;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly credentials: readonly Credential[];
  readonly canManageSecrets: boolean;
  readonly onDismiss: () => void;
  readonly onFixBlocker: (block: PreflightBlock, fix: PreflightFix) => void;
  readonly onRunReady: () => void;
  readonly onConfirmLargeRun: () => void;
  readonly onKeySaved: (
    target: AddKeyTarget,
    saved: Credential,
  ) => Promise<void> | void;
}

/**
 * The three Run dialogs (§7.1–7.4): Before you run, the large-run confirm,
 * and Add key. Which one is open comes from the launch state.
 */
export function RunLaunchDialogs({
  state,
  preflight,
  compact,
  workspaceId,
  workspaceName,
  credentials,
  canManageSecrets,
  onDismiss,
  onFixBlocker,
  onRunReady,
  onConfirmLargeRun,
  onKeySaved,
}: RunLaunchDialogsProps) {
  const preflightOpen = state.kind === "preflight";
  const largeRun = state.kind === "confirmLargeRun" ? state.run : null;
  const addKeyTarget = state.kind === "addKey" ? state.target : null;

  return (
    <>
      <DialogBoundary
        name="before you run dialog"
        open={preflightOpen}
        onClose={onDismiss}
      >
        <BeforeYouRun
          open={preflightOpen}
          onOpenChange={(open) => {
            if (!open) onDismiss();
          }}
          preflight={preflight}
          compact={compact}
          onFix={onFixBlocker}
          onRunReady={onRunReady}
        />
      </DialogBoundary>
      <DialogBoundary
        name="large run dialog"
        open={largeRun !== null}
        onClose={onDismiss}
      >
        <LargeRunDialog
          run={largeRun}
          onConfirm={onConfirmLargeRun}
          onOpenChange={(open) => {
            if (!open) onDismiss();
          }}
        />
      </DialogBoundary>
      <DialogBoundary
        name="add key dialog"
        open={addKeyTarget !== null}
        onClose={onDismiss}
      >
        <AddKeyDialog
          target={addKeyTarget}
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          credentials={credentials}
          canManage={canManageSecrets}
          onSaved={async (target, saved) => {
            await onKeySaved(target, saved);
          }}
          onOpenChange={(open) => {
            if (!open) onDismiss();
          }}
        />
      </DialogBoundary>
    </>
  );
}
