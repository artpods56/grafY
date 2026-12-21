"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR from "swr";
import { Download, History, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Notice } from "@/components/ui/notice";
import { phoneTouch } from "@/components/ui/touch-target";
import { downloadProjectFile } from "@/features/workspaces/project-actions";
import { ApiError } from "@/lib/api/client";
import { type CollaborativeHead } from "@/lib/api";
import {
  getProjectCheckpoint,
  listProjectCheckpoints,
} from "@/lib/api/projects";
import { formatDate, formatList, formatRelative, t } from "@/lib/i18n";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { ConfirmDialog } from "../dialogs/ConfirmDialog";

import {
  dayRelation,
  diffIsEmpty,
  diffVersion,
  groupVersions,
  restoreVersion,
  summarizeDocument,
  type VersionDiff,
} from "./version-history";

export interface VersionHistoryDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly projectName: string;
  /** The room's head: "Current" and the diff are measured against it. */
  readonly head: CollaborativeHead | null;
  /** `edit_project` + `checkpoint_project`; a viewer sees the list and summary only. */
  readonly canRestore: boolean;
  /** Restore is disabled while any Run is active. */
  readonly runActive: boolean;
  readonly onRestored: (message: string) => void;
}

const s = stylex.create({
  layout: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 260px) minmax(0, 1fr)",
      [breakpoints.compact]: "minmax(0, 1fr)",
    },
    gap: tokens.space4,
    minHeight: { default: "320px", [breakpoints.compact]: 0 },
  },
  list: {
    display: "grid",
    alignContent: "start",
    gap: "2px",
    maxHeight: { default: "60vh", [breakpoints.compact]: "40vh" },
    overflowY: "auto",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  day: {
    marginBlock: `${tokens.space2} 2px`,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
  },
  entry: { justifyContent: "space-between", width: "100%" },
  current: {
    color: tokens.colorAccent,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
  },
  detail: {
    display: "grid",
    alignContent: "start",
    gap: tokens.space3,
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
  },
  text: { margin: 0, lineHeight: 1.5 },
  muted: { margin: 0, color: tokens.colorMuted },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.space2 },
});

function diffSentence(diff: VersionDiff): string {
  if (diffIsEmpty(diff)) return t("history.same");
  const parts = [
    diff.stepsAdded > 0
      ? t("history.change.stepsAdded", { count: diff.stepsAdded })
      : null,
    diff.stepsRemoved > 0
      ? t("history.change.stepsRemoved", { count: diff.stepsRemoved })
      : null,
    diff.graphsAdded > 0
      ? t("history.change.graphsAdded", { count: diff.graphsAdded })
      : null,
    diff.graphsRemoved > 0
      ? t("history.change.graphsRemoved", { count: diff.graphsRemoved })
      : null,
  ].filter((part): part is string => part !== null);
  return t("history.diff", { changes: formatList(parts) });
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function dayLabel(day: string, sample: string): string {
  const relation = dayRelation(day);
  if (relation === "today") return t("history.today");
  if (relation === "yesterday") return t("history.yesterday");
  return formatDate(sample);
}

/**
 * Version history (F17): versions newest first, grouped by day; picking one
 * shows what it holds and how it differs from now, with Restore this version
 * (checkpoint now, then restore) and Download this version.
 */
export function VersionHistoryDialog({
  open,
  onOpenChange,
  workspaceId,
  projectId,
  projectName,
  head,
  canRestore,
  runActive,
  onRestored,
}: VersionHistoryDialogProps) {
  const [selected, setSelected] = React.useState<number | null>(null);
  const [confirming, setConfirming] = React.useState(false);
  const [restoreStatus, setRestoreStatus] = React.useState<
    "pending" | "history.conflict" | "history.failed" | null
  >(null);
  const restoring = restoreStatus === "pending";
  const [download, setDownload] = React.useState<{
    revision: number;
    error?: string;
  } | null>(null);

  const list = useSWR(
    // The head's revision is in the key, so a restore or another tab's
    // checkpoint re-reads the list.
    open
      ? [
          "project-checkpoints",
          workspaceId,
          projectId,
          head?.checkpoint_revision ?? 0,
        ]
      : null,
    () => listProjectCheckpoints(workspaceId, projectId),
    // A restore moves the head's revision; keep showing the old list while
    // the new one loads rather than flashing back to "Loading…".
    { keepPreviousData: true },
  );
  const version = useSWR(
    open && selected !== null
      ? ["project-checkpoint", workspaceId, projectId, selected]
      : null,
    () => getProjectCheckpoint(workspaceId, projectId, selected ?? 0),
  );
  const days = groupVersions(list.data?.checkpoints ?? [], head);

  const changeOpen = (next: boolean) => {
    if (!next) {
      setSelected(null);
      setDownload(null);
      if (!restoring) setRestoreStatus(null);
    }
    onOpenChange(next);
  };

  const restore = async () => {
    if (selected === null) return;
    setRestoreStatus("pending");
    const when = version.data
      ? formatRelative(version.data.created_at)
      : String(selected);
    try {
      await restoreVersion(workspaceId, projectId, selected);
      // The list's key carries the head's revision, so the next open reads
      // the new list; waiting for it here would hold the dialog open.
      setRestoreStatus(null);
      changeOpen(false);
      onRestored(t("history.restored", { when }));
    } catch (caught: unknown) {
      setRestoreStatus(
        caught instanceof ApiError && caught.status === 409
          ? "history.conflict"
          : "history.failed",
      );
    }
  };

  const summary = version.data
    ? summarizeDocument(version.data.document)
    : null;
  const selectedEntry = days
    .flatMap((day) => day.entries)
    .find((entry) => entry.revision === selected);

  return (
    <>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent size="wide" closeLabel={t("app.dialog.close")}>
          <DialogHeader>
            <DialogTitle>{t("history.title")}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            {restoreStatus && !restoring ? (
              <Notice tone="danger" variant="inline">
                {t(restoreStatus)}
              </Notice>
            ) : null}
            {list.error && !list.data ? (
              <Notice
                tone="danger"
                variant="inline"
                action={
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => void list.mutate()}
                  >
                    {t("history.tryAgain")}
                  </Button>
                }
              >
                {t("history.loadFailed")}
              </Notice>
            ) : !list.data ? (
              <p role="status" {...stylex.props(s.muted)}>
                {t("history.loading")}
              </p>
            ) : days.length === 0 ? (
              <p {...stylex.props(s.muted)}>{t("history.empty")}</p>
            ) : (
              <div {...stylex.props(s.layout)}>
                <ul aria-label={t("history.list")} {...stylex.props(s.list)}>
                  {days.map((day) => (
                    <li key={day.day}>
                      <p {...stylex.props(s.day)}>
                        {dayLabel(day.day, day.entries[0]?.createdAt ?? "")}
                      </p>
                      {day.entries.map((entry) => (
                        <Button
                          key={entry.revision}
                          variant="ghost"
                          size="sm"
                          pressed={entry.revision === selected}
                          data-version={entry.revision}
                          xstyle={[s.entry, phoneTouch.on]}
                          onClick={() => {
                            if (entry.revision === selected) return;
                            setSelected(entry.revision);
                            setDownload(null);
                          }}
                        >
                          <span>
                            {t("history.entry", {
                              time: timeOf(entry.createdAt),
                              label: t("history.auto"),
                            })}
                          </span>
                          {entry.current ? (
                            <span {...stylex.props(s.current)}>
                              {t("history.current")}
                            </span>
                          ) : null}
                        </Button>
                      ))}
                    </li>
                  ))}
                </ul>
                <section
                  aria-live="polite"
                  aria-label={projectName}
                  {...stylex.props(s.detail)}
                >
                  {selected === null ? (
                    <p {...stylex.props(s.muted)}>{t("history.pick")}</p>
                  ) : version.error ? (
                    <Notice
                      tone="danger"
                      variant="inline"
                      action={
                        <Button
                          size="xs"
                          variant="secondary"
                          disabled={version.isValidating}
                          onClick={() => void version.mutate()}
                        >
                          {t("history.tryAgain")}
                        </Button>
                      }
                    >
                      {t("history.detailFailed")}
                    </Notice>
                  ) : !version.data ? (
                    <p role="status" {...stylex.props(s.muted)}>
                      {t("history.loading")}
                    </p>
                  ) : (
                    <>
                      <p {...stylex.props(s.text)}>
                        {summary
                          ? t("history.summary", {
                              graphs: t("projects.count.graphs", {
                                count: summary.graphs,
                              }),
                              steps: t("projects.count.steps", {
                                count: summary.steps,
                              }),
                            })
                          : null}
                      </p>
                      {head ? (
                        <p {...stylex.props(s.text)}>
                          {diffSentence(
                            diffVersion(version.data.document, head.document),
                          )}
                        </p>
                      ) : null}
                      {download?.revision === selected && download.error ? (
                        <Notice tone="danger" variant="inline">
                          {download.error}
                        </Notice>
                      ) : null}
                      {!canRestore ? (
                        <p {...stylex.props(s.muted)}>
                          {t("history.viewOnly")}
                        </p>
                      ) : runActive ? (
                        <p {...stylex.props(s.muted)}>
                          {t("history.blockedRun")}
                        </p>
                      ) : null}
                      <div {...stylex.props(s.actions)}>
                        {canRestore ? (
                          <Button
                            variant="primary"
                            xstyle={phoneTouch.on}
                            disabled={
                              runActive ||
                              restoring ||
                              selectedEntry?.current === true
                            }
                            onClick={() => setConfirming(true)}
                          >
                            <RotateCcw size={14} aria-hidden="true" />
                            {restoring
                              ? t("history.restoring")
                              : t("history.restore")}
                          </Button>
                        ) : null}
                        <Button
                          variant="secondary"
                          xstyle={phoneTouch.on}
                          onClick={() => {
                            const request = { revision: selected };
                            setDownload(request);
                            void downloadProjectFile(
                              workspaceId,
                              projectId,
                              projectName,
                              selected,
                            ).catch(() =>
                              setDownload((current) =>
                                current === request
                                  ? {
                                      ...request,
                                      error: t("history.downloadFailed"),
                                    }
                                  : current,
                              ),
                            );
                          }}
                        >
                          <Download size={14} aria-hidden="true" />
                          {t("history.download")}
                        </Button>
                      </div>
                    </>
                  )}
                </section>
              </div>
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirming}
        title={t("history.confirm.title")}
        message={t("history.restore.confirm")}
        confirmLabel={t("history.restore")}
        cancelLabel={t("history.confirm.cancel")}
        onConfirm={() => void restore()}
        onOpenChange={setConfirming}
      />
    </>
  );
}

/** The menu icon Version history uses, so the bar and the sheet agree. */
export const VersionHistoryIcon = History;
