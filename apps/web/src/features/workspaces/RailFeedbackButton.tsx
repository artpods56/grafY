"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import * as stylex from "@stylexjs/stylex";
import { MessageSquarePlus } from "lucide-react";

import {
  FEEDBACK_SHORTCUT,
  useFeedback,
} from "@/features/feedback/FeedbackProvider";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { railStyles } from "./workspace-rail.stylex";

const s = stylex.create({
  /** Sits under Settings at the rail row rhythm and tucks against the footer. */
  row: {
    flexShrink: 0,
    marginTop: "-6px",
    marginBottom: "-8px",
  },
  /** The rail's own colours, drawn where the slot is but above the backdrop. */
  raised: {
    position: "fixed",
    // Above a kit dialog and its backdrop (layers.modal), under the menus and
    // tooltips a dialog opens (layers.popups).
    zIndex: layers.feedbackAboveModal,
    margin: 0,
    backgroundColor: {
      default: tokens.colorRailBg,
      ":hover:not(:disabled)": tokens.colorRailHover,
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

function hasOpenModal(): boolean {
  return document.querySelector(".grafy-dialog-backdrop[data-open]") !== null;
}

function readSlot(slot: HTMLElement): React.CSSProperties | undefined {
  const { left, top, width, height } = slot.getBoundingClientRect();
  const css = getComputedStyle(slot);
  if (width <= 0 || height <= 0 || css.visibility === "hidden") return;
  return Object.assign(
    { left, top, width, height },
    {
      "--grafy-rail-item-pad": css.getPropertyValue("--grafy-rail-item-pad"),
      "--grafy-rail-text": css.getPropertyValue("--grafy-rail-text"),
      "--grafy-rail-copy": css.getPropertyValue("--grafy-rail-copy"),
    },
  );
}

/**
 * The Workspace rail's feedback action.
 *
 * It is an ordinary rail control: it stays in the page, in the tab order, and in
 * screenshots, so a person can report the feedback action itself.
 *
 * While a modal is open the rail sits under the dialog backdrop and Base UI makes
 * it inert, so the action draws a copy of its own row at the same rect, above the
 * backdrop. That copy takes no focus order — `Alt+Shift+F` is the keyboard way in —
 * and only exists while nothing of the feedback flow's own is on screen.
 */
export function RailFeedbackButton({
  collapsed,
  beforeStart,
}: {
  collapsed: boolean;
  beforeStart: () => void;
}) {
  const feedback = useFeedback();
  const modalOpen = React.useSyncExternalStore(
    subscribeToModal,
    hasOpenModal,
    () => false,
  );
  const slot = React.useRef<HTMLDivElement>(null);
  const [position, setPosition] = React.useState<React.CSSProperties>();
  const actionable = feedback?.canStart ?? false;

  React.useLayoutEffect(() => {
    const element = slot.current;
    if (!modalOpen || !actionable || !element) return;
    const update = () => setPosition(readSlot(element));
    update();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(element);
    if (element.parentElement) observer?.observe(element.parentElement);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    document.addEventListener("transitionend", update);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      document.removeEventListener("transitionend", update);
    };
  }, [modalOpen, actionable, collapsed]);

  if (!feedback) return null;
  // Only the copy above the backdrop is ours to hide, and only while the picker or
  // the report dialog is up; the row in the rail stays where the rail put it.
  const raised = actionable && modalOpen ? position : undefined;
  const drawAction = (floating: boolean) => (
    <button
      type="button"
      aria-label="Send feedback"
      aria-keyshortcuts={FEEDBACK_SHORTCUT}
      tabIndex={floating ? -1 : undefined}
      onPointerDown={(event) => {
        if (floating) event.preventDefault();
      }}
      title={`Send feedback (${FEEDBACK_SHORTCUT} freezes the screen so a moving target can be picked)`}
      {...stylex.props(railStyles.railItem, floating && s.raised)}
      style={floating ? position : undefined}
      onClick={() => {
        beforeStart();
        feedback.start();
      }}
    >
      <MessageSquarePlus
        size={15}
        aria-hidden="true"
        {...stylex.props(railStyles.railIcon)}
      />
      <span
        {...stylex.props(
          railStyles.itemSpan,
          collapsed && railStyles.copyHidden,
        )}
      >
        Send feedback
      </span>
    </button>
  );

  return (
    <div ref={slot} {...stylex.props(s.row)}>
      {drawAction(false)}
      {raised ? createPortal(drawAction(true), document.body) : null}
    </div>
  );
}
