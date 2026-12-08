"use client";

import * as stylex from "@stylexjs/stylex";
import {
  FileText,
  Image as ImageIcon,
  Layers,
  Map as MapIcon,
  MoreHorizontal,
  Table2,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import {
  artifactDownloadUrl,
  artifactInlineContentUrl,
  type NodeRegistry,
} from "@/lib/api";
import { formatCompactAge, t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { triggerArtifactDownload } from "../../../artifacts/artifact-download";
import { writeArtifactDrop } from "../../../artifacts/artifact-drop";
import { formatArtifactTypeLabel } from "../../../artifacts/artifact-type-label";
import type { StoredOutput } from "../../../artifacts/use-graph-outputs";
import { ChildRailGutter } from "../flow/RailGutter";

const s = stylex.create({
  row: {
    display: "grid",
    gridTemplateColumns: "20px minmax(0, 1fr) auto auto",
    alignItems: "center",
    columnGap: "6px",
    minHeight: "28px",
    paddingInlineEnd: "6px",
    cursor: "grab",
    ":hover": { backgroundColor: tokens.colorHover },
  },
  earlier: { opacity: 0.62 },
  main: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: "6px",
    paddingBlock: "4px",
  },
  icon: {
    flexShrink: 0,
    color: tokens.colorMuted,
    display: "inline-flex",
  },
  title: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    color: tokens.colorText,
  },
  meta: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  age: {
    color: tokens.colorSubtle,
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
  },
  srOnly: {
    position: "absolute",
    width: "1px",
    height: "1px",
    padding: 0,
    margin: "-1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
    borderWidth: 0,
  },
});

/** Unframed icon matched to the output's artifact type family. */
function OutputIcon({
  artifactType,
  isList,
}: {
  readonly artifactType: string;
  readonly isList: boolean;
}) {
  const lowered = artifactType.toLowerCase();
  if (
    lowered.includes("image") ||
    lowered.includes("jpeg") ||
    lowered.includes("png") ||
    lowered.includes("webp")
  ) {
    return <ImageIcon size={13} />;
  }
  if (
    lowered.includes("table") ||
    lowered.includes("csv") ||
    lowered.includes("sheet")
  ) {
    return <Table2 size={13} />;
  }
  if (
    lowered.includes("geo") ||
    lowered.includes("map") ||
    lowered.includes("feature")
  ) {
    return <MapIcon size={13} />;
  }
  if (isList) return <Layers size={13} />;
  return <FileText size={13} />;
}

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
 * One stored output of a step, attached directly to the step's spine rail:
 * unframed type icon, title, right-aligned tabular count & short age, and a
 * quiet Review / Place action. Drags onto the canvas with the Library payload.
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
  last = true,
  spineThrough = false,
  busThrough = false,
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
  readonly last?: boolean;
  readonly spineThrough?: boolean;
  readonly busThrough?: boolean;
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
  const age = createdAt ? formatCompactAge(createdAt) : null;
  const tooltipParts = [
    `${title} (${typeLabel})`,
    earlier ? t("steps.output.earlier") : null,
  ].filter((part): part is string => part !== null);

  return (
    <div
      draggable
      data-step-output={output.port}
      title={tooltipParts.join(" — ")}
      onDragStart={(event) =>
        writeArtifactDrop(event.dataTransfer, output.value)
      }
      {...stylex.props(s.row, earlier ? s.earlier : null)}
    >
      <ChildRailGutter
        last={last}
        spineThrough={spineThrough}
        busThrough={busThrough}
      />
      <span {...stylex.props(s.main)}>
        <span aria-hidden="true" {...stylex.props(s.icon)}>
          <OutputIcon
            artifactType={output.artifactType}
            isList={output.isList}
          />
        </span>
        <span {...stylex.props(s.title)}>{title}</span>
        <span {...stylex.props(s.srOnly)}>
          {typeLabel}
          {earlier ? ` ${t("steps.output.earlier")}` : ""}
        </span>
      </span>
      <span {...stylex.props(s.meta)}>
        {output.isList ? (
          <span>{t("steps.output.size", { count: output.count })}</span>
        ) : null}
        {age ? <span {...stylex.props(s.age)}>{age}</span> : null}
      </span>
      <span {...stylex.props(s.actions)}>
        {onReview ? (
          <Button
            variant="ghost"
            size="xs"
            xstyle={phoneTouch.on}
            onClick={onReview}
          >
            {t("selection.review")}
          </Button>
        ) : canEdit ? (
          <Button
            variant="ghost"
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
            <MoreHorizontal size={13} />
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
    </div>
  );
}
