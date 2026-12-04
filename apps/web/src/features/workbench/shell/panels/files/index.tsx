import { FolderOpen } from "lucide-react";

import { LibraryPanel } from "../../../artifacts/side-panel/LibraryPanel";
import type { PanelContext, PanelModule } from "../panel-module";

/** Files (§4 F7). Until slice 12a it hosts the Workspace Library. */
function FilesBody({ workspaceId, onOpenInstance, canSave }: PanelContext) {
  return (
    <LibraryPanel
      workspaceId={workspaceId}
      onOpenInstance={onOpenInstance}
      // Saving an output and changing the Library are the same capability.
      canEdit={canSave}
    />
  );
}

export const filesPanel: PanelModule = {
  titleKey: "panel.files",
  icon: FolderOpen,
  Body: FilesBody,
};
