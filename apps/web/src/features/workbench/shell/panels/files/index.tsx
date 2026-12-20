import { lazy } from "react";
import { FolderOpen } from "lucide-react";

import type { PanelModule } from "../panel-module";

/** Data keeps the existing panel key for persisted layouts and shortcuts. */
export const filesPanel: PanelModule = {
  titleKey: "panel.files",
  icon: FolderOpen,
  Body: lazy(() =>
    import("./FilesPanel").then(({ FilesPanel }) => ({ default: FilesPanel })),
  ),
  // The upload ring: files are on their way into the Library.
  badge: ({ uploading }) => (uploading ? { kind: "ring" } : null),
};
