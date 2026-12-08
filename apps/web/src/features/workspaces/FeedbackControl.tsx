"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import * as stylex from "@stylexjs/stylex";
import { MessageSquarePlus } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import {
  FEEDBACK_SHORTCUT,
  useFeedback,
  useFeedbackWorkspace,
} from "@/features/feedback/FeedbackProvider";
import { t } from "@/lib/i18n";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

const s = stylex.create({
  raised: {
    position: "fixed",
    insetInlineStart: "16px",
    bottom: "calc(16px + env(safe-area-inset-bottom, 0px))",
    // Above a kit dialog and its backdrop (layers.modal), under the menus and
    // tooltips a dialog opens (layers.popups).
    zIndex: layers.feedbackAboveModal,
    width: "36px",
    height: "36px",
    display: "grid",
    placeItems: "center",
    padding: 0,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: "999px",
    backgroundColor: {
      default: tokens.colorSurfaceElevated,
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: tokens.colorText,
    boxShadow: tokens.shadowNode,
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
});

function subscribeToModal(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-open"],
  });
  return () => observer.disconnect();
}

/**
 * A kit dialog's backdrop is on screen, and the dialog draws no feedback
 * button of its own (a full-screen sheet carries one in its header).
 */
export function hasOpenModal(): boolean {
  if (document.querySelector(".grafy-dialog-backdrop[data-open]") === null) {
    return false;
  }
  return document.querySelector("[data-feedback-header]") === null;
}

/**
 * "Send feedback" in a full-screen sheet's header (§3.7), where the fixed
 * above-modal button would sit over the sheet's own rows. Renders nothing when
 * feedback cannot start.
 */
export function FeedbackHeaderButton() {
  const feedback = useFeedback();
  if (!feedback?.canStart) return null;
  return (
    <IconButton
      label={t("help.feedback")}
      title={t("help.feedback")}
      aria-keyshortcuts={FEEDBACK_SHORTCUT}
      variant="ghost"
      size="md"
      xstyle={phoneTouch.square}
      data-feedback-header=""
      onClick={() => feedback.start()}
    >
      <MessageSquarePlus size={16} aria-hidden="true" />
    </IconButton>
  );
}

/**
 * The feedback entry point a frame draws above a modal (§4 F20).
 *
 * Help → Send feedback and Alt+Shift+F are the ordinary ways in. While a modal
 * backdrop is open the frame's Help item sits under it and is inert, so this
 * draws a 36px round "Send feedback" button fixed at the bottom-left, above the
 * backdrop. It carries no `data-feedback-ui`, so a person can report the button
 * itself, and takes no focus order (Alt+Shift+F is the keyboard way in).
 *
 * It also registers the open Workspace, so a report names where it came from.
 */
export function FeedbackControl({
  workspaceId,
}: {
  workspaceId: string | null;
}) {
  const feedback = useFeedback();
  useFeedbackWorkspace(workspaceId);
  const modalOpen = React.useSyncExternalStore(
    subscribeToModal,
    hasOpenModal,
    () => false,
  );
  if (!feedback?.canStart || !modalOpen) return null;
  return createPortal(
    <button
      type="button"
      aria-label={t("help.feedback")}
      aria-keyshortcuts={FEEDBACK_SHORTCUT}
      title={t("help.feedback")}
      tabIndex={-1}
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => feedback.start()}
      {...stylex.props(s.raised)}
    >
      <MessageSquarePlus size={16} aria-hidden="true" />
    </button>,
    document.body,
  );
}
