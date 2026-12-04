"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  CircleHelp,
  LayoutGrid,
  Library,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { BrandIcon, BrandWordmark } from "@/components/brand";
import { workspaceLibraryPath } from "@/features/workbench/routes";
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
  React.useEffect(() => {
    document.documentElement.dataset.railCollapsed = collapsed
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
  const dragRef = React.useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    moved: boolean;
  } | null>(null);

  React.useEffect(() => () => clearRailWidthOverride(), []);

  const clamp = (width: number) =>
    Math.min(RAIL_EXPANDED_WIDTH, Math.max(RAIL_COLLAPSED_WIDTH, width));

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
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

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.startX;
    if (!drag.moved && Math.abs(deltaX) >= 4) drag.moved = true;
    if (!drag.moved) return;
    const nextWidth = clamp(drag.startWidth + deltaX);
    setRailWidthOverride(nextWidth);
    setPreviewCollapsed(nextWidth < RAIL_COLLAPSE_THRESHOLD);
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const nextWidth = clamp(drag.startWidth + (event.clientX - drag.startX));
    const nextCollapsed = drag.moved
      ? nextWidth < RAIL_COLLAPSE_THRESHOLD
      : !collapsed;
    dragRef.current = null;
    setPreviewCollapsed(null);
    setCollapsed(nextCollapsed);
    clearRailWidthOverride();
  };

  return {
    previewCollapsed,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
    },
  };
}

/**
 * The Workspace rail (W1), on Workspace pages above compact (≥ 721px wide and > 500px tall): ◆ grafy (Projects),
 * the Workspace switcher, Projects, a spacer, Help, Settings with the
 * invitations badge, and the account row, with Library under Projects.
 *
 * Every prop beyond the core four is optional (L5): `/workspaces` and
 * `/admin/feedback` mount it outside `WorkspaceLayout`, where no Settings
 * overlay is hosted, so ⚙ there is a link to the Projects page with Settings
 * open.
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
  const [collapsed, setCollapsed] = useRailCollapsed();
  const { previewCollapsed, handlers } = useRailResize(collapsed, setCollapsed);
  const { data: invitations } = useMyWorkspaceInvitations(session.user_id);
  const { data: operatorStatus } = useOperatorStatus(session.user_id);
  const selected = resolveSelectedWorkspace(workspaces, activeSlug);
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
  const libraryHref = selected ? workspaceLibraryPath(selected.slug) : null;
  const libraryActive =
    libraryHref !== null &&
    (pathname === libraryHref || pathname === `${libraryHref}/`);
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
        {libraryHref ? (
          <Link
            href={libraryHref}
            aria-current={libraryActive ? "page" : undefined}
            title={t("library.title")}
            {...item(libraryActive)}
          >
            <Library aria-hidden="true" {...stylex.props(s.icon)} />
            <span {...copy()}>{t("library.title")}</span>
          </Link>
        ) : null}
      </nav>

      <div {...stylex.props(s.spacer)} />

      <HelpMenu
        side="right"
        onShortcuts={onShortcuts}
        onOpenReports={
          operatorStatus?.is_operator
            ? () => router.push("/admin/feedback")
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
                  <span
                    className={`${stylex.props(s.accountEmail).className} grafy-workspace-rail__account-email`}
                  >
                    {email}
                  </span>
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
        {...handlers}
        {...stylex.props(s.resize, resizing && s.resizeActive)}
      />
    </aside>
  );
}
