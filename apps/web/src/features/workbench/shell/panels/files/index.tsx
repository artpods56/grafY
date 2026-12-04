import { FolderOpen } from "lucide-react";

import type { PanelModule } from "../panel-module";

import { FilesPanel } from "./FilesPanel";

/** Files (§4 F7, §9.1): *In this project* and the Workspace Library. */
export const filesPanel: PanelModule = {
  titleKey: "panel.files",
  icon: FolderOpen,
  Body: FilesPanel,
  // The upload ring: files are on their way into the Library.
  badge: ({ uploading }) => (uploading ? { kind: "ring" } : null),
};
