"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Search, Settings, WifiOff } from "lucide-react";
import Link from "next/link";

import { BrandIcon } from "@/components/brand";
import { IconButton } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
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
  header: {
    display: { default: "none", [breakpoints.compact]: "flex" },
    position: "fixed",
    // Above page content and app toasts, under kit dialogs (layers.modal, 60).
    zIndex: 57,
    top: 0,
    right: 0,
    left: 0,
    alignItems: "center",
    gap: "4px",
    minHeight:
      "calc(var(--grafy-mobile-header-height) + env(safe-area-inset-top))",
    padding:
      "env(safe-area-inset-top) calc(8px + env(safe-area-inset-right)) 0 calc(8px + env(safe-area-inset-left))",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
  },
  brand: {
    flexShrink: 0,
    width: "44px",
    height: "44px",
    display: "grid",
    placeItems: "center",
    borderRadius: tokens.radiusMd,
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  switcher: { flex: 1, minWidth: 0, display: "flex" },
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
 * The compact Workspace frame's header (W1, on compact: ≤ 720px wide or ≤ 500px
 * tall, the Project frame's own compact query): ◆ (Projects), the Workspace switcher, ⌕ on list pages, ⚙
 * with the invitations badge, and the avatar's account menu. A "No connection"
 * pill shows while offline.
 */
export function AppHeader({
  workspaces,
  activeSlug,
  session,
  onLogout,
  onOpenSettings,
}: {
  workspaces: readonly Workspace[];
  activeSlug?: string;
  session: Session;
  onLogout: () => Promise<void>;
  onOpenSettings: (section: SettingsSectionId) => void;
}) {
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
      <div {...stylex.props(s.switcher)}>
        <WorkspaceSwitcher
          variant="header"
          workspaces={workspaces}
          selected={selected}
          onOpenSettings={onOpenSettings}
        />
      </div>
      {online ? null : (
        <span role="status" {...stylex.props(s.offline)}>
          <WifiOff size={12} aria-hidden="true" />
          {t("workspace.offline")}
        </span>
      )}
      {hasSearch ? (
        <IconButton
          label={t("projects.search")}
          variant="ghost"
          size="md"
          xstyle={phoneTouch.square}
          onClick={() => pageSearchField()?.focus()}
        >
          <Search size={18} aria-hidden="true" />
        </IconButton>
      ) : null}
      <span {...stylex.props(s.settings)}>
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
    </header>
  );
}
