"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import * as stylex from "@stylexjs/stylex";
import { MessageSquarePlus } from "lucide-react";

import {
  FEEDBACK_SHORTCUT,
  useFeedback,
} from "@/features/feedback/FeedbackProvider";
import { FEEDBACK_UI_ATTRIBUTE } from "@/features/feedback/element-description";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { railStyles } from "./workspace-rail.stylex";

const s = stylex.create({
  /** Sits under Settings at the rail row rhythm and tucks against the footer. */
  row: {
    flexShrink: 0,
    marginTop: "-6px",
    marginBottom: "-8px",
  },
  shortcut: {
    display: "block",
    fontFamily: "inherit",
    fontSize: tokens.fontSizeXs,
  },
  /** The rail's own colours, drawn where the slot is but above the backdrop. */
  raised: {
    position: "fixed",
    zIndex: 101,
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
 * While a modal is open the rail sits under the dialog backdrop and Base UI makes
 * it inert, so this keeps the action in its own slot and draws a copy of it there,
 * above the backdrop. The copy takes no focus order: `Alt+Shift+F` is the keyboard
 * way in, and the slot under the backdrop stays hidden so nothing double-paints.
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
  // The copy rides above the backdrop, and both copies go dark while the picker
  // or the report dialog owns the screen, so only one is ever painted.
  const raised = actionable && modalOpen ? position : undefined;
  const slotHidden = !actionable || raised !== undefined;
  const drawAction = (floating: boolean) => (
    <button
      type="button"
      {...{ [FEEDBACK_UI_ATTRIBUTE]: "" }}
      aria-label="Send feedback"
      aria-keyshortcuts={FEEDBACK_SHORTCUT}
      tabIndex={floating ? -1 : undefined}
      onPointerDown={(event) => {
        if (floating) event.preventDefault();
      }}
      title={`Send feedback (${FEEDBACK_SHORTCUT} to freeze the screen)`}
      {...stylex.props(railStyles.railItem, floating && s.raised)}
      style={
        floating ? position : { visibility: slotHidden ? "hidden" : undefined }
      }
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
        {!collapsed ? (
          <kbd {...stylex.props(s.shortcut)}>{FEEDBACK_SHORTCUT}</kbd>
        ) : null}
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
