"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import * as stylex from "@stylexjs/stylex";
import { MessageSquarePlus } from "lucide-react";
import { usePathname } from "next/navigation";

import { Button } from "@/components/ui/button";
import { DialogBackdropActionProvider } from "@/components/ui/dialog";
import { ApiError } from "@/lib/api/client";
import type { FeedbackClient } from "@/lib/api/contract";
import { submitFeedback } from "@/lib/api/feedback";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { captureElementScreenshot } from "./capture-screenshot";
import { FEEDBACK_UI_ATTRIBUTE } from "./element-description";
import {
  feedbackReducer,
  IDLE_FEEDBACK,
  type FeedbackAction,
  type FeedbackEffect,
} from "./feedback-reducer";
import { FeedbackDialog } from "./FeedbackDialog";
import { FeedbackPicker } from "./FeedbackPicker";

export interface FeedbackController {
  /** Open the picker. `workspaceId` defaults to the active Workspace registered by the layout. */
  start: (options?: { workspaceId?: string | null }) => void;
  /** Register the active Workspace id so modal and keyboard triggers carry it. */
  setWorkspaceId: (workspaceId: string | null) => void;
}

const FeedbackControllerContext =
  React.createContext<FeedbackController | null>(null);

/** Null outside the provider, so a surface without it just hides its entry point. */
export function useFeedback(): FeedbackController | null {
  return React.useContext(FeedbackControllerContext);
}

/** Keeps the active Workspace id synced for modal and keyboard feedback triggers. */
export function useFeedbackWorkspace(workspaceId: string | null): void {
  const feedback = useFeedback();
  React.useEffect(() => {
    if (!feedback) return;
    feedback.setWorkspaceId(workspaceId);
    return () => feedback.setWorkspaceId(null);
  }, [feedback, workspaceId]);
}

const SENT_NOTICE_MS = 4000;

function isFeedbackShortcut(event: KeyboardEvent): boolean {
  return (
    event.altKey &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    event.code === "KeyF"
  );
}

/** Text being written, including an IME candidate and a contenteditable field. */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      "input, textarea, select, [contenteditable='true'], [role='textbox']",
    )
  ) {
    return true;
  }
  return target instanceof HTMLElement && target.isContentEditable;
}

const s = stylex.create({
  /** Keeps the dialog footer the same height while the picker or dialog is open. */
  triggerHeld: {
    visibility: "hidden",
  },
  sent: {
    position: "fixed",
    left: "50%",
    bottom: "max(16px, env(safe-area-inset-bottom))",
    transform: "translateX(-50%)",
    zIndex: 2147483000,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorAccent,
    color: tokens.colorOnAccent,
    boxShadow: tokens.shadowNodeRaised,
    fontSize: tokens.fontSizeSm,
  },
});

function sendFailureMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    return "You have sent a lot of feedback in the last hour. Try again later.";
  }
  if (error instanceof ApiError && error.status === 413) {
    return "The screenshot is too large. Untick “Include screenshot” and send again.";
  }
  return "Your feedback could not be sent. Check your connection and try again.";
}

function currentClient(): FeedbackClient {
  const applied = document.documentElement.style.colorScheme;
  const dark =
    applied === "dark" ||
    (applied !== "light" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  return {
    viewport_width: Math.max(1, Math.round(window.innerWidth)),
    viewport_height: Math.max(1, Math.round(window.innerHeight)),
    device_pixel_ratio: Math.min(16, window.devicePixelRatio || 1),
    user_agent: navigator.userAgent.slice(0, 512),
    color_scheme: dark ? "dark" : "light",
  };
}

function runFeedbackEffect(
  effect: FeedbackEffect,
  dispatch: React.Dispatch<FeedbackAction>,
): void {
  switch (effect.type) {
    case "capture":
      void captureElementScreenshot(effect.target.element).then(
        ({ blob, mayMissCanvas }) =>
          dispatch({
            type: "captured",
            blob,
            url: URL.createObjectURL(blob),
            mayMissCanvas,
          }),
        (error: unknown) => {
          console.warn("Feedback screenshot failed.", error);
          dispatch({ type: "captureFailed" });
        },
      );
      return;
    case "send":
      void submitFeedback(effect.submission, effect.screenshot).then(
        () => dispatch({ type: "sent" }),
        (error: unknown) =>
          dispatch({ type: "sendFailed", message: sendFailureMessage(error) }),
      );
      return;
    case "releaseScreenshot":
      URL.revokeObjectURL(effect.url);
      return;
    case "scheduleDismiss":
      window.setTimeout(() => dispatch({ type: "dismiss" }), SENT_NOTICE_MS);
      return;
  }
}

/** Mounted once for the whole app; any surface opens the picker through `useFeedback`. */
export function FeedbackProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const workspaceIdRef = React.useRef<string | null>(null);
  const [state, dispatch] = useEffectReducer(
    feedbackReducer,
    IDLE_FEEDBACK,
    runFeedbackEffect,
  );
  const startFeedback = React.useCallback(
    (workspaceId?: string | null) => {
      dispatch({
        type: "start",
        context: {
          workspaceId:
            workspaceId !== undefined ? workspaceId : workspaceIdRef.current,
          pagePath: pathname,
        },
      });
    },
    [dispatch, pathname],
  );
  const controller = React.useMemo<FeedbackController>(
    () => ({
      start: (options) => startFeedback(options?.workspaceId),
      setWorkspaceId: (workspaceId) => {
        workspaceIdRef.current = workspaceId;
      },
    }),
    [startFeedback],
  );
  const cancel = React.useCallback(
    () => dispatch({ type: "cancel" }),
    [dispatch],
  );

  const canStart = state.phase === "idle" || state.phase === "sent";
  React.useEffect(() => {
    if (!canStart) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isFeedbackShortcut(event)) return;
      if (event.isComposing || isEditableTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      startFeedback();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [canStart, startFeedback]);

  const renderModalTrigger = React.useCallback(() => {
    // Stay mounted while picking or composing. Unmounting the footer would
    // reflow the dialog in the moment before the screenshot.
    return (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        xstyle={canStart ? null : s.triggerHeld}
        disabled={!canStart}
        aria-hidden={canStart ? undefined : true}
        {...{ [FEEDBACK_UI_ATTRIBUTE]: "" }}
        title="Send feedback (Alt+Shift+F)"
        onClick={() => startFeedback()}
      >
        <MessageSquarePlus size={14} aria-hidden="true" />
        Send feedback
      </Button>
    );
  }, [canStart, startFeedback]);

  const sentNotice =
    state.phase === "sent" ? (
      <div
        {...{ [FEEDBACK_UI_ATTRIBUTE]: "" }}
        role="status"
        {...stylex.props(s.sent)}
      >
        Thanks — your feedback was sent.
      </div>
    ) : null;

  return (
    <FeedbackControllerContext.Provider value={controller}>
      <DialogBackdropActionProvider value={renderModalTrigger}>
        {children}
      </DialogBackdropActionProvider>
      {state.phase === "picking" || state.phase === "capturing" ? (
        <FeedbackPicker
          capturing={state.phase === "capturing" ? state.target : null}
          onPick={(target) => dispatch({ type: "pick", target })}
          onSkip={() => dispatch({ type: "skipPick" })}
          onCancel={cancel}
        />
      ) : null}
      <FeedbackDialog
        state={
          state.phase === "composing" || state.phase === "sending"
            ? state
            : null
        }
        onEdit={(draft) => dispatch({ type: "editDraft", draft })}
        onRepick={() => dispatch({ type: "repick" })}
        onSubmit={() => dispatch({ type: "submit", client: currentClient() })}
        onCancel={cancel}
      />
      {sentNotice && typeof document !== "undefined"
        ? createPortal(sentNotice, document.body)
        : sentNotice}
    </FeedbackControllerContext.Provider>
  );
}
