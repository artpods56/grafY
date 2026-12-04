"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Toast } from "@base-ui/react/toast";

import { tokens } from "@/lib/stylex/tokens.stylex";

const TOAST_ID = "canvas-cleanup";

const s = stylex.create({
  viewport: {
    position: "fixed",
    // Under the phone rail scrim (55) and kit dialogs (layers.modal, 60).
    zIndex: 54,
    right: {
      default: "24px",
      "@media (max-width: 720px)":
        "calc(12px + env(safe-area-inset-right, 0px))",
    },
    // On a phone the canvas dock owns the bottom edge; sit above it.
    bottom: {
      default: "24px",
      "@media (max-width: 720px) and (min-height: 501px)":
        "calc(80px + env(safe-area-inset-bottom))",
      "@media (max-height: 500px)": "calc(72px + env(safe-area-inset-bottom))",
    },
    width: {
      default: "min(420px, calc(100vw - 48px))",
      "@media (max-width: 720px)":
        "calc(100vw - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px))",
    },
    outline: "none",
    pointerEvents: "none",
  },
  root: {
    width: "100%",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: "12px",
    backgroundColor: tokens.colorSurface,
    boxShadow: tokens.shadowNode,
    color: tokens.colorText,
    pointerEvents: "auto",
  },
  content: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    paddingBlock: "10px",
    paddingInline: "12px",
  },
  title: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "0%",
    minWidth: 0,
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.4,
  },
  undo: {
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
    paddingBlock: "4px",
    paddingInline: "8px",
    cursor: "pointer",
  },
});

/**
 * Undo toast shown after a canvas or selection cleanup. Lives on a 10s timer
 * so accidental layout/size changes can be reverted in one click without a
 * persistent dock banner.
 */
export function CanvasCleanupNotice({
  noticeKey,
  lead,
  onUndo,
  onDismiss,
  regionLabel = "Canvas cleanup",
}: {
  noticeKey: string | null;
  lead: string | null;
  onUndo: () => void;
  onDismiss: () => void;
  /** The notice region's name; the Delete notice reuses this toast until 06c. */
  regionLabel?: string;
}) {
  return (
    <Toast.Provider timeout={10_000} limit={1}>
      <CanvasCleanupToast
        noticeKey={noticeKey}
        lead={lead}
        onUndo={onUndo}
        onDismiss={onDismiss}
        regionLabel={regionLabel}
      />
    </Toast.Provider>
  );
}

function CanvasCleanupToast({
  noticeKey,
  lead,
  onUndo,
  onDismiss,
  regionLabel,
}: {
  noticeKey: string | null;
  lead: string | null;
  onUndo: () => void;
  onDismiss: () => void;
  regionLabel: string;
}) {
  const { add, close, toasts } = Toast.useToastManager();
  const leadRef = React.useRef(lead);
  const onUndoRef = React.useRef(onUndo);
  const onDismissRef = React.useRef(onDismiss);

  React.useLayoutEffect(() => {
    leadRef.current = lead;
    onUndoRef.current = onUndo;
    onDismissRef.current = onDismiss;
  });

  React.useEffect(() => {
    if (lead === null || noticeKey === null) {
      close(TOAST_ID);
      return;
    }
    add({
      id: TOAST_ID,
      title: lead,
      timeout: 10_000,
      actionProps: {
        children: "Undo",
        type: "button",
        onClick: () => {
          onUndoRef.current();
        },
      },
      onClose: () => {
        if (leadRef.current === null) return;
        onDismissRef.current();
      },
    });
  }, [add, close, lead, noticeKey]);

  return (
    <Toast.Portal>
      <Toast.Viewport
        aria-label={regionLabel}
        data-canvas-cleanup-notice="true"
        {...stylex.props(s.viewport)}
      >
        {toasts.map((toast) => {
          const root = stylex.props(s.root);
          return (
            <Toast.Root
              key={toast.id}
              toast={toast}
              swipeDirection="right"
              className={root.className}
              style={root.style}
            >
              <Toast.Content {...stylex.props(s.content)}>
                <Toast.Title {...stylex.props(s.title)} />
                <Toast.Action {...stylex.props(s.undo)} />
              </Toast.Content>
            </Toast.Root>
          );
        })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}
