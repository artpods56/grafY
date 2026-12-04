import { ListTree } from "lucide-react";

import { GeneratedDrawer } from "../../../artifacts/GeneratedDrawer";
import { t } from "@/lib/i18n";
import type { PanelContext, PanelModule } from "../panel-module";
import { PanelMessage } from "../PanelMessage";

/** Steps (§4 F8). Until slice 11 it hosts the stored outputs, headed "Outputs". */
function StepsBody({
  workspaceId,
  projectId,
  graphId,
  nodeTitles,
  registry,
  canSave,
  refreshToken,
}: PanelContext) {
  if (projectId === null)
    return <PanelMessage>{t("steps.draft")}</PanelMessage>;
  return (
    <GeneratedDrawer
      workspaceId={workspaceId}
      projectId={projectId}
      graphId={graphId}
      nodeTitles={nodeTitles}
      registry={registry}
      canSave={canSave}
      refreshToken={refreshToken}
      heading={t("steps.outputs")}
    />
  );
}

export const stepsPanel: PanelModule = {
  titleKey: "panel.steps",
  icon: ListTree,
  Body: StepsBody,
};
