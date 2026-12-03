"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover } from "@base-ui/react/popover";
import {
  ChevronDown,
  ChevronsUpDown,
  Download,
  FolderTree,
  Inbox,
  Layers,
  LoaderCircle,
  LogOut,
  Mail,
  Menu as MenuIcon,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Save,
  Settings,
  Sun,
  Users,
  Workflow,
  X,
} from "lucide-react";
import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useSWRConfig } from "swr";

import { BrandIcon, BrandWordmark } from "@/components/brand";
import { type ThemePreference, useTheme } from "@/components/theme";
import { ThresholdStatus } from "@/components/threshold-status";
import { Button, IconButton } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import { Notice, type NoticeTone } from "@/components/ui/notice";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuthSession } from "@/features/auth/AuthSessionBoundary";
import { useFeedbackWorkspace } from "@/features/feedback/FeedbackProvider";
import { useWorkbenchChrome } from "@/features/workbench/shell/WorkbenchChromeContext";
import { SIDE_PANEL_ELEMENT_ID } from "@/features/workbench/artifacts/side-panel/workbench-side-panel-state";
import {
  NEW_PROJECT_ROUTE_ID,
  workbenchProjectPath,
} from "@/features/workbench/routes";
import {
  useProjectSummaryRefresh,
  useMyWorkspaceInvitations,
  useOperatorStatus,
  useWorkspaceProjects,
  useWorkspaces,
} from "@/hooks/use-api";
import { useMediaQuery } from "@/hooks/use-media-query";
import {
  acceptWorkspaceInvitation,
  declineWorkspaceInvitation,
  type SavedGraphSummary,
  type Session,
  type Workspace,
  type WorkspaceRole,
} from "@/lib/api";
import {
  deleteProjectRemote,
  exportProjectRemote,
  renameProjectRemote,
} from "./graph-actions";
import { GraphRowMenu, promptGraphRename } from "./GraphRowMenu";
import { RailFeedbackButton } from "./RailFeedbackButton";
import { sortGraphsByRecency } from "./WorkspaceGraphPanel";
import { graphRowMarker, railStyles } from "./workspace-rail.stylex";

export interface WorkspaceContextValue {
  workspace: Workspace;
  workspaces: readonly Workspace[];
  refreshWorkspaces: () => Promise<readonly Workspace[] | undefined>;
}

export type WorkspaceRouteAccessState = "available" | "missing" | "revoked";

const RAIL_COLLAPSED_KEY = "grafy-workspace-rail-collapsed";
const RAIL_EXPANDED_WIDTH = 220;
const RAIL_COLLAPSED_WIDTH = 64;
const RAIL_COLLAPSE_THRESHOLD = 140;
const RAIL_DESKTOP_QUERY = "(min-width: 861px)";
const RAIL_MOBILE_QUERY = "(max-width: 620px)";
const roleDescriptionsForInvitation: Record<WorkspaceRole, string> = {
  viewer: "View graphs, artifacts, history, and shared activity.",
  editor: "View, create, edit, and run graphs.",
  owner: "Full access, including member and workspace administration.",
};

const railCollapsedListeners = new Set<() => void>();

function subscribeRailCollapsed(listener: () => void): () => void {
  railCollapsedListeners.add(listener);
  return () => railCollapsedListeners.delete(listener);
}

function readRailCollapsed(): boolean {
  try {
    const stored = window.localStorage.getItem(RAIL_COLLAPSED_KEY);
    return stored === "1";
  } catch {
    return false;
  }
}

function writeRailCollapsed(next: boolean): void {
  try {
    window.localStorage.setItem(RAIL_COLLAPSED_KEY, next ? "1" : "0");
  } catch {
    // Ignore storage errors.
  }
  for (const listener of railCollapsedListeners) listener();
}

function clearRailWidthOverride(): void {
  const root = document.documentElement;
  root.style.removeProperty("--grafy-rail-width");
  root.classList.remove("grafy-rail-resizing");
  document.body.classList.remove("grafy-rail-resizing");
}

function setRailWidthOverride(width: number): void {
  const root = document.documentElement;
  root.style.setProperty("--grafy-rail-width", `${Math.round(width)}px`);
  root.classList.add("grafy-rail-resizing");
  document.body.classList.add("grafy-rail-resizing");
}

function useRailCollapsed(): [boolean, (next: boolean) => void] {
  const collapsed = React.useSyncExternalStore(
    subscribeRailCollapsed,
    readRailCollapsed,
    () => false,
  );

  React.useEffect(() => {
    document.documentElement.dataset.railCollapsed = collapsed
      ? "true"
      : "false";
  }, [collapsed]);

  const setCollapsed = React.useCallback((next: boolean) => {
    writeRailCollapsed(next);
  }, []);

  return [collapsed, setCollapsed];
}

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

const RAIL_RECENT_GRAPH_LIMIT = 6;

/**
 * The Project last open in each Workspace, by Workspace id, so Settings can lead
 * back to it. Held in memory only: a reload forgets it.
 */
export const lastOpenProjectIds = new Map<string, string>();

/** A rail message: the tone says which way the operation went. */
type RailMessage = { text: string; tone: NoticeTone };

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

/** User-facing save/share location label. */
export function workspaceDisplayName(
  workspace: Pick<Workspace, "name" | "kind">,
): string {
  if (workspace.kind === "personal") return "My projects";
  return workspace.name;
}

/** Label shown in the rail's workspace switcher; defaults to "Personal". */
export function workspaceSelectorLabel(
  workspace: Pick<Workspace, "kind" | "name"> | undefined,
): string {
  if (!workspace || workspace.kind === "personal") return "Personal";
  return workspace.name;
}

/** Compact route context shown beside the brand in the mobile header. */
export function workspaceMobileContextLabel(
  pathname: string,
  workspace: Pick<Workspace, "kind" | "name"> | undefined,
): string {
  if (pathname === "/" || pathname === "/graphs" || pathname === "/projects")
    return "Projects";
  if (/^\/workspaces\/[^/]+\/settings\/?$/.test(pathname)) return "Settings";
  if (pathname === "/workspaces" || /^\/workspaces\/[^/]+\/?$/.test(pathname)) {
    return "Teams & access";
  }
  if (/^\/workspaces\/[^/]+\/projects(?:\/|$)/.test(pathname)) {
    return workspaceSelectorLabel(workspace);
  }
  return "Projects";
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
  const named = session.display_name?.trim();
  if (named) {
    const parts = named.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
    }
    return named.slice(0, 2).toUpperCase();
  }
  const email = session.email?.trim();
  if (email) return email.slice(0, 2).toUpperCase();
  return session.user_id.slice(0, 2).toUpperCase();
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

export function WorkspaceRail({
  workspaces,
  activeSlug,
  session,
  onLogout,
  onBrandClick,
  onNewGraph,
}: {
  workspaces: readonly Workspace[];
  activeSlug?: string;
  session: Session;
  onLogout: () => Promise<void>;
  /** Optional graph-browser behavior when creation may require a location choice. */
  onNewGraph?: () => void;
  /** Optional same-page behavior for the brand button. */
  onBrandClick?: () => void;
}) {
  const router = useRouter();
  const { mutate: mutateCache } = useSWRConfig();
  const pathname = usePathname() ?? "";
  const { cycleTheme, preference, setPreference } = useTheme();
  const [collapsed, setCollapsed] = useRailCollapsed();
  const thisProjectHeadingId = React.useId();
  const workspaceNameId = React.useId();
  const mobileViewport = useMediaQuery(RAIL_MOBILE_QUERY);
  const [accountMenuPath, setAccountMenuPath] = React.useState<string | null>(
    null,
  );
  const [mobileNavigationPath, setMobileNavigationPath] = React.useState<
    string | null
  >(null);
  const [workspaceMenuPath, setWorkspaceMenuPath] = React.useState<
    string | null
  >(null);
  const [graphActionBusyId, setGraphActionBusyId] = React.useState<
    string | null
  >(null);
  const [previewCollapsed, setPreviewCollapsed] = React.useState<
    boolean | null
  >(null);
  const {
    data: workspaceInvitations,
    error: invitationError,
    mutate: mutateInvitations,
  } = useMyWorkspaceInvitations(session.user_id);
  const { data: operatorStatus } = useOperatorStatus(session.user_id);
  const [invitationDialogOpen, setInvitationDialogOpen] = React.useState(false);
  const [invitationBusyId, setInvitationBusyId] = React.useState<string | null>(
    null,
  );
  const [invitationMessage, setInvitationMessage] =
    React.useState<RailMessage | null>(null);
  const mobileMenuButtonRef = React.useRef<HTMLButtonElement>(null);
  const mobileRailRef = React.useRef<HTMLElement>(null);
  const chrome = useWorkbenchChrome();
  const dragRef = React.useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    moved: boolean;
  } | null>(null);

  const accountMenuOpen = accountMenuPath === pathname;
  const workspaceMenuOpen = workspaceMenuPath === pathname;
  const mobileOpen = mobileNavigationPath === pathname;

  const clearOverlayState = React.useCallback(() => {
    setAccountMenuPath(null);
    setWorkspaceMenuPath(null);
    setMobileNavigationPath(null);
  }, []);

  React.useEffect(() => {
    // Visibility is already scoped to pathname; this clears obsolete tokens so
    // Back/Forward cannot make them current again.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    clearOverlayState();
  }, [clearOverlayState, pathname]);

  const closeMobileNavigation = React.useCallback(
    (restoreFocus = false) => {
      clearOverlayState();
      if (!restoreFocus) return;
      window.requestAnimationFrame(() => mobileMenuButtonRef.current?.focus());
    },
    [clearOverlayState],
  );

  const selectedWorkspace = resolveSelectedWorkspace(workspaces, activeSlug);
  const activeWorkspace = activeSlug
    ? workspaces.find((candidate) => candidate.slug === activeSlug)
    : undefined;
  useFeedbackWorkspace(activeWorkspace?.id ?? null);

  const goGraphs = () => {
    closeMobileNavigation(true);
    if (!selectedWorkspace) {
      router.push("/workspaces");
      return;
    }
    router.push(
      `/workspaces/${encodeURIComponent(selectedWorkspace.slug)}/projects`,
    );
  };

  const activateBrand = () => {
    if (onBrandClick) {
      closeMobileNavigation(true);
      onBrandClick();
    } else {
      goGraphs();
    }
  };

  const onChangeWorkspace = (slug: string) => {
    if (slug === selectedWorkspace?.slug) return;
    closeMobileNavigation(true);
    const suffix = /^\/workspaces\/[^/]+\/settings\/?$/.test(pathname)
      ? "/settings"
      : "/projects";
    router.push(`/workspaces/${encodeURIComponent(slug)}${suffix}`);
  };

  const acceptInvitation = async (invitationId: string) => {
    setInvitationBusyId(invitationId);
    setInvitationMessage(null);
    try {
      const acceptedWorkspace = await acceptWorkspaceInvitation(invitationId);
      await mutateInvitations();
      await mutateCache(["workspaces", session.user_id]);
      setInvitationDialogOpen(false);
      router.push(`/workspaces/${encodeURIComponent(acceptedWorkspace.slug)}`);
    } catch {
      setInvitationMessage({
        text: "The invitation could not be accepted. It may have expired or changed.",
        tone: "danger",
      });
    } finally {
      setInvitationBusyId(null);
    }
  };

  const declineInvitation = async (invitationId: string) => {
    setInvitationBusyId(invitationId);
    setInvitationMessage(null);
    try {
      await declineWorkspaceInvitation(invitationId);
      await mutateInvitations();
      setInvitationMessage({ text: "Invitation declined.", tone: "neutral" });
    } catch {
      setInvitationMessage({
        text: "The invitation could not be declined. It may have expired or changed.",
        tone: "danger",
      });
    } finally {
      setInvitationBusyId(null);
    }
  };

  const finishResize = React.useCallback(
    (clientX: number) => {
      const drag = dragRef.current;
      if (!drag) return;
      const nextWidth = Math.min(
        RAIL_EXPANDED_WIDTH,
        Math.max(
          RAIL_COLLAPSED_WIDTH,
          drag.startWidth + (clientX - drag.startX),
        ),
      );
      const wasClick = !drag.moved;
      const nextCollapsed = wasClick
        ? !collapsed
        : nextWidth < RAIL_COLLAPSE_THRESHOLD;
      dragRef.current = null;
      setPreviewCollapsed(null);
      setCollapsed(nextCollapsed);
      clearRailWidthOverride();
    },
    [collapsed, setCollapsed],
  );

  const onResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (!window.matchMedia(RAIL_DESKTOP_QUERY).matches) return;
    event.preventDefault();
    const startWidth = collapsed ? RAIL_COLLAPSED_WIDTH : RAIL_EXPANDED_WIDTH;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPreviewCollapsed(collapsed);
    setRailWidthOverride(startWidth);
  };

  const onResizePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.startX;
    if (!drag.moved && Math.abs(deltaX) >= 4) {
      drag.moved = true;
    }
    if (!drag.moved) return;
    const nextWidth = Math.min(
      RAIL_EXPANDED_WIDTH,
      Math.max(RAIL_COLLAPSED_WIDTH, drag.startWidth + deltaX),
    );
    setRailWidthOverride(nextWidth);
    setPreviewCollapsed(nextWidth < RAIL_COLLAPSE_THRESHOLD);
  };

  const onResizePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    finishResize(event.clientX);
  };

  React.useEffect(() => () => clearRailWidthOverride(), []);

  const previousMobileViewportRef = React.useRef(mobileViewport);
  React.useEffect(() => {
    const previousMobileViewport = previousMobileViewportRef.current;
    previousMobileViewportRef.current = mobileViewport;
    if (previousMobileViewport === mobileViewport) return;

    const focusWasInsideRail = mobileRailRef.current?.contains(
      document.activeElement,
    );
    setMobileNavigationPath(null);
    setAccountMenuPath(null);
    setWorkspaceMenuPath(null);
    if (!focusWasInsideRail) return;

    window.requestAnimationFrame(() => {
      if (mobileViewport) {
        mobileMenuButtonRef.current?.focus();
        return;
      }
      mobileRailRef.current
        ?.querySelector<HTMLElement>("[aria-label='Switch workspace']")
        ?.focus();
    });
  }, [mobileViewport]);

  React.useEffect(() => {
    if (!mobileViewport || !mobileOpen) return;
    const rail = mobileRailRef.current;
    if (!rail) return;
    const focusableSelectors = [
      "a[href]",
      "button:not([disabled])",
      "input:not([disabled])",
      "select:not([disabled])",
      "textarea:not([disabled])",
      "[tabindex]:not([tabindex='-1'])",
    ];
    const focusableSelector = focusableSelectors.join(",");
    const visibleFocusableElements = () =>
      [...rail.querySelectorAll<HTMLElement>(focusableSelector)].filter(
        (element) =>
          element.getAttribute("aria-hidden") !== "true" &&
          element.getClientRects().length > 0,
      );
    const focusFrame = window.requestAnimationFrame(() => {
      visibleFocusableElements()[0]?.focus();
    });
    const containFocus = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMobileNavigation(true);
        return;
      }
      if (event.key !== "Tab") return;
      const focusableElements = visibleFocusableElements();
      if (!focusableElements.length) return;
      const first = focusableElements[0]!;
      const last = focusableElements[focusableElements.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey) {
        if (
          active !== first &&
          focusableElements.includes(active as HTMLElement)
        ) {
          return;
        }
        event.preventDefault();
        last.focus();
        return;
      }
      if (
        active !== last &&
        focusableElements.includes(active as HTMLElement)
      ) {
        return;
      }
      event.preventDefault();
      first.focus();
    };
    document.addEventListener("keydown", containFocus);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("keydown", containFocus);
    };
  }, [closeMobileNavigation, mobileOpen, mobileViewport]);

  const displayName = sessionDisplayName(session);
  const initials = sessionInitials(session);
  const email = session.email?.trim() || null;
  const visuallyCollapsed = previewCollapsed ?? collapsed;
  // A drag on the resize handle is the only time the body carries
  // `grafy-rail-resizing`; the preview flag is non-null exactly then.
  const resizing = previewCollapsed !== null;
  const railIconClass = stylex.props(railStyles.railIcon).className;
  const mobileNavigationHidden = mobileViewport && !mobileOpen;
  const graphBrowserActive = Boolean(
    activeSlug &&
    (pathname === `/workspaces/${encodeURIComponent(activeSlug)}/projects` ||
      pathname === `/workspaces/${encodeURIComponent(activeSlug)}/projects/`),
  );
  const workspaceSettingsActive = Boolean(
    activeSlug &&
    pathname === `/workspaces/${encodeURIComponent(activeSlug)}/settings`,
  );
  const mobileContextLabel = workspaceMobileContextLabel(
    pathname,
    selectedWorkspace,
  );
  const activeGraphId = workspaceRouteGraphId(pathname);
  React.useEffect(() => {
    if (activeWorkspace && activeGraphId) {
      lastOpenProjectIds.set(activeWorkspace.id, activeGraphId);
    }
  }, [activeWorkspace, activeGraphId]);
  const { data: savedProjects } = useWorkspaceProjects(activeWorkspace?.id);
  const refreshGraphSummaries = useProjectSummaryRefresh();
  const recentGraphs = React.useMemo(
    () =>
      sortGraphsByRecency(savedProjects?.projects ?? []).slice(
        0,
        RAIL_RECENT_GRAPH_LIMIT,
      ),
    [savedProjects],
  );

  const renameGraph = React.useCallback(
    async (graph: SavedGraphSummary) => {
      if (!activeWorkspace) return;
      const next = promptGraphRename(graph.name);
      if (!next) return;
      setGraphActionBusyId(graph.id);
      try {
        if (chrome) {
          await chrome.renameGraph(graph, next);
        } else {
          await renameProjectRemote(activeWorkspace.id, graph, next);
        }
        void refreshGraphSummaries(activeWorkspace.id);
      } catch (error) {
        window.alert(
          error instanceof Error
            ? error.message
            : "The graph could not be renamed.",
        );
      } finally {
        setGraphActionBusyId(null);
      }
    },
    [activeWorkspace, chrome, refreshGraphSummaries],
  );

  const deleteGraph = React.useCallback(
    async (graph: SavedGraphSummary) => {
      if (!activeWorkspace) return;
      setGraphActionBusyId(graph.id);
      try {
        if (chrome) {
          await chrome.deleteGraph(graph);
        } else {
          const deleted = await deleteProjectRemote(activeWorkspace.id, graph);
          if (!deleted) return;
        }
        void refreshGraphSummaries(activeWorkspace.id);
      } catch (error) {
        window.alert(
          error instanceof Error
            ? error.message
            : "The graph could not be deleted.",
        );
      } finally {
        setGraphActionBusyId(null);
      }
    },
    [activeWorkspace, chrome, refreshGraphSummaries],
  );

  const exportProjectJson = React.useCallback(
    async (projectId: string, projectName: string) => {
      if (!activeWorkspace) return;
      setGraphActionBusyId(projectId);
      try {
        await exportProjectRemote(activeWorkspace.id, projectId, projectName);
      } catch (error) {
        window.alert(
          error instanceof Error
            ? error.message
            : "The project could not be exported.",
        );
      } finally {
        setGraphActionBusyId(null);
      }
    },
    [activeWorkspace],
  );

  return (
    <>
      <header className={stylex.props(railStyles.mobileNav).className}>
        <IconButton
          ref={mobileMenuButtonRef}
          type="button"
          label={mobileOpen ? "Close navigation" : "Open navigation"}
          variant="ghost"
          size="lg"
          xstyle={phoneTouch.square}
          aria-controls="grafy-primary-navigation"
          aria-expanded={mobileOpen}
          onClick={() => {
            if (mobileOpen) {
              closeMobileNavigation(true);
            } else {
              setAccountMenuPath(null);
              setMobileNavigationPath(pathname);
            }
          }}
        >
          {mobileOpen ? (
            <X size={20} aria-hidden="true" />
          ) : (
            <MenuIcon size={20} aria-hidden="true" />
          )}
        </IconButton>
        <button
          type="button"
          className={stylex.props(railStyles.mobileBrand).className}
          aria-label="Projects"
          onClick={activateBrand}
        >
          <BrandWordmark height={22} />
        </button>
        <span className={stylex.props(railStyles.mobileLocation).className}>
          {mobileContextLabel}
        </span>
      </header>

      <div
        className={
          stylex.props(
            railStyles.mobileBackdrop,
            mobileOpen && railStyles.mobileBackdropOpen,
          ).className
        }
        aria-hidden="true"
        onClick={() => closeMobileNavigation(true)}
      />

      <aside
        ref={mobileRailRef}
        id="grafy-primary-navigation"
        className={
          stylex.props(
            railStyles.rail,
            visuallyCollapsed && railStyles.railCollapsed,
            mobileOpen && railStyles.railMobileOpen,
            resizing && railStyles.railNoTransition,
          ).className
        }
        role={mobileViewport && mobileOpen ? "dialog" : undefined}
        aria-modal={mobileViewport && mobileOpen ? true : undefined}
        aria-hidden={mobileNavigationHidden ? true : undefined}
        inert={mobileNavigationHidden ? true : undefined}
        aria-label="Primary navigation"
      >
        <button
          type="button"
          className={
            stylex.props(railStyles.railItem, railStyles.mobileClose).className
          }
          onClick={() => closeMobileNavigation(true)}
        >
          <span
            className={
              stylex.props(
                railStyles.itemSpan,
                railStyles.mobileCloseSpan,
                visuallyCollapsed && railStyles.copyHidden,
              ).className
            }
          >
            Close navigation
          </span>
          <X size={18} aria-hidden="true" className={railIconClass} />
        </button>
        <div
          className={
            stylex.props(
              railStyles.railHeader,
              visuallyCollapsed && railStyles.railHeaderCollapsed,
            ).className
          }
        >
          <button
            type="button"
            className={
              stylex.props(
                railStyles.railBrand,
                visuallyCollapsed && railStyles.railBrandCollapsed,
              ).className
            }
            aria-label="Projects"
            onClick={activateBrand}
          >
            <BrandWordmark
              tone="light"
              className={stylex.props(railStyles.brandWordmark).className}
              height={22}
            />
            <BrandIcon
              tone="light"
              className={stylex.props(railStyles.brandIcon).className}
              size={26}
              alt=""
            />
          </button>
          <button
            type="button"
            className={stylex.props(railStyles.collapseToggle).className}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={() => {
              clearRailWidthOverride();
              setCollapsed(!collapsed);
            }}
          >
            {visuallyCollapsed ? (
              <PanelLeftOpen size={15} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={15} aria-hidden="true" />
            )}
          </button>
        </div>

        <nav
          className={stylex.props(railStyles.railNav).className}
          aria-label="Workspaces"
        >
          <p
            className={
              stylex.props(
                railStyles.sectionLabel,
                visuallyCollapsed && railStyles.copyHidden,
              ).className
            }
          >
            Workspace
          </p>
          <Menu
            open={workspaceMenuOpen}
            onOpenChange={(open) => {
              setWorkspaceMenuPath(open ? pathname : null);
            }}
          >
            <MenuTrigger
              className={
                stylex.props(
                  railStyles.workspaceTrigger,
                  visuallyCollapsed && railStyles.workspaceTriggerCollapsed,
                ).className
              }
              title={workspaceSelectorLabel(selectedWorkspace)}
              aria-label="Switch workspace"
              aria-describedby={workspaceNameId}
            >
              {selectedWorkspace?.kind === "personal" ? (
                <Workflow
                  size={15}
                  aria-hidden="true"
                  className={railIconClass}
                />
              ) : (
                <Users size={15} aria-hidden="true" className={railIconClass} />
              )}
              <span
                id={workspaceNameId}
                className={
                  stylex.props(
                    railStyles.workspaceName,
                    visuallyCollapsed && railStyles.copyHidden,
                  ).className
                }
              >
                {workspaceSelectorLabel(selectedWorkspace)}
              </span>
              <ChevronsUpDown
                size={12}
                aria-hidden="true"
                className={stylex.props(railStyles.workspaceChevron).className}
              />
            </MenuTrigger>
            <MenuContent
              side={visuallyCollapsed && !mobileViewport ? "right" : "bottom"}
              container={mobileViewport ? mobileRailRef : undefined}
              xstyle={railStyles.workspaceMenu}
            >
              <MenuRadioGroup
                value={selectedWorkspace?.slug ?? ""}
                onValueChange={onChangeWorkspace}
              >
                {workspaces.map((workspace) => (
                  <MenuRadioItem
                    key={workspace.id}
                    value={workspace.slug}
                    icon={
                      workspace.kind === "personal" ? (
                        <Workflow size={14} />
                      ) : (
                        <Users size={14} />
                      )
                    }
                    closeOnClick
                  >
                    {workspaceSelectorLabel(workspace)}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuContent>
          </Menu>
          <button
            type="button"
            className={stylex.props(railStyles.railItem).className}
            title="Workspace invitations"
            aria-label={`Workspace invitations${workspaceInvitations?.length ? `, ${workspaceInvitations.length} pending` : ""}`}
            onClick={() => {
              setInvitationMessage(null);
              setInvitationDialogOpen(true);
            }}
          >
            <Mail size={15} aria-hidden="true" className={railIconClass} />
            <span
              className={
                stylex.props(
                  railStyles.itemSpan,
                  visuallyCollapsed && railStyles.copyHidden,
                ).className
              }
            >
              Invitations
            </span>
            {workspaceInvitations?.length ? (
              <span className={stylex.props(railStyles.badge).className}>
                {workspaceInvitations.length}
              </span>
            ) : null}
          </button>
        </nav>

        <Dialog
          open={invitationDialogOpen}
          onOpenChange={setInvitationDialogOpen}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Workspace invitations</DialogTitle>
              <DialogDescription>
                Review invitations before joining a shared workspace.
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="grafy-dialog-stack">
              {invitationError ? (
                <Notice tone="danger">Invitations could not be loaded.</Notice>
              ) : null}
              {!workspaceInvitations ? (
                <p className="grafy-member-empty">Loading invitations…</p>
              ) : workspaceInvitations.length === 0 ? (
                <p className="grafy-member-empty">
                  You have no pending invitations.
                </p>
              ) : (
                <div className="grafy-member-list">
                  {workspaceInvitations.map((invitation) => (
                    <div
                      className="grafy-invitation-recipient"
                      key={invitation.id}
                    >
                      <div>
                        <strong>{invitation.workspace.name}</strong>
                        <span>
                          Invited by{" "}
                          {invitation.invited_by.display_name ??
                            invitation.invited_by.email ??
                            "a workspace owner"}{" "}
                          · {invitation.role} · expires{" "}
                          {new Date(invitation.expires_at).toLocaleDateString()}
                        </span>
                      </div>
                      <p>{roleDescriptionsForInvitation[invitation.role]}</p>
                      <div>
                        <Button
                          variant="secondary"
                          size="lg"
                          disabled={invitationBusyId === invitation.id}
                          onClick={() => void declineInvitation(invitation.id)}
                        >
                          Decline
                        </Button>
                        <Button
                          variant="primary"
                          size="lg"
                          disabled={invitationBusyId === invitation.id}
                          onClick={() => void acceptInvitation(invitation.id)}
                        >
                          Accept
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {invitationMessage ? (
                <Notice tone={invitationMessage.tone}>
                  {invitationMessage.text}
                </Notice>
              ) : null}
            </DialogBody>
          </DialogContent>
        </Dialog>

        <nav
          className={stylex.props(railStyles.railNav).className}
          aria-label="Projects"
        >
          <p
            className={
              stylex.props(
                railStyles.sectionLabel,
                visuallyCollapsed && railStyles.copyHidden,
              ).className
            }
          >
            Projects
          </p>
          <button
            type="button"
            className={
              stylex.props(
                railStyles.railItem,
                graphBrowserActive && railStyles.railItemActive,
              ).className
            }
            data-active={graphBrowserActive ? true : undefined}
            title="Browse all projects"
            onClick={goGraphs}
          >
            <Workflow size={15} aria-hidden="true" className={railIconClass} />
            <span
              className={
                stylex.props(
                  railStyles.itemSpan,
                  visuallyCollapsed && railStyles.copyHidden,
                ).className
              }
            >
              All projects
            </span>
          </button>
          {activeWorkspace || onNewGraph ? (
            <button
              type="button"
              className={stylex.props(railStyles.railItem).className}
              title="New project"
              onClick={() => {
                closeMobileNavigation(true);
                if (onNewGraph) {
                  onNewGraph();
                  return;
                }
                if (activeWorkspace) {
                  router.push(
                    workbenchProjectPath(
                      activeWorkspace.slug,
                      NEW_PROJECT_ROUTE_ID,
                    ),
                  );
                }
              }}
            >
              <Plus size={15} aria-hidden="true" className={railIconClass} />
              <span
                className={
                  stylex.props(
                    railStyles.itemSpan,
                    visuallyCollapsed && railStyles.copyHidden,
                  ).className
                }
              >
                New project
              </span>
            </button>
          ) : null}
          {activeWorkspace && chrome ? (
            <div
              role="group"
              aria-labelledby={thisProjectHeadingId}
              className={stylex.props(railStyles.thisProjectGroup).className}
            >
              <p
                id={thisProjectHeadingId}
                className={
                  stylex.props(
                    railStyles.sectionLabel,
                    visuallyCollapsed && railStyles.copyHidden,
                  ).className
                }
              >
                This project
              </p>
              <button
                type="button"
                className={
                  stylex.props(
                    railStyles.railItem,
                    chrome.isDirty && railStyles.railItemActive,
                  ).className
                }
                data-active={chrome.isDirty ? true : undefined}
                title={
                  chrome.saving
                    ? "Saving graph…"
                    : chrome.isDirty || !chrome.activeGraphId
                      ? chrome.activeGraphId
                        ? "Graph changes are unsynchronized"
                        : "Save graph"
                      : "All changes are saved"
                }
                disabled={!chrome.canSave}
                onClick={() => void chrome.save()}
              >
                {chrome.saving ? (
                  <LoaderCircle
                    size={15}
                    aria-hidden="true"
                    className={stylex.props(railStyles.railSpin).className}
                  />
                ) : (
                  <Save
                    size={15}
                    aria-hidden="true"
                    className={railIconClass}
                  />
                )}
                <span
                  className={
                    stylex.props(
                      railStyles.itemSpan,
                      visuallyCollapsed && railStyles.copyHidden,
                    ).className
                  }
                >
                  {chrome.saving
                    ? "Saving…"
                    : chrome.isDirty || !chrome.activeGraphId
                      ? chrome.activeGraphId
                        ? "Unsynced"
                        : "Save"
                      : "Saved"}
                </span>
              </button>
              <button
                type="button"
                className={
                  stylex.props(
                    railStyles.railItem,
                    chrome.sidePanelOpen && railStyles.railItemActive,
                  ).className
                }
                data-active={chrome.sidePanelOpen ? true : undefined}
                title={chrome.sidePanelOpen ? "Hide library" : "Show library"}
                aria-expanded={chrome.sidePanelOpen}
                aria-controls={
                  chrome.sidePanelOpen ? SIDE_PANEL_ELEMENT_ID : undefined
                }
                data-side-panel-toggle=""
                onClick={() => {
                  // On a phone the navigation drawer gives way to the panel's own.
                  closeMobileNavigation(false);
                  chrome.toggleSidePanel();
                }}
              >
                <FolderTree
                  size={15}
                  aria-hidden="true"
                  className={railIconClass}
                />
                <span
                  className={
                    stylex.props(
                      railStyles.itemSpan,
                      visuallyCollapsed && railStyles.copyHidden,
                    ).className
                  }
                >
                  Library
                </span>
              </button>
              <button
                type="button"
                className={
                  stylex.props(
                    railStyles.railItem,
                    chrome.generatedPanelOpen && railStyles.railItemActive,
                  ).className
                }
                data-active={chrome.generatedPanelOpen ? true : undefined}
                aria-label="Results"
                title={
                  chrome.generatedPanelOpen
                    ? "Hide results"
                    : "Show results from this canvas"
                }
                aria-expanded={chrome.generatedPanelOpen}
                aria-controls={
                  chrome.generatedPanelOpen ? SIDE_PANEL_ELEMENT_ID : undefined
                }
                data-side-panel-toggle=""
                onClick={() => {
                  closeMobileNavigation(false);
                  chrome.toggleGeneratedPanel();
                }}
              >
                <Layers
                  size={15}
                  aria-hidden="true"
                  className={railIconClass}
                />
                <span
                  className={
                    stylex.props(
                      railStyles.itemSpan,
                      visuallyCollapsed && railStyles.copyHidden,
                    ).className
                  }
                >
                  Results
                </span>
              </button>
              <button
                type="button"
                className={stylex.props(railStyles.railItem).className}
                title={
                  chrome.activeGraphId
                    ? "Export this project as portable JSON"
                    : "Save the project before exporting"
                }
                disabled={
                  !chrome.activeGraphId ||
                  graphActionBusyId === chrome.activeGraphId
                }
                onClick={() => {
                  if (!chrome.activeGraphId) return;
                  closeMobileNavigation(false);
                  void exportProjectJson(
                    chrome.activeGraphId,
                    chrome.graphName,
                  );
                }}
              >
                <Download
                  size={15}
                  aria-hidden="true"
                  className={railIconClass}
                />
                <span
                  className={
                    stylex.props(
                      railStyles.itemSpan,
                      visuallyCollapsed && railStyles.copyHidden,
                    ).className
                  }
                >
                  Export JSON
                </span>
              </button>
            </div>
          ) : null}
        </nav>

        {activeWorkspace && !visuallyCollapsed && recentGraphs.length ? (
          <nav
            className={
              stylex.props(railStyles.railNav, railStyles.railNavOpen).className
            }
            aria-label="Recent projects"
          >
            <p
              className={
                stylex.props(
                  railStyles.sectionLabel,
                  visuallyCollapsed && railStyles.copyHidden,
                ).className
              }
            >
              Recent
            </p>
            <div className={stylex.props(railStyles.railItems).className}>
              {recentGraphs.map((graph) => (
                <div
                  key={graph.id}
                  className={
                    stylex.props(
                      railStyles.graphRow,
                      graphRowMarker,
                      activeGraphId === graph.id && railStyles.graphRowActive,
                    ).className
                  }
                  data-active={activeGraphId === graph.id ? true : undefined}
                >
                  <button
                    type="button"
                    className={
                      stylex.props(
                        railStyles.railItem,
                        railStyles.graphRowItem,
                        activeGraphId === graph.id &&
                          railStyles.graphRowItemActive,
                        railStyles.graphRowOpen,
                      ).className
                    }
                    title={graph.name}
                    aria-label={graph.name}
                    onClick={() => {
                      closeMobileNavigation(false);
                      router.push(
                        workbenchProjectPath(activeWorkspace.slug, graph.id),
                      );
                    }}
                  >
                    <span
                      className={
                        stylex.props(
                          railStyles.itemSpan,
                          visuallyCollapsed && railStyles.copyHidden,
                        ).className
                      }
                    >
                      {graph.name}
                    </span>
                  </button>
                  <GraphRowMenu
                    graph={graph}
                    busy={graphActionBusyId === graph.id}
                    onExport={(entry) =>
                      void exportProjectJson(entry.id, entry.name)
                    }
                    onRename={(entry) => void renameGraph(entry)}
                    onDelete={(entry) => void deleteGraph(entry)}
                  />
                </div>
              ))}
            </div>
          </nav>
        ) : null}

        <button
          type="button"
          className={
            stylex.props(
              railStyles.railItem,
              railStyles.railSettings,
              workspaceSettingsActive && railStyles.railItemActive,
            ).className
          }
          data-active={workspaceSettingsActive ? true : undefined}
          onClick={() => {
            closeMobileNavigation(true);
            if (selectedWorkspace) {
              router.push(
                `/workspaces/${encodeURIComponent(selectedWorkspace.slug)}/settings`,
              );
            }
          }}
          title="Settings"
          disabled={!selectedWorkspace}
        >
          <Settings size={15} aria-hidden="true" className={railIconClass} />
          <span
            className={
              stylex.props(
                railStyles.itemSpan,
                visuallyCollapsed && railStyles.copyHidden,
              ).className
            }
          >
            Settings
          </span>
        </button>

        <RailFeedbackButton
          collapsed={visuallyCollapsed}
          beforeStart={() => closeMobileNavigation(false)}
        />

        <div className={stylex.props(railStyles.railFooter).className}>
          <Popover.Root
            open={accountMenuOpen}
            onOpenChange={(open) => {
              setAccountMenuPath(open ? pathname : null);
            }}
          >
            <Popover.Trigger
              className={stylex.props(railStyles.railAccount).className}
              title={displayName}
              aria-label="Account menu"
            >
              <span
                className={stylex.props(railStyles.railAvatar).className}
                aria-hidden="true"
              >
                {initials}
              </span>
              <span
                className={
                  stylex.props(
                    railStyles.accountCopy,
                    visuallyCollapsed && railStyles.copyHidden,
                  ).className
                }
              >
                <span
                  className={stylex.props(railStyles.accountName).className}
                >
                  {displayName}
                </span>
                {email ? (
                  <span
                    className={`${stylex.props(railStyles.accountEmail).className} grafy-workspace-rail__account-email`}
                  >
                    {email}
                  </span>
                ) : null}
              </span>
            </Popover.Trigger>
            {/* `undefined`, not `null`: Base UI waits forever for an explicit null container. */}
            <Popover.Portal
              container={mobileViewport ? mobileRailRef : undefined}
            >
              <Popover.Positioner
                className={stylex.props(railStyles.accountPositioner).className}
                side="top"
                align="start"
                sideOffset={8}
              >
                <Popover.Popup
                  className={stylex.props(railStyles.accountMenu).className}
                  data-account-menu=""
                >
                  <div
                    className={
                      stylex.props(railStyles.accountThemeBlock).className
                    }
                  >
                    <span
                      className={
                        stylex.props(railStyles.accountThemeLabel).className
                      }
                    >
                      Theme
                    </span>
                    <SegmentedControl<ThemePreference>
                      aria-label="Theme"
                      size="sm"
                      value={preference}
                      options={[
                        {
                          value: "light",
                          label: (
                            <>
                              <Sun size={12} aria-hidden="true" />
                              Light
                            </>
                          ),
                        },
                        {
                          value: "dark",
                          label: (
                            <>
                              <Moon size={12} aria-hidden="true" />
                              Dark
                            </>
                          ),
                        },
                        {
                          value: "system",
                          label: (
                            <>
                              <Monitor size={12} aria-hidden="true" />
                              System
                            </>
                          ),
                        },
                      ]}
                      onValueChange={(next) => {
                        if (setPreference) {
                          setPreference(next);
                        } else {
                          cycleTheme();
                        }
                      }}
                    />
                  </div>
                  <div
                    className={
                      stylex.props(railStyles.accountMenuDivider).className
                    }
                    role="separator"
                  />
                  {operatorStatus?.is_operator ? (
                    <button
                      type="button"
                      className={
                        stylex.props(railStyles.accountMenuItem).className
                      }
                      onClick={() => {
                        setAccountMenuPath(null);
                        closeMobileNavigation(false);
                        router.push("/admin/feedback");
                      }}
                    >
                      <Inbox size={14} aria-hidden="true" />
                      Feedback reports
                    </button>
                  ) : null}
                  <details>
                    <summary
                      className={
                        stylex.props(railStyles.accountMenuItem).className
                      }
                    >
                      <ChevronDown size={14} aria-hidden="true" />
                      Add to Home Screen
                    </summary>
                    <p
                      className={
                        stylex.props(railStyles.accountInstallHelp).className
                      }
                    >
                      On iPhone or iPad, open Grafy in Safari. Tap{" "}
                      <strong>Share</strong>, then{" "}
                      <strong>Add to Home Screen</strong>. If you see{" "}
                      <strong>Open as Web App</strong>, turn it on. Tap{" "}
                      <strong>Add</strong>.
                    </p>
                  </details>
                  <button
                    type="button"
                    className={
                      stylex.props(railStyles.accountMenuItem).className
                    }
                    onClick={() => {
                      setAccountMenuPath(null);
                      void onLogout();
                    }}
                  >
                    <LogOut size={14} aria-hidden="true" />
                    Log out
                  </button>
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        </div>

        <div
          className={
            stylex.props(
              railStyles.railResize,
              resizing && railStyles.railResizeActive,
            ).className
          }
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuemin={RAIL_COLLAPSED_WIDTH}
          aria-valuemax={RAIL_EXPANDED_WIDTH}
          aria-valuenow={collapsed ? RAIL_COLLAPSED_WIDTH : RAIL_EXPANDED_WIDTH}
          title="Click to collapse or expand · drag to resize"
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={onResizePointerUp}
          onPointerCancel={onResizePointerUp}
        />
      </aside>
    </>
  );
}

function WorkspaceRouteStatus({
  title,
  detail,
  loading = false,
}: {
  title: string;
  detail: string;
  loading?: boolean;
}) {
  return (
    <ThresholdStatus
      title={title}
      detail={detail}
      loading={loading}
      action={
        loading ? undefined : <Link href="/graphs">Return to graphs</Link>
      }
    />
  );
}

export default function WorkspaceLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const { session, logout } = useAuthSession();
  const { data, error, mutate } = useWorkspaces(session.user_id);
  const [previouslyResolvedWorkspace, setPreviouslyResolvedWorkspace] =
    React.useState<Pick<Workspace, "slug" | "id"> | undefined>(undefined);

  const workspace = data?.find((candidate) => candidate.slug === workspaceSlug);
  if (
    workspace &&
    (previouslyResolvedWorkspace?.slug !== workspace.slug ||
      previouslyResolvedWorkspace.id !== workspace.id)
  ) {
    setPreviouslyResolvedWorkspace({ slug: workspace.slug, id: workspace.id });
  }
  const routeAccessState = workspaceRouteAccessState(
    workspaceSlug,
    workspace,
    previouslyResolvedWorkspace,
  );

  if (error) {
    return (
      <WorkspaceRouteStatus
        title="Graph location unavailable"
        detail="Grafy could not confirm access to this graph location."
      />
    );
  }
  if (!data) {
    return (
      <WorkspaceRouteStatus
        title="Loading graph location"
        detail="Checking your current access…"
        loading
      />
    );
  }

  if (!workspace) {
    return routeAccessState === "revoked" ? (
      <WorkspaceRouteStatus
        title="Graph location access removed"
        detail="Your access to this location is no longer available."
      />
    ) : (
      <WorkspaceRouteStatus
        title="Graph location not found"
        detail="This graph location is not available to your account."
      />
    );
  }

  return (
    <WorkspaceContext.Provider
      value={{
        workspace,
        workspaces: data,
        refreshWorkspaces: () => mutate(),
      }}
    >
      <div className={stylex.props(railStyles.frame).className}>
        <WorkspaceRail
          workspaces={data}
          activeSlug={workspace.slug}
          session={session}
          onLogout={logout}
        />
        <div className={stylex.props(railStyles.frameMain).className}>
          {children}
        </div>
      </div>
    </WorkspaceContext.Provider>
  );
}
