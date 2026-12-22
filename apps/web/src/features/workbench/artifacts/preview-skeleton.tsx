import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import type { ArtifactPreviewKind } from "@/lib/api/contract";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { PlateShine } from "./plate-shine";

export type PreviewSkeletonKind =
  "text" | "table" | "image" | "map" | "document";

export function previewSkeletonKind(
  kind: ArtifactPreviewKind,
): PreviewSkeletonKind {
  switch (kind) {
    case "text":
    case "markdown":
      return "text";
    case "table":
    case "map":
      return kind;
    case "image":
    case "tiff":
    case "tiff-text":
      return "image";
    case "pdf":
    case "html-page":
    case "eval-result":
    case "eval-summary":
    case "eval-comparison":
    case "file":
      return "document";
  }
}

const BAR = `light-dark(color-mix(in srgb, ${tokens.colorText} 7.5%, transparent), color-mix(in srgb, ${tokens.colorText} 11%, transparent))`;
const HEADER_BAR = `light-dark(color-mix(in srgb, ${tokens.colorText} 12%, transparent), color-mix(in srgb, ${tokens.colorText} 16%, transparent))`;
const SOFT = `light-dark(color-mix(in srgb, ${tokens.colorText} 4%, transparent), color-mix(in srgb, ${tokens.colorText} 6%, transparent))`;
const TILE = `color-mix(in srgb, ${tokens.colorText} 4.5%, transparent)`;
const GROUND = `light-dark(color-mix(in srgb, ${tokens.colorText} 3.5%, ${tokens.colorSurface}), color-mix(in srgb, ${tokens.colorText} 5%, ${tokens.colorSurface}))`;

const s = stylex.create({
  plate: {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
    backgroundColor: GROUND,
    pointerEvents: "none",
  },
  marks: { position: "absolute", inset: 0 },
  waiting: { opacity: 0.72 },
  text: {
    display: "grid",
    gridAutoRows: "minmax(16px, 1fr)",
    padding: "12px 14px",
  },
  bar: {
    display: "block",
    height: "7px",
    borderRadius: "999px",
    backgroundColor: BAR,
  },
  headerBar: {
    height: "6px",
    backgroundColor: HEADER_BAR,
  },
  title: { width: "46%", height: "9px" },
  block: {
    height: "44px",
    marginBlock: "14px",
    borderRadius: "6px",
    backgroundColor: SOFT,
  },
  document: { padding: "12px 14px" },
  line: { marginBottom: "9px" },
  table: {
    display: "grid",
    gridTemplateRows: "24px",
    gridAutoRows: "minmax(24px, 1fr)",
  },
  row: {
    display: "grid",
    gridTemplateColumns: "repeat(4, 1fr)",
    alignItems: "center",
    paddingInline: "12px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: `color-mix(in srgb, ${tokens.colorDivider} 65%, transparent)`,
  },
  header: { backgroundColor: SOFT, borderBottomColor: tokens.colorDivider },
  image: {
    inset: "8px",
    borderRadius: "6px",
    backgroundColor: SOFT,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: `color-mix(in srgb, ${tokens.colorBorder} 50%, transparent)`,
  },
  map: {
    backgroundColor: `light-dark(color-mix(in srgb, ${tokens.colorInfo} 4.5%, ${tokens.colorSurface}), color-mix(in srgb, ${tokens.colorInfo} 6%, ${tokens.colorSurface}))`,
    backgroundImage: `linear-gradient(90deg, ${TILE} 1px, transparent 1px), linear-gradient(${TILE} 1px, transparent 1px)`,
    backgroundPosition: "center",
    backgroundSize: "48px 48px",
  },
  status: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  failure: {
    backgroundColor: GROUND,
    boxSizing: "border-box",
    position: "absolute",
    inset: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "4px",
    paddingInline: "12px",
    textAlign: "center",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
  },
  // Over a picture that stays: a strip along its foot.
  failureOver: {
    inset: "auto 0 0 0",
    flexDirection: "row",
    paddingBlock: "3px",
    backgroundColor: tokens.colorSurface,
  },
});

// Reuse the same marks across the queue. Rows clip at the bottom of short plates.
const widths = [72, 92, 84, 60, 88, 76, 52, 86, 68, 42, 84, 64, 92, 78, 56, 70];
const marks = {
  text: widths.map((width, index) => (
    <span key={index} {...stylex.props(s.bar)} style={{ width: `${width}%` }} />
  )),
  table: Array.from({ length: 13 }, (_, row) => (
    <div key={row} {...stylex.props(s.row, row === 0 && s.header)}>
      {[0, 1, 2, 3].map((column) => (
        <span
          key={column}
          {...stylex.props(s.bar, row === 0 && s.headerBar)}
          style={{
            width: `${widths[(row + column * 3) % widths.length]! * 0.75}%`,
          }}
        />
      ))}
    </div>
  )),
  document: (
    <>
      <span {...stylex.props(s.bar, s.title)} />
      <div {...stylex.props(s.block)} />
      {[88, 74, 82, 58, 70].map((width) => (
        <span
          key={width}
          {...stylex.props(s.bar, s.line)}
          style={{ width: `${width}%` }}
        />
      ))}
    </>
  ),
  image: null,
  map: null,
};

/** The ground covers the whole plate immediately. Only active loads shine. */
export function PreviewSkeleton({
  kind,
  loading,
  status,
}: {
  kind: PreviewSkeletonKind;
  loading: boolean;
  status?: string;
}) {
  return (
    <>
      <div
        aria-hidden="true"
        data-preview-skeleton={loading ? "loading" : "waiting"}
        data-preview-skeleton-kind={kind}
        {...stylex.props(s.plate)}
      >
        <div {...stylex.props(s.marks, s[kind], !loading && s.waiting)}>
          {marks[kind]}
        </div>
        {loading ? <PlateShine tone="surface" /> : null}
      </div>
      {status ? (
        <span role="status" {...stylex.props(s.status)}>
          {status}
        </span>
      ) : null}
    </>
  );
}

/** A preview that did not load, on an empty plate or over the one it replaces. */
export function PreviewFailure({
  over = false,
  onRetry,
}: {
  over?: boolean;
  /** Absent on a face that takes no presses. */
  onRetry?: () => void;
}) {
  return (
    <div
      data-preview-failure="true"
      {...stylex.props(s.failure, over && s.failureOver)}
    >
      <span>{t("canvas.preview.failed")}</span>
      {onRetry ? (
        <Button
          size="text"
          variant="plain"
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onRetry();
          }}
        >
          {t("canvas.preview.retry")}
        </Button>
      ) : null}
    </div>
  );
}
