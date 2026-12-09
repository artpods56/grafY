"use client";

import * as stylex from "@stylexjs/stylex";
import { useRouter } from "next/navigation";

import { ActivityBar } from "@/features/workbench/shell/activity-bar/ActivityBar";
import { workspaceFeedbackReportsPath } from "@/features/workbench/routes";
import { useMyWorkspaceInvitations, useOperatorStatus } from "@/hooks/use-api";
import type { Session } from "@/lib/api";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { layers } from "@/lib/stylex/layers.stylex";

import type { SettingsSectionId } from "./settings-overlay/settings-sections";
import {
  sessionDisplayName,
  sessionInitials,
  useWorkspaceContext,
} from "./workspace-context";

const s = stylex.create({
  // The Project frame's activity bar, in the same place: under the bar, down
  // the start edge. Compact has the tab bar along the bottom instead.
  region: {
    position: "fixed",
    zIndex: layers.frame,
    top: "var(--grafy-project-bar-height)",
    bottom: 0,
    insetInlineStart: 0,
    width: "var(--grafy-rail-width)",
    display: { default: "block", [breakpoints.compact]: "none" },
  },
});

/**
 * The Workspace pages' activity bar (W1): the Project frame's own bar with no
 * panels, so Help, Settings and the account sit where they do in a Project.
 * The grafy Y in the bar leads back to Projects.
 */
export function WorkspaceActivityBar({
  session,
  onLogout,
  onOpenSettings,
}: {
  session: Session;
  onLogout: () => Promise<void>;
  onOpenSettings: (section: SettingsSectionId) => void;
}) {
  const router = useRouter();
  const { workspace } = useWorkspaceContext();
  const { data: invitations } = useMyWorkspaceInvitations(session.user_id);
  const { data: operatorStatus } = useOperatorStatus(session.user_id);
  return (
    <div {...stylex.props(s.region)}>
      <ActivityBar
        views={[]}
        open={false}
        view="files"
        onToggleView={() => {}}
        badgeState={{ running: false }}
        onOpenReports={
          operatorStatus?.is_operator
            ? () => router.push(workspaceFeedbackReportsPath(workspace.slug))
            : undefined
        }
        onOpenSettings={() => onOpenSettings("general")}
        invitationCount={invitations?.length ?? 0}
        account={{
          name: sessionDisplayName(session),
          email: session.email?.trim() || null,
          initials: sessionInitials(session),
          onLogout: () => void onLogout(),
        }}
      />
    </div>
  );
}
