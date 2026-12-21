"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Toast } from "@base-ui/react/toast";
import {
  CircleAlert,
  CircleCheck,
  Info,
  LoaderCircle,
  TriangleAlert,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { COMPACT_QUERY } from "@/lib/breakpoints";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { useMediaQuery } from "@/hooks/use-media-query";
import { t } from "@/lib/i18n";

import { createUuid } from "../../authoring/uuid";
import { compactStyles } from "../compact/compact.styles";
import {
  NoticeTimers,
  useNoticeWindow,
  type TimedNoticeData,
} from "./NoticeTimers";
import {
  NOTICE_LIMIT,
  noticeSignature,
  noticeToast,
  dedupeNotices,
  withNoticeDefaults,
  type Notice,
  type NoticeTone,
} from "./notice-model";

export type WorkbenchToastManager = ReturnType<typeof Toast.createToastManager>;

/** Leave timing to the visible stack, including for one-off notices. */
export function createNoticeManager(): WorkbenchToastManager {
  const manager = Toast.createToastManager();
  const active = new Map<string, string>();
  return {
    ...manager,
    add: (options) => {
      const toast = withNoticeDefaults(options);
      // An update keeps focus. Once closed, even an identical message needs
      // a new root because the previous one may still be animating out.
      const { id } = toast;
      const instanceId = id ? (active.get(id) ?? createUuid()) : undefined;
      if (id && instanceId) active.set(id, instanceId);
      return manager.add({
        ...toast,
        timeout: 0,
        data: { ...toast.data, duration: toast.timeout, instanceId },
        onClose: () => {
          if (id) active.delete(id);
          toast.onClose?.();
        },
      });
    },
  };
}

export interface NoticeHostProps {
  /** The manager one-off notices are added through (`createNoticeManager`). */
  toastManager: WorkbenchToastManager;
  /** The standing notices, from `notice-model`; one toast per key. */
  notices: readonly Notice[];
  /** The room banner shows under the bar, so notices start below it. */
  bannerShown?: boolean;
}

/**
 * The one notice host (§4 F14): a single `Toast.Provider`, top-right under the
 * bar on wide, above the bottom bar on compact. Standing notices are synced in
 * by key; one-offs arrive through the manager.
 */
export function NoticeHost({
  toastManager,
  notices,
  bannerShown = false,
}: NoticeHostProps) {
  return (
    <Toast.Provider toastManager={toastManager} timeout={0} limit={Infinity}>
      <NoticeSync notices={notices} />
      <NoticeViewport bannerShown={bannerShown} />
    </Toast.Provider>
  );
}

/** Adds, updates and closes the standing notices' toasts by key. */
function NoticeSync({ notices }: { notices: readonly Notice[] }) {
  // The provider's own manager: the shared one subscribes in the provider's
  // effect, which runs after this child's first effect.
  const { add, close } = Toast.useToastManager<TimedNoticeData>();
  const unique = React.useMemo(() => dedupeNotices(notices), [notices]);
  const latest = React.useRef(new Map<string, Notice>());
  const shown = React.useRef(new Map<string, string>());
  const active = React.useRef(new Map<string, string>());
  React.useLayoutEffect(() => {
    latest.current = new Map(unique.map((notice) => [notice.key, notice]));
  });
  const signature = unique.map(noticeSignature).join("\n");

  React.useEffect(() => {
    const next = new Map<string, string>();
    for (const notice of latest.current.values()) {
      const sig = noticeSignature(notice);
      next.set(notice.key, sig);
      if (shown.current.get(notice.key) === sig) continue;
      const toast = noticeToast(notice);
      const instanceId = active.current.get(notice.key) ?? createUuid();
      active.current.set(notice.key, instanceId);
      add({
        ...toast,
        timeout: 0,
        data: {
          ...toast.data,
          duration: toast.timeout,
          instanceId,
          // Actions call the newest handlers, not the ones of the first render.
          actions: toast.data.actions.map((action, index) => ({
            ...action,
            onClick: () =>
              latest.current.get(notice.key)?.actions?.[index]?.onClick(),
          })),
        },
        onClose: () => {
          active.current.delete(notice.key);
          // Closed by the person or the timer while still standing.
          latest.current.get(notice.key)?.onDismiss?.();
        },
      });
    }
    for (const key of shown.current.keys()) {
      if (!next.has(key)) close(key);
    }
    shown.current = next;
  }, [add, close, signature]);

  return null;
}

function NoticeViewport({ bannerShown }: { bannerShown: boolean }) {
  const { toasts: newestFirst } = Toast.useToastManager<TimedNoticeData>();
  const compact = useMediaQuery(COMPACT_QUERY);
  const limit = compact ? NOTICE_LIMIT.compact : NOTICE_LIMIT.wide;
  const [showAll, setShowAll] = React.useState(false);
  const more = React.useRef<HTMLButtonElement>(null);
  const windowState = useNoticeWindow();
  // Base UI's limit uses arrival order only. Give persistent errors the first
  // slots and use the same order and visibility for rendering and timing.
  const { toasts, count } = React.useMemo(() => {
    const errors = [];
    const rest = [];
    for (const toast of newestFirst) {
      if (toast.data?.kind === "error" && !toast.data.duration)
        errors.push(toast);
      else rest.push(toast);
    }
    let count = 0;
    const toasts = [...errors, ...rest].map((toast) => {
      if (toast.transitionStatus === "ending") return toast;
      count++;
      return !showAll && count > limit ? { ...toast, limited: true } : toast;
    });
    return { toasts, count };
  }, [newestFirst, showAll, limit]);
  if (showAll && count <= limit) setShowAll(false);
  return (
    <Toast.Portal>
      <Toast.Viewport
        aria-label={t("notice.region")}
        data-notice-host="true"
        onKeyDown={(event) => {
          // Base UI's focus guard skips the button and uses arrival order.
          if (
            event.key !== "Tab" ||
            event.shiftKey ||
            event.target !== event.currentTarget
          )
            return;
          const first =
            more.current ??
            toasts.find(
              (toast) => toast.transitionStatus !== "ending" && !toast.limited,
            )?.ref?.current;
          if (!first) return;
          event.preventDefault();
          first.focus();
        }}
        render={({ children, ...props }, { expanded }) => (
          <div {...props}>
            <NoticeTimers
              toasts={toasts}
              paused={windowState !== "active" || expanded}
            />
            {children}
          </div>
        )}
        {...stylex.props(s.viewport, bannerShown && s.viewportUnderBanner)}
      >
        {count > limit && (
          <Button
            ref={more}
            size="sm"
            variant="secondary"
            xstyle={[s.more, compactStyles.target]}
            aria-expanded={showAll}
            onClick={() => setShowAll(!showAll)}
          >
            {showAll ? t("notice.showFewer") : t("notice.showAll", { count })}
          </Button>
        )}
        {toasts.map((toast) => {
          if (
            toast.transitionStatus === "starting" &&
            (windowState === "hidden" || toast.limited)
          )
            return null;
          const data = toast.data;
          const tone: NoticeTone = data?.tone ?? "info";
          const actions = data?.actions ?? [];
          const root = stylex.props(s.root);
          return (
            <Toast.Root
              key={data?.instanceId ?? toast.id}
              toast={toast}
              // Base UI announces urgent copy separately via role="alert".
              // Keep its visible controls accessible without repeating it.
              aria-live={toast.priority === "high" ? "off" : undefined}
              aria-hidden={false}
              swipeDirection="right"
              onPointerDown={(event) => {
                // A swipe captures touch movement, which would strand the
                // rest of a scrolling stack below the fold.
                const viewport = event.currentTarget.parentElement;
                if (
                  event.pointerType === "touch" &&
                  viewport &&
                  viewport.scrollHeight > viewport.clientHeight
                ) {
                  event.preventBaseUIHandler();
                }
              }}
              data-notice-kind={data?.kind ?? toast.type}
              data-notice-undo={data?.undo}
              className={`grafy-workbench-toast ${root.className ?? ""}`}
              style={root.style}
            >
              <Toast.Content {...stylex.props(s.content)}>
                <span
                  aria-hidden="true"
                  {...stylex.props(s.icon, toneStyles[tone])}
                >
                  <ToneIcon tone={tone} />
                </span>
                <span {...stylex.props(s.copy)}>
                  {data?.eyebrow ? (
                    <span {...stylex.props(s.eyebrow)}>{data.eyebrow}</span>
                  ) : null}
                  <Toast.Title {...stylex.props(s.title)} />
                  {toast.description ? (
                    <Toast.Description {...stylex.props(s.description)} />
                  ) : null}
                </span>
                {(toast.actionProps ||
                  actions.length > 0 ||
                  data?.dismissLabel) && (
                  <span
                    data-notice-actions=""
                    {...stylex.props(
                      s.actions,
                      actions.length > 1 && s.multipleActions,
                    )}
                  >
                    {toast.actionProps ? (
                      <Toast.Action
                        {...stylex.props(s.action, compactStyles.target)}
                      />
                    ) : null}
                    {actions.map((action) => (
                      <button
                        key={action.label}
                        type="button"
                        aria-label={action.ariaLabel}
                        onClick={action.onClick}
                        {...stylex.props(s.action, compactStyles.target)}
                      >
                        {action.label}
                      </button>
                    ))}
                    {data?.dismissLabel ? (
                      <Toast.Close
                        aria-label={data.dismissLabel}
                        aria-hidden={false}
                        {...stylex.props(s.close, compactStyles.target)}
                      >
                        <X size={14} />
                      </Toast.Close>
                    ) : null}
                  </span>
                )}
              </Toast.Content>
            </Toast.Root>
          );
        })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}

function ToneIcon({ tone }: { tone: NoticeTone }) {
  if (tone === "success") return <CircleCheck size={15} />;
  if (tone === "warning") return <TriangleAlert size={15} />;
  if (tone === "error") return <CircleAlert size={15} />;
  if (tone === "progress") return <LoaderCircle size={15} />;
  return <Info size={15} />;
}

const s = stylex.create({
  viewport: {
    position: "fixed",
    zIndex: layers.notices,
    // Wide: top-right, 12 under the bar, 16 from the right, 360 wide.
    top: {
      default: "calc(var(--grafy-project-bar-height, 48px) + 12px)",
      [breakpoints.compact]: "auto",
    },
    right: {
      default: "16px",
      [breakpoints.compact]: "calc(16px + env(safe-area-inset-right, 0px))",
    },
    // Compact: above the bottom bar, clearing the canvas dock (44 + 16) that
    // stays on phones until the compact frame replaces it.
    bottom: {
      default: "auto",
      [breakpoints.compact]: "calc(var(--grafy-bottom-bar-height, 0px) + 68px)",
    },
    width: {
      default: "360px",
      [breakpoints.compact]:
        "calc(100vw - 32px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px))",
    },
    maxHeight: {
      default: "calc(100dvh - var(--grafy-project-bar-height, 48px) - 24px)",
      [breakpoints.compact]:
        "calc(100dvh - var(--grafy-bottom-bar-height, 0px) - 80px - env(safe-area-inset-top, 0px))",
    },
    overflowY: "auto",
    overscrollBehavior: "contain",
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: tokens.space2,
    outline: "none",
  },
  more: {
    pointerEvents: "auto",
    alignSelf: "flex-end",
  },
  viewportUnderBanner: {
    maxHeight: {
      default: "calc(100dvh - var(--grafy-project-bar-height, 48px) - 60px)",
      [breakpoints.compact]:
        "calc(100dvh - var(--grafy-bottom-bar-height, 0px) - 80px - env(safe-area-inset-top, 0px))",
    },
    top: {
      default: "calc(var(--grafy-project-bar-height, 48px) + 36px + 12px)",
      [breakpoints.compact]: "auto",
    },
  },
  root: {
    flexShrink: 0,
    width: "100%",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurface,
    boxShadow: tokens.shadowNodeRaised,
    color: tokens.colorText,
    pointerEvents: "auto",
  },
  content: {
    display: "grid",
    gridTemplateColumns: {
      default: "24px minmax(0, 1fr) auto",
      [breakpoints.compact]: "24px minmax(0, 1fr)",
    },
    alignItems: "start",
    gap: "10px",
    padding: "12px",
  },
  icon: {
    width: "24px",
    height: "24px",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: "8px",
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorMuted,
  },
  copy: {
    minWidth: 0,
    display: "grid",
    gap: "3px",
    paddingTop: "2px",
  },
  eyebrow: {
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    fontWeight: 650,
    lineHeight: 1.2,
  },
  title: {
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    lineHeight: 1.35,
    overflowWrap: "anywhere",
  },
  description: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.45,
    overflowWrap: "anywhere",
    userSelect: "text",
    whiteSpace: "pre-wrap",
  },
  actions: {
    gridColumn: { default: "auto", [breakpoints.compact]: "1 / -1" },
    display: "flex",
    flexWrap: { default: "nowrap", [breakpoints.compact]: "wrap" },
    justifyContent: "flex-end",
    alignItems: "center",
    gap: "4px",
  },
  multipleActions: {
    gridColumn: "1 / -1",
  },
  action: {
    height: { default: "28px", [breakpoints.compact]: "auto" },
    maxWidth: "100%",
    borderWidth: 0,
    borderRadius: "7px",
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
      ":focus-visible": tokens.colorHoverStrong,
    },
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
    fontWeight: 650,
    paddingInline: "8px",
    cursor: "pointer",
    whiteSpace: { default: "nowrap", [breakpoints.compact]: "normal" },
    overflowWrap: "anywhere",
  },
  close: {
    width: "28px",
    height: "28px",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 0,
    borderRadius: "7px",
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
      ":focus-visible": tokens.colorHoverStrong,
    },
    color: {
      default: tokens.colorSubtle,
      ":hover:not(:disabled)": tokens.colorText,
    },
    cursor: "pointer",
  },
});

const toneStyles = stylex.create({
  success: { color: tokens.colorSuccess },
  info: { color: tokens.colorMuted },
  warning: {
    backgroundColor: tokens.colorWarningSoft,
    color: tokens.colorWarning,
  },
  error: {
    backgroundColor: tokens.colorDangerHover,
    color: tokens.colorDanger,
  },
  progress: { color: tokens.colorMuted },
});
