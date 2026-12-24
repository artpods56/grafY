"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  CircleHelp,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { BrandIcon, BrandWordmark } from "@/components/brand";
import { workspaceFeedbackReportsPath } from "@/features/workbench/routes";
import { useResizeGesture } from "@/hooks/use-resize-gesture";
import { useMyWorkspaceInvitations, useOperatorStatus } from "@/hooks/use-api";
import type { Session, Workspace } from "@/lib/api";
import { t } from "@/lib/i18n";

import { AccountMenu } from "./AccountMenu";
import { HelpMenu } from "./HelpMenu";
import {
  withSettingsParam,
  workspaceProjectsPath,
  type SettingsSectionId,
} from "./settings-overlay/settings-sections";
import { railStyles as s } from "./workspace-rail.stylex";
import {
  resolveSelectedWorkspace,
  sessionDisplayName,
  sessionInitials,
} from "./workspace-context";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

const RAIL_COLLAPSED_KEY = "grafy-workspace-rail-collapsed";
const RAIL_EXPANDED_WIDTH = 220;
const RAIL_COLLAPSED_WIDTH = 64;
const RAIL_COLLAPSE_THRESHOLD = 140;
const RAIL_DOUBLE_CLICK_MS = 400;
const RAIL_DESKTOP_QUERY = "(min-width: 861px)";

const railCollapsedListeners = new Set<() => void>();

function subscribeRailCollapsed(listener: () => void): () => void {
  railCollapsedListeners.add(listener);
  return () => railCollapsedListeners.delete(listener);
}

function readRailCollapsed(): boolean {
  try {
    return window.localStorage.getItem(RAIL_COLLAPSED_KEY) === "1";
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

/** The stored 220/64 choice, mirrored on `<html data-rail-collapsed>` for the CSS width. */
function useRailCollapsed(): [boolean, (next: boolean) => void] {
  const collapsed = React.useSyncExternalStore(
    subscribeRailCollapsed,
    readRailCollapsed,
    () => false,
  );
  React.useLayoutEffect(() => {
    document.documentElement.dataset.railCollapsed = readRailCollapsed()
      ? "true"
      : "false";
  }, [collapsed]);
  return [collapsed, writeRailCollapsed];
}

/** The resize handle: a click toggles 220/64, a drag previews and snaps. */
function useRailResize(
  collapsed: boolean,
  setCollapsed: (next: boolean) => void,
) {
  const [previewCollapsed, setPreviewCollapsed] = React.useState<
    boolean | null
  >(null);
  const start = useResizeGesture();
  const pendingToggle = React.useRef<number | null>(null);
  const cancelToggle = React.useCallback(() => {
    if (pendingToggle.current === null) return;
    window.clearTimeout(pendingToggle.current);
    pendingToggle.current = null;
  }, []);
  React.useLayoutEffect(() => cancelToggle, [cancelToggle]);
  function commit(next: boolean) {
    cancelToggle();
    setCollapsed(next);
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!window.matchMedia(RAIL_DESKTOP_QUERY).matches) return;
    start(event, () => {
      const secondClick = pendingToggle.current !== null;
      cancelToggle();
      const startWidth = collapsed ? RAIL_COLLAPSED_WIDTH : RAIL_EXPANDED_WIDTH;
      const startX = event.clientX;
      let moved = false;
      function widthAt(x: number) {
        const delta = x - startX;
        if (Math.abs(delta) >= 4) moved = true;
        return Math.min(
          RAIL_EXPANDED_WIDTH,
          Math.max(RAIL_COLLAPSED_WIDTH, startWidth + delta),
        );
      }
      setPreviewCollapsed(collapsed);
      setRailWidthOverride(startWidth);
      return {
        preview(e) {
          const width = widthAt(e.clientX);
          if (!moved) return;
          setRailWidthOverride(width);
          setPreviewCollapsed(width < RAIL_COLLAPSE_THRESHOLD);
        },
        finish(release) {
          setPreviewCollapsed(null);
          clearRailWidthOverride();
          if (!release) return;
          const width = widthAt(release.clientX);
          if (moved) commit(width < RAIL_COLLAPSE_THRESHOLD);
          else if (secondClick) commit(false);
          else {
            // Moving the handle on the first release sends the second press to the page.
            pendingToggle.current = window.setTimeout(
              () => commit(!collapsed),
              RAIL_DOUBLE_CLICK_MS,
            );
          }
        },
      };
    });
  };
  return { previewCollapsed, handlers: { onPointerDown }, commit };
}

/**
 * The Workspace rail (W1), on Workspace pages above compact (≥ 721px wide and > 500px tall): the grafy Y (Projects),
 * the Workspace switcher, Projects, a spacer, Help, Settings with the
 * invitations badge, and the account row.
 *
 * Every prop beyond the core four is optional (L5): `/workspaces` mounts it
 * outside `WorkspaceLayout`, where no Settings overlay is hosted, so ⚙ there
 * is a link to the Projects page with Settings open.
 */
export function WorkspaceRail({
  workspaces,
  activeSlug,
  session,
  onLogout,
  onOpenSettings,
  onShortcuts,
}: {
  workspaces: readonly Workspace[];
  activeSlug?: string;
  session: Session;
  onLogout: () => Promise<void>;
  /** Opens the Settings overlay; absent where the page hosts none. */
  onOpenSettings?: (section: SettingsSectionId) => void;
  /** Opens the keyboard shortcuts, where the page has them. */
  onShortcuts?: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const [collapsed, writeCollapsed] = useRailCollapsed();
  const {
    previewCollapsed,
    handlers,
    commit: setCollapsed,
  } = useRailResize(collapsed, writeCollapsed);
  const { data: invitations } = useMyWorkspaceInvitations(session.user_id);
  const { data: operatorStatus } = useOperatorStatus(session.user_id);
  const selected = resolveSelectedWorkspace(workspaces, activeSlug);
  // The feedback reports inbox lives in the Workspace frame; with no active
  // workspace resolved, fall back to the usual (personal) one, then to the
  // workspace list. The old `/admin/feedback` redirect page is gone.
  const feedbackWorkspace =
    selected ?? resolveSelectedWorkspace(workspaces, undefined);
  const projectsHref = selected ? workspaceProjectsPath(selected.slug) : "/";
  const settingsHref = selected
    ? withSettingsParam(projectsHref, "general")
    : null;
  const openSettings = (section: SettingsSectionId) => {
    if (onOpenSettings) {
      onOpenSettings(section);
      return;
    }
    if (selected) {
      router.push(
        withSettingsParam(workspaceProjectsPath(selected.slug), section),
      );
    }
  };

  const visuallyCollapsed = previewCollapsed ?? collapsed;
  const resizing = previewCollapsed !== null;
  const invitationCount = invitations?.length ?? 0;
  const projectsActive =
    pathname === projectsHref || pathname === `${projectsHref}/`;
  const displayName = sessionDisplayName(session);
  const email = session.email?.trim() || null;
  const copy = (...extra: stylex.StyleXStyles[]) =>
    stylex.props(s.copy, visuallyCollapsed && s.copyHidden, ...extra);
  const item = (active = false) =>
    stylex.props(
      s.item,
      visuallyCollapsed && s.itemCollapsed,
      active && s.itemActive,
    );
  const settingsLabel =
    invitationCount > 0
      ? t("settings.withInvitations", {
          invitations: t("settings.invitations.count", {
            count: invitationCount,
          }),
        })
      : t("settings.open");
  const badge =
    invitationCount > 0 ? (
      <span
        aria-hidden="true"
        {...stylex.props(s.badge, visuallyCollapsed && s.badgeDot)}
      >
        {invitationCount}
      </span>
    ) : null;

  return (
    <aside
      aria-label={t("workspace.rail.label")}
      {...stylex.props(
        s.rail,
        s.railMedium,
        visuallyCollapsed && s.railCompact,
        resizing && s.railNoTransition,
      )}
    >
      <div {...stylex.props(s.header, visuallyCollapsed && s.headerCollapsed)}>
        <Link
          href={projectsHref}
          aria-label={t("projects.title")}
          {...stylex.props(s.brand)}
        >
          <BrandWordmark
            height={22}
            className={
              stylex.props(s.wordmark, visuallyCollapsed && s.wordmarkHidden)
                .className
            }
          />
          <BrandIcon
            size={24}
            alt=""
            className={
              stylex.props(s.brandIcon, visuallyCollapsed && s.brandIconShown)
                .className
            }
          />
        </Link>
        <button
          type="button"
          aria-label={
            collapsed
              ? t("workspace.rail.expand")
              : t("workspace.rail.collapse")
          }
          aria-expanded={!collapsed}
          title={
            collapsed
              ? t("workspace.rail.expand")
              : t("workspace.rail.collapse")
          }
          onClick={() => {
            clearRailWidthOverride();
            setCollapsed(!collapsed);
          }}
          {...stylex.props(s.collapseToggle)}
        >
          {visuallyCollapsed ? (
            <PanelLeftOpen size={15} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={15} aria-hidden="true" />
          )}
        </button>
      </div>

      <WorkspaceSwitcher
        workspaces={workspaces}
        selected={selected}
        collapsed={visuallyCollapsed}
        onOpenSettings={openSettings}
        side={visuallyCollapsed ? "right" : "bottom"}
      />

      <nav
        aria-label={t("workspace.rail.destinations")}
        {...stylex.props(s.nav)}
      >
        <Link
          href={projectsHref}
          aria-current={projectsActive ? "page" : undefined}
          title={t("projects.title")}
          {...item(projectsActive)}
        >
          <LayoutGrid aria-hidden="true" {...stylex.props(s.icon)} />
          <span {...copy()}>{t("projects.title")}</span>
        </Link>
      </nav>

      <div {...stylex.props(s.spacer)} />

      <HelpMenu
        side="right"
        onShortcuts={onShortcuts}
        onOpenReports={
          operatorStatus?.is_operator
            ? () =>
                router.push(
                  feedbackWorkspace
                    ? workspaceFeedbackReportsPath(feedbackWorkspace.slug)
                    : "/workspaces",
                )
            : undefined
        }
        trigger={
          <button type="button" title={t("help.title")} {...item()}>
            <CircleHelp aria-hidden="true" {...stylex.props(s.icon)} />
            <span {...copy()}>{t("help.title")}</span>
          </button>
        }
      />

      {onOpenSettings || !settingsHref ? (
        <button
          type="button"
          aria-label={settingsLabel}
          title={t("settings.open")}
          disabled={!selected}
          onClick={() => openSettings("general")}
          {...item()}
        >
          <Settings aria-hidden="true" {...stylex.props(s.icon)} />
          <span {...copy()}>{t("settings.open")}</span>
          {badge}
        </button>
      ) : (
        <Link
          href={settingsHref}
          aria-label={settingsLabel}
          title={t("settings.open")}
          {...item()}
        >
          <Settings aria-hidden="true" {...stylex.props(s.icon)} />
          <span {...copy()}>{t("settings.open")}</span>
          {badge}
        </Link>
      )}

      <div {...stylex.props(s.footer)}>
        <AccountMenu
          name={displayName}
          email={email}
          onLogout={() => void onLogout()}
          side="right"
          align="end"
          trigger={
            <button
              type="button"
              title={displayName}
              aria-label={t("account.menu")}
              {...stylex.props(s.account)}
            >
              <span aria-hidden="true" {...stylex.props(s.avatar)}>
                {sessionInitials(session)}
              </span>
              <span
                {...stylex.props(
                  s.accountCopy,
                  visuallyCollapsed && s.copyHidden,
                )}
              >
                <span {...stylex.props(s.accountName)}>{displayName}</span>
                {email ? (
                  <span {...stylex.props(s.accountEmail)}>{email}</span>
                ) : null}
              </span>
            </button>
          }
        />
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t("workspace.rail.resize")}
        aria-valuemin={RAIL_COLLAPSED_WIDTH}
        aria-valuemax={RAIL_EXPANDED_WIDTH}
        aria-valuenow={collapsed ? RAIL_COLLAPSED_WIDTH : RAIL_EXPANDED_WIDTH}
        title={t("workspace.rail.resizeHint")}
        tabIndex={0}
        onKeyDown={(event) => {
          if (resizing || event.altKey || event.ctrlKey || event.metaKey)
            return;
          switch (event.key) {
            case "ArrowLeft":
            case "Home":
              setCollapsed(true);
              break;
            case "ArrowRight":
            case "End":
              setCollapsed(false);
              break;
            case "Enter":
              setCollapsed(!collapsed);
              break;
            default:
              return;
          }
          event.preventDefault();
          event.stopPropagation();
        }}
        {...handlers}
        {...stylex.props(s.resize, resizing && s.resizeActive)}
      />
    </aside>
  );
}
