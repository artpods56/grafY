import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { ApiError } from "@/lib/api/client";
import { artifactThumbnailUrl } from "@/lib/api/artifacts";
import { useVirtualRaster } from "../../artifacts/virtual-raster";
import { useImageInfo } from "../../artifacts/use-image-info";
import { visibleFrame } from "../../artifacts/image-frame";
import { AreaOutline } from "../../artifacts/AreaLocator";
import { imageFailure } from "../../artifacts/image-failure";
import {
  numberLabel,
  wholePage,
  withinArea,
  type TiffWindow,
} from "../../artifacts/tiff-window";
import type { AreaEdit } from "../../authoring/tiff-window-context";
import type { AreaStepSurface } from "../cell-contracts";
import { AREA_FOOT_CELLS } from "../cell-card-geometry";
import { CELL_SIZE } from "../cell-model";

const shimmer = stylex.keyframes({
  from: { backgroundPosition: "200% 0" },
  to: { backgroundPosition: "-200% 0" },
});

const s = stylex.create({
  body: { height: "100%", display: "flex", flexDirection: "column" },
  picture: {
    flexGrow: 1,
    position: "relative",
    backgroundColor: tokens.colorSurfaceSunken,
    display: "grid",
    placeItems: "center",
    overflow: "hidden",
  },
  image: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    objectFit: "contain",
    pointerEvents: "none",
  },
  stale: { opacity: 0.5 },
  retry: { position: "absolute", bottom: 6, right: 6 },
  foot: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    paddingInline: 8,
    flexShrink: 0,
  },
  text: {
    minWidth: 0,
    flex: 1,
    fontSize: 11,
    fontVariantNumeric: "tabular-nums",
  },
  line: {
    display: "block",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  muted: { color: tokens.colorMuted },
  button: { flexShrink: 0, whiteSpace: "nowrap" },
  loading: {
    backgroundImage: `linear-gradient(110deg, transparent, ${tokens.colorSurfaceRaised}, transparent)`,
    backgroundSize: "200% 100%",
    animationName: {
      default: shimmer,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "1.6s",
    animationIterationCount: "infinite",
  },
});

function usePicture(url: string | undefined, waiting: boolean) {
  const [ready, setReady] = React.useState<string>();
  const [failed, setFailed] = React.useState<string>();
  const [attempt, retry] = React.useReducer((n) => n + 1, 0);
  React.useEffect(() => {
    if (!url) return;
    let active = true;
    const picture = new Image();
    picture.src = url;
    void picture.decode().then(
      () => {
        if (active) setReady(url);
      },
      () => {
        if (active) setFailed(url);
      },
    );
    return () => {
      active = false;
    };
  }, [url, attempt]);
  return {
    src: waiting || (url && failed !== url) ? ready : undefined,
    failed: !!url && failed === url,
    retry: () => {
      setFailed(undefined);
      retry();
    },
  };
}

type Problem = "page" | "outside" | "miss" | null;
function foot(
  area: AreaStepSurface,
  page: number,
  problem: Problem,
  infoFailed: boolean,
) {
  const { input, boundFields, window: w } = area;
  if (input.kind === "none") return [t("area.noScan"), t("area.connect")];
  if (input.kind === "not-run")
    return [
      t("area.notReady"),
      t("area.see", { producer: input.producerTitle }),
    ];
  if (input.kind === "several") return [t("area.several"), t("area.all")];
  if (boundFields.length)
    return [
      t("area.bound"),
      t(boundFields.length === 1 ? "area.singleField" : "area.manyFields", {
        fields: new Intl.ListFormat("en").format(boundFields),
      }),
    ];
  if (input.outOfDate) return [t("area.stale"), t("area.updateHelp")];
  if (problem === "page")
    return [t("area.missing", { page: page + 1 }), t("area.redraw")];
  const size = w
    ? t("area.size", {
        width: numberLabel(w.width),
        height: numberLabel(w.height),
      })
    : null;
  if (problem)
    return [t(problem === "outside" ? "area.past" : "area.miss"), size];
  return [
    size ?? t("area.none"),
    infoFailed
      ? t("area.infoFailed")
      : w
        ? t("area.pageNumber", { page: page + 1 })
        : t("area.next"),
  ];
}
function misses(a: TiffWindow, b: TiffWindow) {
  return (
    a.col >= b.col + b.width ||
    b.col >= a.col + a.width ||
    a.row >= b.row + b.height ||
    b.row >= a.row + a.height
  );
}
export function AreaStepPreview({
  area,
  edit,
  offscreen,
  width,
  onRun,
  disabled,
  reason,
  stopCardDrag,
}: {
  area: AreaStepSurface;
  edit?: AreaEdit;
  offscreen: boolean;
  width: number;
  onRun?: (id: string) => void;
  disabled?: boolean;
  reason?: string;
  stopCardDrag: React.PointerEventHandler;
}) {
  const { workspaceId, input, boundFields } = area;
  const ref = input.kind === "scan" ? input.ref : undefined;
  const virtual = ref?.artifact_type === "image.virtual_raster";
  const id = offscreen ? undefined : ref?.artifact_id;
  const descriptor = useVirtualRaster(workspaceId, virtual ? id : undefined);
  const parent = descriptor.data?.window;
  const page = parent?.page ?? area.page;
  // A nested area inherits the physical page even if the saved field differs.
  const w = area.window && parent ? { ...area.window, page } : area.window;
  const readyId = virtual && !descriptor.data ? undefined : id;
  const url = readyId
    ? artifactThumbnailUrl(workspaceId, readyId, 512, parent ? 0 : page)
    : undefined;
  const picture = usePicture(
    url,
    !!id && virtual && !descriptor.data && !descriptor.error,
  );
  const info = useImageInfo(
    workspaceId,
    w || picture.failed ? readyId : undefined,
    page,
  );
  const frame = info.data && visibleFrame(info.data, page, parent);
  const bounds = parent ?? (info.data && wholePage(page, info.data));
  const stale = input.kind === "scan" && input.outOfDate;
  const bound = boundFields.length > 0;
  const missing =
    page > 0 && info.error instanceof ApiError && info.error.status === 404;
  const problem =
    bound || stale
      ? null
      : missing
        ? "page"
        : w && bounds && !withinArea(w, bounds)
          ? "outside"
          : w && frame && (misses(w, frame) || info.data?.frame === null)
            ? "miss"
            : null;
  const failed = picture.failed || !!descriptor.error;
  const [title, detail] = foot(area, page, problem, !!info.error && !failed);
  const producer = input.kind === "not-run" ? input : !bound && stale;
  const canEdit = input.kind === "scan" && !bound && !stale && edit;
  const action = canEdit
    ? () => canEdit.open(missing ? 0 : undefined)
    : undefined;
  const label = producer
    ? input.kind === "not-run"
      ? t("area.runProducer", { producer: producer.producerTitle })
      : t("area.update")
    : problem
      ? t("area.again")
      : edit?.label;
  const buttonProps = {
    size: "xs" as const,
    onPointerDown: stopCardDrag,
    onKeyDown: (e: React.KeyboardEvent) => e.stopPropagation(),
    onKeyUp: (e: React.KeyboardEvent) => e.stopPropagation(),
  };
  const height = (area.bandCells - AREA_FOOT_CELLS) * CELL_SIZE;
  return (
    <div {...stylex.props(s.body)} data-area-step="">
      <div
        {...stylex.props(
          s.picture,
          !!id && !failed && !picture.src && s.loading,
        )}
        onDoubleClick={(e) => {
          e.stopPropagation();
          action?.();
        }}
      >
        {picture.src && !missing && (
          // The authenticated thumbnail is already sized and decoded above.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            {...stylex.props(s.image, !!stale && s.stale)}
            src={picture.src}
            decoding="async"
            draggable={false}
            alt={t("area.alt", {
              title: area.scanTitle ?? t("area.scan"),
              page: page + 1,
            })}
          />
        )}
        {w &&
          !bound &&
          frame &&
          picture.src === url &&
          url &&
          !failed &&
          !info.error && (
            <svg
              {...stylex.props(s.image)}
              role="img"
              aria-label={`${title}, ${detail}`}
              viewBox={`${frame.col} ${frame.row} ${frame.width} ${frame.height}`}
              preserveAspectRatio="xMidYMid meet"
            >
              <AreaOutline
                frame={frame}
                area={w}
                invalid={!!problem}
                scale={Math.min(width / frame.width, height / frame.height)}
              />
            </svg>
          )}
        {failed &&
          info.error instanceof ApiError &&
          info.error.status === 501 &&
          imageFailure(501)}
        {!missing && (failed || !!info.error) && (
          <div {...stylex.props(s.retry)}>
            <Button
              {...buttonProps}
              onClick={() => {
                if (descriptor.error)
                  void descriptor.mutate().catch(() => undefined);
                if (info.error) void info.mutate().catch(() => undefined);
                if (picture.failed) picture.retry();
              }}
            >
              {t("area.retry")}
            </Button>
          </div>
        )}
      </div>
      <div
        {...stylex.props(s.foot)}
        style={{ height: AREA_FOOT_CELLS * CELL_SIZE }}
      >
        <div {...stylex.props(s.text)}>
          <strong {...stylex.props(s.line)} title={title ?? undefined}>
            {title}
          </strong>
          <span {...stylex.props(s.line, s.muted)} title={detail ?? undefined}>
            {detail}
          </span>
        </div>
        {(producer || action) && (
          <Button
            {...buttonProps}
            xstyle={s.button}
            variant={!producer && (problem || !w) ? "primary" : "secondary"}
            disabled={!!producer && (disabled || !onRun)}
            title={producer ? reason : undefined}
            onClick={producer ? () => onRun?.(producer.producerId) : action}
          >
            {label}
          </Button>
        )}
      </div>
    </div>
  );
}
