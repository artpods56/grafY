"use client";

import * as React from "react";
import { Inbox, Keyboard, MessageSquarePlus } from "lucide-react";

import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  type MenuContentProps,
} from "@/components/ui/menu";
import {
  FEEDBACK_SHORTCUT,
  useFeedback,
} from "@/features/feedback/FeedbackProvider";
import { t } from "@/lib/i18n";

/** A row a frame adds to Help, e.g. the Operator tools (Canvas lab, Layout settings…). */
export interface HelpMenuExtraItem {
  readonly id: string;
  readonly label: string;
  readonly icon: React.ReactNode;
  readonly onSelect: () => void;
}

/**
 * Help (§4 F5, §6.2 App): Keyboard shortcuts · Send feedback · Feedback reports
 * (Operators), then whatever the frame adds. The trigger is the caller's (an
 * activity-bar item now, the Workspace rail in 15a).
 */
export function HelpMenu({
  trigger,
  onShortcuts,
  onOpenReports,
  extraItems = [],
  side = "right",
  align = "end",
}: {
  trigger: React.ReactElement;
  onShortcuts?: () => void;
  /** Present for Operators: opens the feedback inbox. */
  onOpenReports?: () => void;
  extraItems?: readonly HelpMenuExtraItem[];
  side?: MenuContentProps["side"];
  align?: MenuContentProps["align"];
}) {
  const feedback = useFeedback();
  return (
    <Menu>
      <MenuTrigger render={trigger} />
      <MenuContent side={side} align={align} aria-label={t("help.title")}>
        {onShortcuts ? (
          <MenuItem
            icon={<Keyboard size={13} />}
            hint="?"
            onClick={onShortcuts}
          >
            {t("help.shortcuts")}
          </MenuItem>
        ) : null}
        {feedback ? (
          <MenuItem
            icon={<MessageSquarePlus size={13} />}
            hint={FEEDBACK_SHORTCUT}
            disabled={!feedback.canStart}
            onClick={() => feedback.start()}
          >
            {t("help.feedback")}
          </MenuItem>
        ) : null}
        {onOpenReports ? (
          <MenuItem icon={<Inbox size={13} />} onClick={onOpenReports}>
            {t("help.reports")}
          </MenuItem>
        ) : null}
        {extraItems.length > 0 ? <MenuSeparator /> : null}
        {extraItems.map((item) => (
          <MenuItem key={item.id} icon={item.icon} onClick={item.onSelect}>
            {item.label}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
