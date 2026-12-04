import type * as React from "react";
import type { LucideIcon } from "lucide-react";

import type { NodeRegistry } from "@/lib/api";
import type { MessageKey } from "@/lib/i18n";

/** What every panel body is handed by the panel host. */
export interface PanelContext {
  readonly workspaceId: string;
  /** Null on the unsaved draft (`/projects/new`). */
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly nodeTitles: Readonly<Record<string, string>>;
  readonly registry: NodeRegistry | null;
  /** Saving to the Library and changing it are one capability. */
  readonly canSave: boolean;
  /** Bumped when a stored output may have changed, so a list reads again. */
  readonly refreshToken: number;
  /** Jump to the Graph a Library item came from. */
  readonly onOpenInstance: (
    graphId: string,
    resultFingerprint: string | null,
  ) => void;
}

/** The facts a badge is read from (§4 F5). Later slices add their own. */
export interface PanelBadgeState {
  /** A Run is active in this Project. */
  readonly running: boolean;
}

/** A badge on an activity-bar item: a working ring, or a count. */
export type PanelBadge =
  | { readonly kind: "ring" }
  | { readonly kind: "count"; readonly count: number };

/**
 * One panel view. Each lives in its own folder (`files/`, `steps/`, `runs/`),
 * so a slice that rebuilds a panel changes only that folder's `index.tsx`, and
 * the activity bar reads its badge from here instead of being edited.
 */
export interface PanelModule {
  readonly titleKey: MessageKey;
  readonly icon: LucideIcon;
  readonly Body: React.ComponentType<PanelContext>;
  readonly badge?: (state: PanelBadgeState) => PanelBadge | null;
}
