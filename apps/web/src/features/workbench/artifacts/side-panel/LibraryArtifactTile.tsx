"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Boxes,
  Crosshair,
  Download,
  File as FileIcon,
  FileCode,
  FileText,
  Image as ImageIcon,
  LoaderCircle,
  Map as MapIcon,
  Table2,
  X,
  type LucideIcon,
} from "lucide-react";

import { Button, ButtonLink, IconButton } from "@/components/ui/button";
import { type LibraryFolder, type PlacedLibraryItem } from "@/lib/api";
import { artifactContentUrl, artifactThumbnailUrl } from "@/lib/api/artifacts";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";
import {
  formatArtifactTypeLabel,
  formatArtifactTypeTooltip,
} from "../artifact-type-label";
import { useArtifactTypeCatalog } from "../use-artifact-type-catalog";
import {
  formatLibraryByteSize,
  isBrowserRenderableImage,
  isThumbnailableImage,
  isItemText,
  libraryFileBadge,
  libraryFolderPath,
  libraryProvenanceLine,
  type LibraryFileBadgeKind,
} from "./library-tree";
import { panelStyles } from "./panel-styles";

const BADGE_ICONS: Record<LibraryFileBadgeKind, LucideIcon> = {
  image: ImageIcon,
  map: MapIcon,
  table: Table2,
  code: FileCode,
  text: FileText,
  model: Boxes,
  other: FileIcon,
};

/** How much of a text artifact the preview reads before it stops. */
const PREVIEW_TEXT_LIMIT = 20_000;

/**
 * The tile under the browser. It shows the selected artifact itself — an image
 * or the head of a text file — plus where it is filed and where it came from.
 *
 * Mount it with `key={artifactId}`: its preview state belongs to one artifact.
 */
export function LibraryArtifactTile({
  workspaceId,
  item,
  folders,
  name,
  onShowUses,
  onClose,
}: {
  workspaceId: string;
  item: PlacedLibraryItem;
  folders: readonly LibraryFolder[];
  /** The name the rows show for it. */
  name: string;
  /** Show where it's used: select the card that uses it (§9.1). */
  onShowUses?: (artifactId: string) => void;
  onClose: () => void;
}) {
  const contentUrl = artifactContentUrl(workspaceId, item.artifact.content_url);
  const previewUrl = isThumbnailableImage(item)
    ? artifactThumbnailUrl(workspaceId, item.artifact.artifact_id, 512)
    : contentUrl;
  // An item remembers the node instance it was saved from, not the Run that
  // happened to make that result fresh: the Run is gone, the instance is not.
  const { provenance } = item;
  const location = ["Library", ...libraryFolderPath(folders, item.folder_id)];
  const size = formatLibraryByteSize(item.artifact.byte_size);
  const [imageFailed, setImageFailed] = React.useState(false);
  const artifactTypes = useArtifactTypeCatalog();
  const artifactType = {
    id: item.artifact.artifact_type,
    schema_version: item.artifact.schema_version,
  };
  const badge = libraryFileBadge(item);
  const TypeIcon = BADGE_ICONS[badge.kind];
  const preview = useTextHead(isItemText(item) ? contentUrl : null);

  return (
    <aside aria-label="Selected artifact" {...stylex.props(s.dock)}>
      <div {...stylex.props(s.header)}>
        <TypeIcon
          size={15}
          strokeWidth={1.75}
          aria-hidden="true"
          {...stylex.props(s.typeIcon)}
        />
        <span {...stylex.props(s.title)} title={name}>
          {name}
        </span>
        <IconButton
          label="Close preview"
          size="sm"
          xstyle={panelStyles.iconButton}
          onClick={onClose}
        >
          <X size={14} />
        </IconButton>
      </div>

      <div {...stylex.props(s.scroll)}>
        {isBrowserRenderableImage(item) &&
        previewUrl !== null &&
        !imageFailed ? (
          <span {...stylex.props(s.imageFrame)}>
            {/* eslint-disable-next-line @next/next/no-img-element -- artifact bytes have no predictable size for the image optimizer */}
            <img
              src={previewUrl}
              alt={`Preview of ${name}`}
              decoding="async"
              onError={() => setImageFailed(true)}
              {...stylex.props(s.image)}
            />
          </span>
        ) : null}
        {preview.loading ? (
          <span role="status" {...stylex.props(s.reading)}>
            <LoaderCircle
              size={11}
              aria-hidden="true"
              {...stylex.props(panelStyles.spinner)}
            />
            Reading preview…
          </span>
        ) : null}
        {preview.text ? (
          <pre {...stylex.props(s.textPreview)}>{preview.text}</pre>
        ) : null}

        <dl {...stylex.props(s.facts)}>
          <dt {...stylex.props(s.factLabel)}>Folder</dt>
          <dd {...stylex.props(s.factValue)}>{location.join(" / ")}</dd>
          <dt {...stylex.props(s.factLabel)}>Type</dt>
          <dd {...stylex.props(s.factValue)}>
            <span title={formatArtifactTypeTooltip(artifactType)}>
              {formatArtifactTypeLabel(artifactType, artifactTypes)}
            </span>
            {size ? `, ${size}` : null}
          </dd>
          <dt {...stylex.props(s.factLabel)}>From</dt>
          <dd {...stylex.props(s.factValue)}>{libraryProvenanceLine(item)}</dd>
          <dt {...stylex.props(s.factLabel)}>Saved</dt>
          <dd {...stylex.props(s.factValue)}>
            {formatDateTime(provenance.saved_at)}
          </dd>
        </dl>
      </div>

      {contentUrl || onShowUses ? (
        <span {...stylex.props(s.actions)}>
          {onShowUses ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              xstyle={s.action}
              onClick={() => onShowUses(item.artifact.artifact_id)}
            >
              <Crosshair size={13} aria-hidden="true" />
              {t("files.action.showUses")}
            </Button>
          ) : null}
          {contentUrl ? (
            <ButtonLink
              href={contentUrl}
              target="_blank"
              rel="noreferrer"
              variant="secondary"
              size="sm"
              xstyle={s.action}
            >
              <Download size={13} aria-hidden="true" />
              {t("files.action.openOriginal")}
            </ButtonLink>
          ) : null}
        </span>
      ) : null}
    </aside>
  );
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/**
 * The head of a text artifact, or null when there is none to show. A preview
 * that will not load leaves the tile to the artifact's facts.
 */
function useTextHead(url: string | null): {
  text: string | null;
  loading: boolean;
} {
  const [read, setRead] = React.useState<{ text: string | null } | null>(null);

  React.useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    readTextHead(url, controller.signal).then(
      (text) => setRead({ text }),
      () => {
        if (!controller.signal.aborted) setRead({ text: null });
      },
    );
    return () => controller.abort();
  }, [url]);

  return {
    text: read?.text || null,
    loading: url !== null && read === null,
  };
}

/** Reads no more of the body than the preview shows. */
async function readTextHead(
  url: string,
  signal: AbortSignal,
): Promise<string | null> {
  const response = await fetch(url, { signal });
  if (!response.ok) return null;
  if (!response.body) return clip(await response.text());

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return clip(text + decoder.decode());
    text += decoder.decode(value, { stream: true });
    if (text.length > PREVIEW_TEXT_LIMIT) {
      void reader.cancel();
      return clip(text);
    }
  }
}

function clip(text: string): string {
  return text.length > PREVIEW_TEXT_LIMIT
    ? `${text.slice(0, PREVIEW_TEXT_LIMIT)}\n…`
    : text;
}

const s = stylex.create({
  /* A full-width dock under the list, the panel's own surface: no card in a
   * card. It takes at most a little over half the panel, and only its middle
   * scrolls, so the name and the actions stay put. */
  dock: {
    flexShrink: 0,
    maxHeight: "56%",
    display: "flex",
    flexDirection: "column",
    gap: tokens.space2,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
  },
  header: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
  },
  typeIcon: { flexShrink: 0, color: tokens.colorMuted },
  title: {
    minWidth: 0,
    flex: 1,
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  scroll: {
    minHeight: 0,
    overflowY: "auto",
    display: "grid",
    gap: tokens.space3,
  },
  imageFrame: {
    display: "grid",
    placeItems: "center",
    minHeight: "120px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
  },
  image: {
    display: "block",
    maxWidth: "100%",
    maxHeight: "220px",
    objectFit: "contain",
  },
  textPreview: {
    maxHeight: "160px",
    overflowY: "auto",
    margin: 0,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorText,
    fontFamily: "var(--font-mono, ui-monospace, monospace)",
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.5,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  reading: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
  },
  facts: {
    display: "grid",
    gridTemplateColumns: "56px minmax(0, 1fr)",
    columnGap: tokens.space2,
    rowGap: "4px",
    margin: 0,
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.4,
  },
  factLabel: { color: tokens.colorMuted },
  factValue: {
    margin: 0,
    color: tokens.colorText,
    overflowWrap: "anywhere",
  },
  actions: { display: "flex", gap: tokens.space2 },
  action: { flex: 1, minWidth: 0 },
});
