"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { useWorkspaceContext } from "@/features/workspaces/WorkspaceLayout";

import { FeedbackInbox } from "./FeedbackInbox";
import { feedbackReportsStyles as s } from "./WorkspaceFeedbackReports.styles";

/**
 * The operator Feedback reports page, in the Workspace frame so the new shell,
 * the active Workspace and the Settings overlay stay around it. The inbox
 * itself is account-wide: the reports of every Workspace, not just this one.
 */
export function WorkspaceFeedbackReports() {
  const { workspace } = useWorkspaceContext();

  React.useEffect(() => {
    document.title = `Feedback reports — ${workspace.name}`;
  }, [workspace.name]);

  return (
    <div {...stylex.props(s.root)}>
      <div {...stylex.props(s.content)}>
        <header {...stylex.props(s.header)}>
          <h1 {...stylex.props(s.title)}>Feedback reports</h1>
          <span {...stylex.props(s.badge)}>Operators</span>
        </header>
        <FeedbackInbox />
      </div>
    </div>
  );
}
