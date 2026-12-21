"use client";

import * as React from "react";

import { NEW_PROJECT_ROUTE_ID } from "@/features/workbench/routes";
import type { Session, Workspace } from "@/lib/api";
import { t } from "@/lib/i18n";

/**
 * The Workspace route's context and the small pure helpers the Workspace frame
 * shares. They live apart from `WorkspaceLayout.tsx` so the pieces the layout
 * mounts (rail, header, Settings overlay) can read them without an import
 * cycle back through the layout. `WorkspaceLayout.tsx` re-exports them.
 */
export interface WorkspaceContextValue {
  workspace: Workspace;
  workspaces: readonly Workspace[];
  refreshWorkspaces: () => Promise<readonly Workspace[] | undefined>;
}

export type WorkspaceRouteAccessState = "available" | "missing" | "revoked";

export function workspaceCanManageMembers(workspace: Workspace): boolean {
  return workspace.capabilities.includes("manage_members");
}

/** Graph currently open in the workbench, or null on non-graph routes. */
export function workspaceRouteGraphId(pathname: string): string | null {
  const match = /\/projects\/([^/?#]+)/.exec(pathname);
  const graphId = match?.[1];
  if (!graphId || graphId === NEW_PROJECT_ROUTE_ID) return null;
  return decodeURIComponent(graphId);
}

/**
 * Whether `pathname` is inside a Project (`/workspaces/{slug}/projects/{id}`,
 * `/new` included). The Project brings its own frame — project bar and
 * activity bar — so the Workspace rail is not drawn there (ADR 0026).
 */
export function isProjectFrameRoute(pathname: string): boolean {
  return /^\/workspaces\/[^/]+\/projects\/[^/?#]+/.test(pathname);
}

export function workspaceRouteAccessState(
  workspaceSlug: string,
  workspace: Workspace | undefined,
  previouslyResolvedWorkspace: Pick<Workspace, "slug" | "id"> | undefined,
): WorkspaceRouteAccessState {
  if (workspace) return "available";
  return previouslyResolvedWorkspace?.slug === workspaceSlug
    ? "revoked"
    : "missing";
}

/**
 * The page crumb the Workspace frame's bar shows after the Workspace crumb
 * (the Projects page, the operator Feedback reports page). Project routes
 * draw their own bar (ADR 0026), and unknown pages show none.
 */
export function workspaceFramePageLabel(pathname: string): string | undefined {
  if (/^\/workspaces\/[^/]+\/projects\/?$/.test(pathname)) {
    return t("projects.title");
  }
  if (/^\/workspaces\/[^/]+\/admin\/feedback\/?$/.test(pathname)) {
    return t("help.reports");
  }
  return undefined;
}

/** User-facing save/share location label. */
export function workspaceDisplayName(
  workspace: Pick<Workspace, "name" | "kind">,
): string {
  if (workspace.kind === "personal") return "My projects";
  return workspace.name;
}

/** Label shown in the Workspace switcher and Settings title; "Personal" for the personal one. */
export function workspaceSelectorLabel(
  workspace: Pick<Workspace, "kind" | "name"> | undefined,
): string {
  if (!workspace || workspace.kind === "personal") return "Personal";
  return workspace.name;
}

/** The workspace the switcher should present, defaulting to the personal one. */
export function resolveSelectedWorkspace(
  workspaces: readonly Workspace[] | undefined,
  activeSlug: string | undefined,
): Workspace | undefined {
  if (activeSlug) {
    const active = workspaces?.find(
      (candidate) => candidate.slug === activeSlug,
    );
    if (active) return active;
  }
  return workspaces?.find((candidate) => candidate.kind === "personal");
}

export function sessionDisplayName(
  session: Pick<Session, "display_name" | "email" | "user_id">,
): string {
  const named = session.display_name?.trim();
  if (named) return named;
  const email = session.email?.trim();
  if (email) return email.split("@")[0] || email;
  return "User";
}

export function sessionInitials(
  session: Pick<Session, "display_name" | "email" | "user_id">,
): string {
  const name = session.display_name?.trim() || session.email?.trim();
  if (!name) return "U";
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const parts = name.split(/\s+/, 2);
  if (parts.length === 2) {
    return parts
      .map((part) => segments.segment(part).containing(0)?.segment)
      .join("")
      .toUpperCase();
  }
  return Array.from(segments.segment(name), (part) => part.segment)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

const WorkspaceContext = React.createContext<WorkspaceContextValue | null>(
  null,
);

export function useWorkspaceContext(): WorkspaceContextValue {
  const context = React.useContext(WorkspaceContext);
  if (!context)
    throw new Error(
      "useWorkspaceContext must be used inside a workspace route",
    );
  return context;
}

/**
 * The same value, for a surface that must render without a workspace route.
 * A sandbox exercises real node bodies with a stand-in workspace, and the
 * popover degrades instead of throwing. Product routes keep using
 * {@link useWorkspaceContext}, which still throws on a missing provider.
 */
export function useOptionalWorkspaceContext(): WorkspaceContextValue | null {
  return React.useContext(WorkspaceContext);
}

export function WorkspaceContextScope({
  value,
  children,
}: {
  value: WorkspaceContextValue;
  children: React.ReactNode;
}) {
  return (
    <WorkspaceContext.Provider value={value}>
      {children}
    </WorkspaceContext.Provider>
  );
}
