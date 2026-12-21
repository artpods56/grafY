/**
 * The two things every pane needs to take part in a live tool call: the JSON a
 * finished call wrote, and the pair of chrome slots the call is drawn in.
 *
 * What a result *means* stays with the viewer — a TIFF text editor merges
 * regions, the decision queue drops pins, anything else opens the artifact — so
 * this module reads and publishes, and never interprets.
 */
"use client";

import * as React from "react";

import { fetchArtifactJsonPayload } from "@/lib/api/artifacts";

import { LiveToolResultBar, LiveToolRunnerMenu } from "./LiveToolRunnerMenu";
import type { PaneChromeSlots } from "./chrome-types";
import { usePaneChrome } from "./pane-chrome-context";
import type { LiveToolResult, PaneToolResultPreview } from "./selection-tools";
import type { UseLiveNodeToolResult } from "./useLiveNodeTool";

/** A call's stored output, read once, and the call it was read for. */
export interface LiveToolPayload {
  readonly fingerprint: string;
  /** Null when the artifact would not read back as JSON. */
  readonly payload: Record<string, unknown> | null;
}

/**
 * The JSON payload behind `result.primaryRef`, kept only while that result is
 * the current one.
 *
 * The read is aborted when the call is superseded, and an answer that arrived
 * for another fingerprint is never handed out, so a preview cannot be built
 * from the previous page's detection.
 */
export function useLiveToolPayload(
  workspaceId: string,
  result: LiveToolResult | null,
): LiveToolPayload | null {
  const artifactId = result?.primaryRef?.artifact_id ?? null;
  const fingerprint = result?.fingerprint ?? null;
  const [read, setRead] = React.useState<LiveToolPayload | null>(null);

  React.useEffect(() => {
    if (artifactId === null || fingerprint === null) return;
    const controller = new AbortController();
    let current = true;
    fetchArtifactJsonPayload(workspaceId, artifactId, controller.signal).then(
      (payload) => {
        if (current) setRead({ fingerprint, payload });
      },
      () => {
        if (current) setRead({ fingerprint, payload: null });
      },
    );
    return () => {
      current = false;
      controller.abort();
    };
  }, [artifactId, fingerprint, workspaceId]);

  // Anything this call did not ask for is not an answer to it, including a
  // payload still held from the call before.
  if (fingerprint === null || read?.fingerprint !== fingerprint) return null;
  return read;
}

export interface PaneLiveToolDockProps {
  readonly liveTool: UseLiveNodeToolResult;
  readonly canStartRun: boolean;
  /**
   * What the tools run on, e.g. `Selected area`: the menu's name when several
   * steps match, tooltip context when one does.
   */
  readonly hideMenu?: boolean;
  readonly label?: string;
  readonly preview: PaneToolResultPreview | null;
}

/**
 * Publishes a live call into the enclosing `PaneShell`: the runner menu in its
 * header, the result line under it. A slot nothing would draw is published as
 * absent, so a pane whose Graph has no matching step keeps the header it had.
 * Outside a pane — on a canvas card — nothing is published at all.
 */
export function PaneLiveToolDock({
  liveTool,
  canStartRun,
  label,
  hideMenu,
  preview,
}: PaneLiveToolDockProps) {
  const { tools, runningTool, error, run, cancel, retry, dismiss } = liveTool;
  const onRunTool = React.useCallback(
    (tool: Parameters<typeof run>[0]) => {
      if (!tool.disabledReason) void run(tool);
    },
    [run],
  );
  const slots = React.useMemo<PaneChromeSlots>(() => {
    const menu =
      hideMenu || (runningTool === null && tools.length === 0) ? null : (
        <LiveToolRunnerMenu
          tools={tools}
          canStartRun={canStartRun}
          runningTool={runningTool}
          label={label}
          onRunTool={onRunTool}
          onCancel={cancel}
        />
      );
    const bar =
      preview === null && error === null ? null : (
        <LiveToolResultBar
          preview={preview}
          error={error}
          onRetry={retry}
          onDismiss={dismiss}
        />
      );
    return {
      headerTools: menu ?? undefined,
      subHeader: bar ?? undefined,
    };
  }, [
    cancel,
    canStartRun,
    dismiss,
    error,
    label,
    hideMenu,
    onRunTool,
    preview,
    retry,
    runningTool,
    tools,
  ]);
  usePaneChrome(slots);
  return null;
}
