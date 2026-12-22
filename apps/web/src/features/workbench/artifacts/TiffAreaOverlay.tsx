"use client";
import {
  useEffect,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";
import {
  areaHit,
  areaProblem,
  numberLabel,
  stripPosition,
  toSurface,
  wholePage,
  type AreaAction,
  type AreaDraft,
  type AreaHit,
  type Camera,
  type Point,
  type TiffWindow,
} from "./tiff-window";
import { sameArea } from "./image-frame";
import { useAreaCamera, type AreaViewer } from "./use-area-camera";

export type TiffWindowSelection = {
  window: TiffWindow;
  wholePage?: boolean;
  singleCrop?: boolean;
  readOnly?: boolean;
  saveLabel?: string;
  onChange?: (window: TiffWindow, whole?: boolean) => void;
};
export interface AreaSession {
  readonly draft: AreaDraft;
  readonly dispatch: (action: AreaAction) => void;
  readonly look: "solid" | "dashed";
  readonly tool: "area" | "hand";
  readonly fieldsSlot?: ReactNode;
  readonly initialFocusTakenRef?: React.RefObject<boolean>;
  readonly strip?: ReactNode;
  readonly onUse?: () => void;
  readonly onCancel: () => void;
}

function labelFor(area: TiffWindow | null, page: number) {
  return area
    ? t("area.selected", {
        page: String(page + 1),
        col: String(area.col),
        row: String(area.row),
        width: String(area.width),
        height: String(area.height),
      })
    : t("area.empty", { page: String(page + 1) });
}

function veil(
  { left, top, right, bottom }: ReturnType<typeof toSurface>,
  c: Camera,
) {
  return `M0 0H${c.width}V${c.height}H0Z M${left} ${top}H${right}V${bottom}H${left}Z`;
}
function outline(area: TiffWindow, c: Camera, session?: AreaSession) {
  const box = toSurface(area, c);
  const { left: x, top: y, right, bottom } = box;
  const width = right - x,
    height = bottom - y;
  const small = Math.min(width, height) < 28;
  const bad = session && areaProblem(session.draft);
  const color = bad ? tokens.colorDanger : tokens.colorInfo;
  const dashed = session?.look === "dashed";
  const rect = {
    x,
    y,
    width,
    height,
    fill: "none",
    strokeDasharray: bad || dashed ? "6 4" : undefined,
  };
  const midX = x + width / 2,
    midY = y + height / 2;
  const handles: [number, number][] = small
    ? [[right, bottom]]
    : [
        [x, y],
        [midX, y],
        [right, y],
        [right, midY],
        [right, bottom],
        [midX, bottom],
        [x, bottom],
        [x, midY],
      ];
  return (
    <>
      <path
        d={veil(box, c)}
        fillRule="evenodd"
        opacity={!session ? 0.5 : dashed ? 0.3 : 0.56}
      />
      <rect {...rect} stroke="white" strokeOpacity={0.85} strokeWidth={4.5} />
      <rect {...rect} stroke={color} strokeWidth={2} />
      {session &&
        handles.map(([cx, cy], i) => (
          <rect
            key={i}
            x={cx - 4.5}
            y={cy - 4.5}
            width={9}
            height={9}
            fill="white"
            stroke={color}
            strokeWidth={1.5}
          />
        ))}
      {Math.min(width, height) < 6 && (
        <circle cx={midX} cy={midY} r={3.5} fill={color} />
      )}
      {session && (
        <text
          x={x + 5}
          y={y >= 24 ? y - 9 : y + 18}
          stroke="black"
          strokeWidth={3}
          paintOrder="stroke"
          fill="white"
          fontSize={12}
        >
          {t("area.size", {
            width: numberLabel(area.width),
            height: numberLabel(area.height),
          })}
        </text>
      )}
    </>
  );
}

function FloatingStrip({
  area,
  camera,
  children,
  cancel,
}: {
  area: TiffWindow;
  camera: Camera;
  children: ReactNode;
  cancel: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () =>
      setSize({ width: el.offsetWidth, height: el.offsetHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      style={{
        position: "absolute",
        ...stripPosition(area, size, camera),
        zIndex: 4,
        maxWidth: "calc(100% - 16px)",
        background: tokens.colorSurface,
        color: tokens.colorText,
        fontSize: tokens.fontSizeXs,
        padding: 4,
        borderRadius: tokens.radiusSm,
        boxShadow: "0 1px 5px rgb(0 0 0 / 30%)",
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") cancel();
      }}
      onKeyUp={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );
}

const cursors: Record<AreaHit, string> = {
  new: "crosshair",
  inside: "move",
  pan: "grab",
  nw: "nwse-resize",
  se: "nwse-resize",
  sw: "nesw-resize",
  ne: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
};
const hidden = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clipPath: "inset(50%)",
} as const;
const arrows: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};
function local(el: HTMLElement, event: { clientX: number; clientY: number }) {
  const r = el.getBoundingClientRect();
  return {
    x: ((event.clientX - r.left) * el.clientWidth) / r.width,
    y: ((event.clientY - r.top) * el.clientHeight) / r.height,
  };
}
function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

type Contact = { point: Point; hit: AreaHit; pending: boolean };
function Target({
  viewer,
  PixelPoint,
  session,
  area,
  camera,
  label,
}: AreaViewer & {
  session: AreaSession;
  area: TiffWindow | null;
  camera: Camera;
  label: string;
}) {
  const target = useRef<HTMLDivElement>(null);
  const contacts = useRef(new Map<number, Contact>());
  const [space, setSpace] = useState(false);
  const { dispatch, draft, initialFocusTakenRef } = session;
  const help = useId();
  const viewport = viewer.viewport;
  const drag = draft.phase === "ready" && draft.drag;
  const interrupt = useCallback(() => {
    const el = target.current;
    for (const id of contacts.current.keys())
      if (el?.hasPointerCapture(id)) el.releasePointerCapture(id);
    contacts.current.clear();
    dispatch({ type: "interrupt" });
  }, [dispatch]);
  useEffect(() => {
    const el = target.current!;
    if (!initialFocusTakenRef?.current) {
      el.focus({ preventScroll: true });
      if (initialFocusTakenRef) initialFocusTakenRef.current = true;
    }
    const blur = () => {
      setSpace(false);
      interrupt();
    };
    function wheel(e: WheelEvent) {
      e.preventDefault();
      e.stopPropagation();
      const { x, y } = local(el, e);
      viewport.zoomBy(
        Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)),
        viewport.pointFromPixel(new PixelPoint(x, y), true),
      );
      viewport.applyConstraints();
    }
    window.addEventListener("blur", blur);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      window.removeEventListener("blur", blur);
      el.removeEventListener("wheel", wheel);
    };
  }, [viewport, PixelPoint, interrupt, initialFocusTakenRef]);
  function page(p: Point) {
    return {
      x: (p.x - camera.x) / camera.scale,
      y: (p.y - camera.y) / camera.scale,
    };
  }
  function pan(dx: number, dy: number) {
    viewport.panBy(
      viewport.deltaPointsFromPixels(new PixelPoint(-dx, -dy), true),
      true,
    );
    viewport.applyConstraints(true);
  }
  function hitAt(p: Point, e: PointerEvent<HTMLDivElement>) {
    return space || session.tool === "hand" || e.button > 0
      ? "pan"
      : areaHit(area, p, camera, e.pointerType === "touch");
  }
  function down(e: PointerEvent<HTMLDivElement>) {
    e.stopPropagation();
    const el = e.currentTarget;
    const pointerId = e.pointerId;
    const point = local(el, e);
    const active = contacts.current;
    if (active.size >= 2 || !Number.isFinite(point.x + point.y)) return;
    el.focus({ preventScroll: true });
    el.setPointerCapture(pointerId);
    const hit = hitAt(point, e);
    active.set(pointerId, { point, hit, pending: hit === "new" });
    if (active.size > 1) {
      dispatch({ type: "interrupt" });
      for (const contact of active.values()) {
        contact.hit = "pan";
        contact.pending = false;
      }
    } else if (hit !== "pan" && hit !== "new")
      dispatch({ type: "press", at: page(point), pointerId, hit });
    el.style.cursor = hit === "pan" ? "grabbing" : cursors[hit];
  }
  function move(e: PointerEvent<HTMLDivElement>, up = false) {
    const el = e.currentTarget,
      pointerId = e.pointerId;
    const active = contacts.current;
    const current = active.get(pointerId);
    const p = local(el, e);
    if (!current) {
      el.style.cursor = cursors[hitAt(p, e)];
      return;
    }
    e.stopPropagation();
    const { point, hit } = current;
    if (hit === "pan") {
      const other = Array.from(active.values()).find(
        (item) => item !== current,
      )?.point;
      const divisor = other ? 2 : 1;
      pan((p.x - point.x) / divisor, (p.y - point.y) / divisor);
      if (other && distance(point, other) > 0 && distance(p, other) > 0) {
        const center = new PixelPoint((p.x + other.x) / 2, (p.y + other.y) / 2);
        viewport.zoomBy(
          distance(p, other) / distance(point, other),
          viewport.pointFromPixel(center, true),
          true,
        );
        viewport.applyConstraints(true);
      }
    } else {
      if (current.pending && distance(p, point) >= 4) {
        dispatch({ type: "press", hit: "new", pointerId, at: page(point) });
        current.pending = false;
      }
      if (!current.pending)
        dispatch({ type: up ? "release" : "drag", pointerId, at: page(p) });
    }
    if (!current.pending) current.point = p;
    if (up) {
      active.delete(pointerId);
      if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
      el.style.cursor = cursors[hitAt(p, e)];
    }
  }
  function cancelled(e: PointerEvent<HTMLDivElement>) {
    if (contacts.current.has(e.pointerId)) interrupt();
  }
  return (
    <div
      ref={target}
      role="application"
      tabIndex={0}
      aria-label={label}
      aria-describedby={help}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 2,
        touchAction: "none",
        cursor: space || session.tool === "hand" ? "grab" : "crosshair",
      }}
      onPointerDown={down}
      onPointerMove={(e) => move(e)}
      onPointerUp={(e) => move(e, true)}
      onLostPointerCapture={cancelled}
      onPointerCancel={cancelled}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onBlur={() => setSpace(false)}
      onKeyUp={(e) => {
        e.stopPropagation();
        if (e.key === " ") setSpace(false);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        const arrow = arrows[e.key];
        if (arrow) {
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          dispatch({
            type: "nudge",
            dx: arrow.x * step,
            dy: arrow.y * step,
            resize: e.altKey,
          });
        } else if (e.key === " ") {
          e.preventDefault();
          setSpace(true);
        } else if (e.key === "Enter") {
          e.preventDefault();
          if (!e.repeat && !drag) session.onUse?.();
        } else if (e.key === "Escape") {
          e.preventDefault();
          if (drag || contacts.current.size) interrupt();
          else session.onCancel();
        }
      }}
    >
      <span id={help} style={hidden}>
        {t("area.help")}
      </span>
      <span aria-live="polite" style={hidden}>
        {draft.phase === "ready" ? labelFor(draft.kept, draft.page) : ""}
      </span>
    </div>
  );
}
export function TiffAreaOverlay(
  props: AreaViewer & ({ session: AreaSession } | { area: TiffWindow }),
) {
  const camera = useAreaCamera(props);
  const session = "session" in props ? props.session : undefined;
  const draft = session?.draft;
  const area =
    "area" in props
      ? props.area
      : draft?.phase === "ready"
        ? draft.window
        : null;
  if (!camera || draft?.phase === "loading") return null;
  const label = labelFor(area, draft?.page ?? area?.page ?? 0);
  const bounds =
    draft && !sameArea(draft.bounds, wholePage(draft.page, props.size))
      ? toSurface(draft.bounds, camera)
      : null;
  return (
    <>
      <svg
        aria-hidden={session ? true : undefined}
        role={session ? undefined : "img"}
        aria-label={session ? undefined : label}
        width="100%"
        height="100%"
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 1,
          pointerEvents: "none",
        }}
      >
        {bounds && (
          <>
            <path d={veil(bounds, camera)} opacity={0.74} fillRule="evenodd" />
            <rect
              x={bounds.left}
              y={bounds.top}
              width={bounds.right - bounds.left}
              height={bounds.bottom - bounds.top}
              stroke={tokens.colorMuted}
              strokeDasharray="5 4"
              fill="none"
            />
          </>
        )}
        {area && outline(area, camera, session)}
      </svg>
      {session && (
        <Target
          {...props}
          session={session}
          camera={camera}
          area={area}
          label={label}
        />
      )}
      {area && session?.strip && !draft?.drag && (
        <FloatingStrip area={area} camera={camera} cancel={session.onCancel}>
          {session.strip}
        </FloatingStrip>
      )}
    </>
  );
}
