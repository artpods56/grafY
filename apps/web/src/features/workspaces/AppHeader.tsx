"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Search, Settings, WifiOff } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { BrandIcon } from "@/components/brand";
import { IconButton } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { CrumbChevron } from "@/features/workbench/shell/project-bar/CrumbChevron";
import { WorkspaceCrumbMenu } from "@/features/workbench/shell/project-bar/WorkspaceCrumbMenu";
import { useMyWorkspaceInvitations } from "@/hooks/use-api";
import type { Session, Workspace } from "@/lib/api";
import { t } from "@/lib/i18n";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { AccountMenu } from "./AccountMenu";
import {
  workspaceProjectsPath,
  type SettingsSectionId,
} from "./settings-overlay/settings-sections";
import { useOnlineStatus } from "./use-online-status";
import {
  resolveSelectedWorkspace,
  sessionDisplayName,
  sessionInitials,
} from "./workspace-context";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

const s = stylex.create({
  /*
   * The Workspace pages' bar at every size, the Project bar's twin: on wide
   * screens `Y › Workspace › Page` at the Project bar's height, on compact the
   * phone header under the notch.
   */
  header: {
    display: "flex",
    position: "fixed",
    // Above page content and app toasts, under kit dialogs (layers.modal, 60).
    zIndex: 57,
    top: 0,
    right: 0,
    left: 0,
    alignItems: "center",
    gap: "4px",
    boxSizing: "border-box",
    height: {
      default: "var(--grafy-project-bar-height)",
      [breakpoints.compact]: "auto",
    },
    minHeight: {
      default: "unset",
      [breakpoints.compact]:
        "calc(var(--grafy-mobile-header-height) + env(safe-area-inset-top))",
    },
    padding: {
      default: "0 8px",
      [breakpoints.compact]:
        "env(safe-area-inset-top) calc(8px + env(safe-area-inset-right)) 0 calc(8px + env(safe-area-inset-left))",
    },
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
  },
  wideOnly: {
    display: { default: "flex", [breakpoints.compact]: "none" },
    alignItems: "center",
    minWidth: 0,
  },
  compactOnly: {
    display: { default: "none", [breakpoints.compact]: "flex" },
  },
  spacer: { flex: 1, minWidth: "8px" },
  brand: {
    flexShrink: 0,
    // Wide: the Project bar's Y box, so the first chevron lands the same way.
    width: { default: "auto", [breakpoints.compact]: "44px" },
    height: { default: "32px", [breakpoints.compact]: "44px" },
    paddingInline: { default: "4px 2px", [breakpoints.compact]: 0 },
    display: "grid",
    placeItems: "center",
    borderRadius: tokens.radiusMd,
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  switcher: {
    flex: 1,
    minWidth: 0,
    display: { default: "none", [breakpoints.compact]: "flex" },
  },
  /*
   * The page crumb after the Workspace crumb (`› Projects`), the trail's last,
   * quiet link: a chevron and the page's name, no menu of its own.
   */
  pageCrumb: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
    color: tokens.colorMuted,
  },
  pageCrumbLabel: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  offline: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    height: "24px",
    paddingInline: "8px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorWarningSoft,
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    whiteSpace: "nowrap",
  },
  settings: { position: "relative" },
  badge: {
    position: "absolute",
    top: "4px",
    right: "4px",
    minWidth: "16px",
    paddingInline: "4px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorAccent,
    color: tokens.colorOnAccent,
    fontSize: "10px",
    fontWeight: 600,
    lineHeight: "14px",
    textAlign: "center",
    pointerEvents: "none",
  },
  avatarButton: {
    flexShrink: 0,
    width: "44px",
    height: "44px",
    display: "grid",
    placeItems: "center",
    padding: 0,
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: "9999px",
    backgroundColor: "transparent",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  avatar: {
    width: "30px",
    height: "30px",
    display: "grid",
    placeItems: "center",
    borderRadius: "9999px",
    backgroundColor: tokens.colorAccentSoft,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
  },
});

/** The page's own search field, if it has one (a list page). */
function pageSearchField(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>(
    "main input[type='search'], [data-page-search] input",
  );
}

/**
 * The Workspace frame's bar (W1), the Project bar's twin. Wide: the grafy Y
 * (Projects) › Workspace › Page, the last crumb the page the frame hosts;
 * Help, Settings and the account sit in the activity bar below it. Compact
 * (≤ 720px wide or ≤ 500px tall): the Y, the Workspace switcher, ⌕ on list
 * pages, ⚙ and the avatar. A "No connection" pill shows while offline.
 */
export function AppHeader({
  workspaces,
  activeSlug,
  session,
  onLogout,
  onOpenSettings,
  pageLabel,
}: {
  workspaces: readonly Workspace[];
  activeSlug?: string;
  session: Session;
  onLogout: () => Promise<void>;
  onOpenSettings: (section: SettingsSectionId) => void;
  /** The page crumb after the Workspace crumb (`› Projects`), when there is one. */
  pageLabel?: string;
}) {
  const router = useRouter();
  const online = useOnlineStatus();
  const { data: invitations } = useMyWorkspaceInvitations(session.user_id);
  const invitationCount = invitations?.length ?? 0;
  const selected = resolveSelectedWorkspace(workspaces, activeSlug);
  const [hasSearch, setHasSearch] = React.useState(false);
  React.useEffect(() => {
    const check = () => setHasSearch(pageSearchField() !== null);
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  const displayName = sessionDisplayName(session);
  return (
    <header
      aria-label={t("workspace.header.label")}
      {...stylex.props(s.header)}
    >
      <Link
        href={selected ? workspaceProjectsPath(selected.slug) : "/"}
        aria-label={t("projects.title")}
        {...stylex.props(s.brand)}
      >
        <BrandIcon size={24} alt="" />
      </Link>
      {selected ? (
        <div {...stylex.props(s.wideOnly)}>
          <WorkspaceCrumbMenu
            alwaysShown
            workspace={selected}
            workspaces={workspaces}
            recent={[]}
            projectsHref={workspaceProjectsPath}
            onOpenTeams={() => onOpenSettings("teams")}
            onNavigate={(href) => router.push(href)}
          />
          {pageLabel ? (
            <span {...stylex.props(s.pageCrumb)}>
              <CrumbChevron open={false} />
              <span {...stylex.props(s.pageCrumbLabel)}>{pageLabel}</span>
            </span>
          ) : null}
        </div>
      ) : null}
      <div {...stylex.props(s.switcher)}>
        <WorkspaceSwitcher
          variant="header"
          workspaces={workspaces}
          selected={selected}
          onOpenSettings={onOpenSettings}
        />
      </div>
      <span {...stylex.props(s.spacer, s.wideOnly)} />
      {online ? null : (
        <span role="status" {...stylex.props(s.offline)}>
          <WifiOff size={12} aria-hidden="true" />
          {t("workspace.offline")}
        </span>
      )}
      {hasSearch ? (
        <span {...stylex.props(s.compactOnly)}>
          <IconButton
            label={t("projects.search")}
            variant="ghost"
            size="md"
            xstyle={phoneTouch.square}
            onClick={() => pageSearchField()?.focus()}
          >
            <Search size={18} aria-hidden="true" />
          </IconButton>
        </span>
      ) : null}
      <span {...stylex.props(s.settings, s.compactOnly)}>
        <IconButton
          label={
            invitationCount > 0
              ? t("settings.withInvitations", {
                  invitations: t("settings.invitations.count", {
                    count: invitationCount,
                  }),
                })
              : t("settings.open")
          }
          variant="ghost"
          size="md"
          xstyle={phoneTouch.square}
          onClick={() => onOpenSettings("general")}
        >
          <Settings size={18} aria-hidden="true" />
        </IconButton>
        {invitationCount > 0 ? (
          <span aria-hidden="true" {...stylex.props(s.badge)}>
            {invitationCount}
          </span>
        ) : null}
      </span>
      <span {...stylex.props(s.compactOnly)}>
        <AccountMenu
          name={displayName}
          email={session.email?.trim() || null}
          onLogout={() => void onLogout()}
          side="bottom"
          align="end"
          trigger={
            <button
              type="button"
              aria-label={t("account.menu")}
              {...stylex.props(s.avatarButton)}
            >
              <span aria-hidden="true" {...stylex.props(s.avatar)}>
                {sessionInitials(session)}
              </span>
            </button>
          }
        />
      </span>
    </header>
  );
}
