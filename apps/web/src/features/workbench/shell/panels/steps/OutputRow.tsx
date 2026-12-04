"use client";

import * as stylex from "@stylexjs/stylex";
import { FileText, MoreHorizontal } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import {
  artifactDownloadUrl,
  artifactInlineContentUrl,
  type NodeRegistry,
} from "@/lib/api";
import { formatRelative, t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { triggerArtifactDownload } from "../../../artifacts/artifact-download";
import { writeArtifactDrop } from "../../../artifacts/artifact-drop";
import { formatArtifactTypeLabel } from "../../../artifacts/artifact-type-label";
import type { StoredOutput } from "../../../artifacts/use-graph-outputs";

const s = stylex.create({
  row: {
    display: "grid",
    gridTemplateColumns: "auto 1fr auto",
    alignItems: "center",
    columnGap: tokens.space2,
    rowGap: "2px",
    marginInlineStart: "14px",
    paddingBlock: "6px",
    paddingInline: "10px 6px",
    borderRadius: tokens.radiusSm,
    cursor: "grab",
    ":hover": { backgroundColor: tokens.colorHover },
  },
  earlier: { opacity: 0.62 },
  icon: { color: tokens.colorSubtle, display: "inline-flex" },
  title: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    color: tokens.colorText,
  },
  meta: { fontWeight: 400, color: tokens.colorSubtle },
  actions: { display: "flex", alignItems: "center", gap: "2px" },
  sub: {
    gridColumn: "2 / span 2",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
  },
});

/** The first format the type downloads as, if it names any. */
function downloadFormat(
  output: StoredOutput,
  registry: NodeRegistry | null,
): string | null {
  const spec = registry?.artifact_types.find(
    (candidate) =>
      candidate.key.id === output.artifactType &&
      candidate.key.schema_version === output.schemaVersion,
  );
  return spec?.export_formats?.[0]?.format ?? null;
}

/**
 * One stored output of a step (§7.5): "Transcription · Text · 3 h ago", its
 * size, dimmed with "From an earlier version of this step" when the step has
 * changed since. **Review** is the primary action for an output Review reads
 * (§7.5); others keep **Place on canvas**. The row drags onto the canvas with
 * the Library's payload (S8).
 */
export function OutputRow({
  workspaceId,
  output,
  title,
  createdAt,
  earlier,
  registry,
  canEdit,
  canSave,
  onShow,
  onPlace,
  onReview,
  onSave,
}: {
  readonly workspaceId: string;
  readonly output: StoredOutput;
  readonly title: string;
  readonly createdAt: string | null;
  readonly earlier: boolean;
  readonly registry: NodeRegistry | null;
  readonly canEdit: boolean;
  readonly canSave: boolean;
  readonly onShow: () => void;
  readonly onPlace: () => void;
  /** Opens Review of this output; absent when Review does not read it. */
  readonly onReview?: () => void;
  readonly onSave: () => void;
}) {
  const typeLabel = formatArtifactTypeLabel(
    { id: output.artifactType, schema_version: output.schemaVersion },
    registry?.artifact_types ?? null,
  );
  const format = output.single ? downloadFormat(output, registry) : null;
  const single = output.single;
  const download = single
    ? () =>
        triggerArtifactDownload(
          format
            ? artifactDownloadUrl(workspaceId, single.artifact_id, format)
            : artifactInlineContentUrl(workspaceId, single.artifact_id),
        )
    : null;
  const sub = [
    output.isList ? t("steps.output.size", { count: output.count }) : null,
    earlier ? t("steps.output.earlier") : null,
  ].filter((part): part is string => part !== null);
  const meta = [typeLabel, createdAt ? formatRelative(createdAt) : null]
    .filter((part): part is string => part !== null)
    .join(" · ");

  return (
    <div
      draggable
      data-step-output={output.port}
      onDragStart={(event) =>
        writeArtifactDrop(event.dataTransfer, output.value)
      }
      {...stylex.props(s.row, earlier ? s.earlier : null)}
    >
      <span aria-hidden="true" {...stylex.props(s.icon)}>
        <FileText size={14} />
      </span>
      <span {...stylex.props(s.title)}>
        {title}
        <span {...stylex.props(s.meta)}>
          {" · "}
          {meta}
        </span>
      </span>
      <span {...stylex.props(s.actions)}>
        {onReview ? (
          <Button
            variant="secondary"
            size="xs"
            xstyle={phoneTouch.on}
            onClick={onReview}
          >
            {t("selection.review")}
          </Button>
        ) : canEdit ? (
          <Button
            variant="secondary"
            size="xs"
            xstyle={phoneTouch.on}
            onClick={onPlace}
          >
            {t("steps.action.place")}
          </Button>
        ) : null}
        <Menu>
          <MenuTrigger
            render={
              <IconButton
                label={t("steps.output.menu", { output: title })}
                size="xs"
                xstyle={phoneTouch.square}
              />
            }
          >
            <MoreHorizontal size={14} />
          </MenuTrigger>
          <MenuContent align="end">
            <MenuItem onClick={onShow}>{t("canvas.showOnCanvas")}</MenuItem>
            {canEdit ? (
              <MenuItem onClick={onPlace}>{t("steps.action.place")}</MenuItem>
            ) : null}
            {download ? (
              <MenuItem onClick={download}>
                {format
                  ? t("steps.output.downloadFormat", {
                      format: format.toUpperCase(),
                    })
                  : t("selection.download")}
              </MenuItem>
            ) : null}
            {single && canSave ? (
              <MenuItem onClick={onSave}>
                {t("selection.saveToLibrary")}
              </MenuItem>
            ) : null}
          </MenuContent>
        </Menu>
      </span>
      {sub.length > 0 ? (
        <span {...stylex.props(s.sub)}>{sub.join(" · ")}</span>
      ) : null}
    </div>
  );
}
