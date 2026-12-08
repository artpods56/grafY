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

import { COMPACT_QUERY } from "@/lib/breakpoints";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { useMediaQuery } from "@/hooks/use-media-query";
import { t } from "@/lib/i18n";

import {
  NOTICE_LIMIT,
  noticeSignature,
  noticeToast,
  dedupeNotices,
  withNoticeDefaults,
  type Notice,
  type NoticeData,
  type NoticeTone,
} from "./notice-model";

export type WorkbenchToastManager = ReturnType<typeof Toast.createToastManager>;

/**
 * The workbench's toast manager. One-off notices added through it take their
 * kind's duration and a dedup id from their words (`withNoticeDefaults`).
 */
export function createNoticeManager(): WorkbenchToastManager {
  const manager = Toast.createToastManager();
  return {
    ...manager,
    add: (options) => manager.add(withNoticeDefaults(options)),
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
  const compact = useMediaQuery(COMPACT_QUERY);
  return (
    <Toast.Provider
      toastManager={toastManager}
      limit={compact ? NOTICE_LIMIT.compact : NOTICE_LIMIT.wide}
    >
      <NoticeSync notices={notices} />
      <NoticeViewport bannerShown={bannerShown} />
    </Toast.Provider>
  );
}

/** Adds, updates and closes the standing notices' toasts by key. */
function NoticeSync({ notices }: { notices: readonly Notice[] }) {
  // The provider's own manager: the shared one subscribes in the provider's
  // effect, which runs after this child's first effect.
  const { add, close } = Toast.useToastManager<NoticeData>();
  const unique = React.useMemo(() => dedupeNotices(notices), [notices]);
  const latest = React.useRef(new Map<string, Notice>());
  const shown = React.useRef(new Map<string, string>());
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
      add({
        ...toast,
        data: {
          ...toast.data,
          // Actions call the newest handlers, not the ones of the first render.
          actions: toast.data.actions.map((action, index) => ({
            ...action,
            onClick: () =>
              latest.current.get(notice.key)?.actions?.[index]?.onClick(),
          })),
        },
        onClose: () => {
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
  const { toasts } = Toast.useToastManager<NoticeData>();
  return (
    <Toast.Portal>
      <Toast.Viewport
        aria-label={t("notice.region")}
        data-notice-host="true"
        {...stylex.props(s.viewport, bannerShown && s.viewportUnderBanner)}
      >
        {toasts.map((toast) => {
          const data = toast.data;
          const tone: NoticeTone = data?.tone ?? "info";
          const actions = data?.actions ?? [];
          const root = stylex.props(s.root);
          return (
            <Toast.Root
              key={toast.id}
              toast={toast}
              swipeDirection="right"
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
                <span {...stylex.props(s.actions)}>
                  {toast.actionProps ? (
                    <Toast.Action {...stylex.props(s.action)} />
                  ) : null}
                  {actions.map((action) => (
                    <button
                      key={action.label}
                      type="button"
                      aria-label={action.ariaLabel}
                      onClick={action.onClick}
                      {...stylex.props(s.action)}
                    >
                      {action.label}
                    </button>
                  ))}
                  {data?.dismissLabel ? (
                    <Toast.Close
                      aria-label={data.dismissLabel}
                      {...stylex.props(s.close)}
                    >
                      <X size={14} />
                    </Toast.Close>
                  ) : null}
                </span>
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
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: tokens.space2,
    outline: "none",
    pointerEvents: "none",
  },
  viewportUnderBanner: {
    top: {
      default: "calc(var(--grafy-project-bar-height, 48px) + 36px + 12px)",
      [breakpoints.compact]: "auto",
    },
  },
  root: {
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
    gridTemplateColumns: "24px minmax(0, 1fr) auto",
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
    display: "flex",
    alignItems: "center",
    gap: "4px",
  },
  action: {
    height: "28px",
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
    whiteSpace: "nowrap",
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
