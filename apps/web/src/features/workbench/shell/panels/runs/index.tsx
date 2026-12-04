import { History } from "lucide-react";

import { ExecutionHistoryDrawer } from "../../../execution/ExecutionHistoryDrawer";
import { t } from "@/lib/i18n";
import type { PanelContext, PanelModule } from "../panel-module";
import { PanelMessage } from "../PanelMessage";

/** Runs (§4 F9). Until slice 08 it hosts the run list. */
function RunsBody({ workspaceId, projectId, graphId }: PanelContext) {
  if (projectId === null) return <PanelMessage>{t("runs.draft")}</PanelMessage>;
  return (
    <ExecutionHistoryDrawer
      key={projectId}
      workspaceId={workspaceId}
      projectId={projectId}
      graphId={graphId}
    />
  );
}

export const runsPanel: PanelModule = {
  titleKey: "panel.runs",
  icon: History,
  Body: RunsBody,
  badge: ({ running }) => (running ? { kind: "ring" } : null),
};
