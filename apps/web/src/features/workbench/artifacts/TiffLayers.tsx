"use client";

import { areaLabel, type TiffWindow } from "./tiff-window";
import { useMemo, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import * as stylex from "@stylexjs/stylex";
import { Info } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { layers } from "@/lib/stylex/layers.stylex";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { useRecognitionSource, type ResultOrigin } from "./recognition-history";
import { hasEffectiveLayers, useVirtualRaster } from "./virtual-raster";

const s = stylex.create({
  row: { display: "flex", gap: 4, alignItems: "center", minWidth: 0 },
  full: {
    display: { default: "flex", "@container (max-width: 280px)": "none" },
  },
  compact: {
    display: { default: "none", "@container (max-width: 280px)": "flex" },
    minWidth: 0,
  },
  positioner: { zIndex: layers.popups },
  details: {
    width: "min(288px, var(--available-width))",
    maxHeight: "var(--available-height)",
    overflowY: "auto",
    overscrollBehavior: "contain",
    boxSizing: "border-box",
    padding: 12,
    overflowWrap: "anywhere",
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.5,
  },
  list: {
    display: "grid",
    gridTemplateColumns: "auto 1fr",
    gap: "6px 12px",
    margin: "0 0 8px",
  },
  value: { margin: 0 },
  muted: { color: tokens.colorMuted },
});

const options = [
  { value: "original", label: "Original" },
  { value: "layers", label: "Layers" },
] as const;
const spatial = new Set([
  "image.normalize_background",
  "image.median_denoise",
  "image.unsharp_mask",
]);

export type ScanPreview = {
  area?: TiffWindow;
  virtual?: boolean;
  sourceId?: string;
  resultId?: string;
  recognized?: boolean;
  origin?: ResultOrigin;
};

export function useScanPreview(
  workspaceId: string,
  artifactId: string,
  page: number,
  preview?: ScanPreview,
) {
  const { data, error, mutate } = useVirtualRaster(
    workspaceId,
    preview?.virtual ? artifactId : undefined,
  );
  const scope = JSON.stringify([
    workspaceId,
    artifactId,
    preview?.resultId,
    page,
  ]);
  const [original, setOriginal] = useState<string | null>(null);
  const mismatch =
    preview?.sourceId && data && data.source.artifact_id !== preview.sourceId;
  const raster = mismatch ? undefined : data;
  const effective = raster && hasEffectiveLayers(raster, page);
  const showOriginal = effective && original === scope;
  const controls = useMemo(
    () =>
      preview
        ? {
            workspaceId,
            page,
            preview,
            raster,
            effective,
            showOriginal,
            source:
              preview.sourceId ??
              raster?.source.artifact_id ??
              (preview.virtual ? undefined : artifactId),
            failed: Boolean(error || mismatch),
            retry: () => void mutate().catch(() => undefined),
            change: (value: string) =>
              setOriginal(value === "original" ? scope : null),
          }
        : undefined,
    [
      workspaceId,
      page,
      preview,
      raster,
      effective,
      showOriginal,
      artifactId,
      error,
      mismatch,
      mutate,
      scope,
    ],
  );
  return {
    controls,
    tileId: showOriginal ? raster.source.artifact_id : artifactId,
  };
}

export type LayerControls = NonNullable<
  ReturnType<typeof useScanPreview>["controls"]
>;

function filterLabel(id: string) {
  const label = id.replace(/^image\./, "").replaceAll("_", " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function LayerDetails({ controls }: { controls: LayerControls }) {
  const {
    workspaceId,
    page,
    preview,
    source,
    raster,
    effective,
    showOriginal,
    failed,
    retry,
  } = controls;
  const recognition = useRecognitionSource(
    workspaceId,
    preview.recognized ? preview.resultId : undefined,
    preview.origin,
    !!preview.virtual,
  );
  const masks = raster?.masks.filter((mask) => mask.page === page) ?? [];
  const others = [
    ...new Set(
      raster?.masks.map((mask) => mask.page).filter((p) => p !== page),
    ),
  ].sort((a, b) => a - b);
  const layersVisible = preview.virtual && !showOriginal && effective !== false;
  return (
    <>
      <dl {...stylex.props(s.list)}>
        <dt>Source</dt>
        <dd {...stylex.props(s.value)}>
          {source ? "TIFF · " + source : "Unknown"}
        </dd>
        <dt>Page</dt>
        <dd {...stylex.props(s.value)}>{page + 1}</dd>
        {preview.area && (
          <>
            <dt>Area</dt>
            <dd {...stylex.props(s.value)}>
              Page {preview.area.page + 1} · {areaLabel(preview.area)} · Column{" "}
              {preview.area.col}, row {preview.area.row}
            </dd>
          </>
        )}
        <dt>Background</dt>
        <dd {...stylex.props(s.value)}>
          {layersVisible ? "Layers" : "Original"}
        </dd>
        {preview.recognized && (
          <>
            <dt>Recognition</dt>
            <dd {...stylex.props(s.value)}>{recognition}</dd>
          </>
        )}
        {(!preview.virtual || raster) && (
          <>
            <dt>Filters</dt>
            <dd {...stylex.props(s.value)}>
              {raster?.steps.length
                ? raster.steps
                    .map((step) => filterLabel(step.transform_id))
                    .join(" → ")
                : "None"}
              {raster?.steps.some((step) => spatial.has(step.transform_id)) && (
                <div {...stylex.props(s.muted)}>
                  Zoom in to see fine filters
                </div>
              )}
            </dd>
            <dt>Masks</dt>
            <dd {...stylex.props(s.value)}>
              {masks.length} on this page
              {masks.some((mask) => mask.invert) &&
                " (includes inverted masks)"}
              {others.length > 0 && (
                <div>
                  Other pages with masks · {others.map((p) => p + 1).join(", ")}
                </div>
              )}
            </dd>
          </>
        )}
      </dl>
      {raster && !effective && <div>No changes on this page</div>}
      {preview.virtual &&
        !raster &&
        (failed ? (
          <div>
            Layer details unavailable{" "}
            <Button size="text" onClick={retry}>
              Retry
            </Button>
          </div>
        ) : (
          <div>Loading layers…</div>
        ))}
      <div {...stylex.props(s.muted)}>
        Preview only. Changing the background leaves settings and tool inputs
        unchanged.
      </div>
    </>
  );
}

export function TiffLayers({
  controls,
  pane = false,
  onEscape,
}: {
  controls: LayerControls;
  pane?: boolean;
  onEscape?: () => void;
}) {
  const value = controls.showOriginal ? "original" : "layers";
  const row = stylex.props(s.row);
  return (
    <span
      className={`nodrag nopan ${row.className}`}
      style={row.style}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (
          event.key === "Escape" &&
          event.currentTarget.contains(event.target as Node) &&
          !event.defaultPrevented
        )
          onEscape?.();
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {controls.effective && (
        <>
          <span {...stylex.props(!pane && s.full)}>
            <SegmentedControl
              aria-label="Scan source"
              options={options}
              size={pane ? "sm" : "dense"}
              value={value}
              onValueChange={controls.change}
            />
          </span>
          {!pane && (
            <span {...stylex.props(s.compact)}>
              <Select
                aria-label="Scan background"
                options={options}
                size="dense"
                block={false}
                value={value}
                onValueChange={controls.change}
              />
            </span>
          )}
        </>
      )}
      <Popover.Root>
        <Popover.Trigger
          render={
            <IconButton size={pane ? "xs" : "2xs"} label="Layer details" />
          }
        >
          <Info size={14} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner
            sideOffset={6}
            collisionPadding={8}
            {...stylex.props(s.positioner)}
          >
            <Popover.Popup
              aria-label="Layer details"
              {...stylex.props(overlay.popup, s.details)}
            >
              <LayerDetails controls={controls} />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </span>
  );
}
