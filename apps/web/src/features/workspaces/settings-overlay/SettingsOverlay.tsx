"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronLeft } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Notice } from "@/components/ui/notice";
import { phoneTouch } from "@/components/ui/touch-target";
import { useAuthSession } from "@/features/auth/AuthSessionBoundary";
import { useMyWorkspaceInvitations } from "@/hooks/use-api";
import { useMediaQuery } from "@/hooks/use-media-query";
import { COMPACT_QUERY } from "@/lib/breakpoints";
import { t } from "@/lib/i18n";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { FeedbackHeaderButton } from "../FeedbackControl";
import { useOnlineStatus } from "../use-online-status";
import {
  useWorkspaceContext,
  workspaceSelectorLabel,
} from "../workspace-context";
import { WorkspaceSettings } from "../WorkspaceSettings";
import { InvitationsSection } from "./InvitationsSection";
import { SettingsNav, settingsSectionLabel } from "./SettingsNav";
import {
  visibleSettingsSections,
  type SettingsSectionId,
} from "./settings-sections";
import { TeamsSection } from "./TeamsSection";
import { useSettingsRoute } from "./use-settings-route";

const s = stylex.create({
  header: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: "4px",
    minHeight: {
      default: "56px",
      [breakpoints.compact]: "calc(52px + env(safe-area-inset-top, 0px))",
    },
    paddingTop: {
      default: 0,
      [breakpoints.compact]: "env(safe-area-inset-top, 0px)",
    },
    // Room for the kit's ✕ at the end.
    paddingInlineEnd: "56px",
    paddingInlineStart: { default: "20px", [breakpoints.compact]: "8px" },
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  title: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeLg,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
    paddingInlineStart: { default: 0, [breakpoints.compact]: "8px" },
  },
  body: {
    flex: 1,
    minHeight: 0,
    display: "grid",
    gridTemplateColumns: {
      default: "200px minmax(0, 1fr)",
      [breakpoints.compact]: "minmax(0, 1fr)",
    },
  },
  navColumn: {
    minHeight: 0,
    overflowY: "auto",
    borderInlineEndWidth: "1px",
    borderInlineEndStyle: "solid",
    borderInlineEndColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurfaceRaised,
  },
  listColumn: {
    minHeight: 0,
    overflowY: "auto",
    paddingBottom: "env(safe-area-inset-bottom, 0px)",
  },
  content: {
    minHeight: 0,
    overflowY: "auto",
    display: "grid",
    alignContent: "start",
    gap: "16px",
    padding: {
      default: "20px 24px 32px",
      [breakpoints.compact]:
        "16px 16px calc(24px + env(safe-area-inset-bottom, 0px))",
    },
  },
  sectionTitle: {
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: "16px",
    fontWeight: 600,
    letterSpacing: "-0.01em",
  },
});

function SectionBody({
  section,
  initialProvider,
}: {
  section: SettingsSectionId;
  initialProvider: string | null;
}) {
  if (section === "teams" || section === "invitations") {
    return (
      <>
        <h2 {...stylex.props(s.sectionTitle)}>
          {settingsSectionLabel(section)}
        </h2>
        {section === "teams" ? <TeamsSection /> : <InvitationsSection />}
      </>
    );
  }
  return (
    <WorkspaceSettings section={section} initialProvider={initialProvider} />
  );
}

/**
 * Settings as an overlay over the mounted page (W6, §3.7): `?settings={section}`
 * opens it, so the Workbench under it keeps its viewport, selection, panel and
 * room. A wide dialog with a 200px section nav; on a phone a full-screen sheet
 * whose level 1 is the section list. Esc, ✕ and Back close it; switching
 * section is a `replace`, so Back closes it from either level.
 *
 * It never binds a key to a step: it cannot reach the Workbench session.
 */
export function SettingsOverlay() {
  const { workspace } = useWorkspaceContext();
  const { session } = useAuthSession();
  const route = useSettingsRoute();
  const compact = useMediaQuery(COMPACT_QUERY);
  const online = useOnlineStatus();
  const { data: invitations } = useMyWorkspaceInvitations(session.user_id);
  const invitationCount = invitations?.length ?? 0;
  const sections = visibleSettingsSections(workspace);
  const open = route.section !== null;
  // Members is hidden in a personal workspace; a link to it reads as General.
  const section: SettingsSectionId =
    route.section && sections.includes(route.section)
      ? route.section
      : "general";

  // A phone opens at the list for General (⚙), at the section for a deep link.
  // A page loaded with `?settings=` already set opens the same way.
  const [compactView, setCompactView] = React.useState<"list" | "section">(
    () =>
      route.section === null || route.section === "general"
        ? "list"
        : "section",
  );
  const [openedSection, setOpenedSection] = React.useState(route.section);
  if (openedSection !== route.section) {
    if (openedSection === null && route.section !== null) {
      setCompactView(route.section === "general" ? "list" : "section");
    }
    setOpenedSection(route.section);
  }

  const [initialProvider, setInitialProvider] = React.useState<string | null>(
    null,
  );
  const consumeProvider = route.consumeProvider;
  React.useEffect(() => {
    if (route.section !== "keys") return;
    const provider = consumeProvider();
    // The one-shot `?provider=` is read once and removed from the URL.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (provider) setInitialProvider(provider);
  }, [consumeProvider, route.section]);

  const select = (next: SettingsSectionId) => {
    if (route.section !== next) route.select(next);
    setCompactView("section");
  };

  const showList = compact && compactView === "list";
  const workspaceName = workspaceSelectorLabel(workspace);
  const title =
    compact && !showList
      ? t("settings.title", { workspace: settingsSectionLabel(section) })
      : t("settings.title", { workspace: workspaceName });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) route.close();
      }}
    >
      <DialogContent
        size="wideSheet"
        closeLabel={t("settings.close")}
        data-settings-overlay=""
      >
        <div {...stylex.props(s.header)}>
          {compact && !showList ? (
            <IconButton
              label={t("settings.back")}
              variant="ghost"
              size="md"
              xstyle={phoneTouch.square}
              onClick={() => setCompactView("list")}
            >
              <ChevronLeft size={18} aria-hidden="true" />
            </IconButton>
          ) : null}
          <DialogTitle className={stylex.props(s.title).className}>
            {title}
          </DialogTitle>
          {compact ? <FeedbackHeaderButton /> : null}
        </div>
        <div {...stylex.props(s.body)}>
          {compact ? null : (
            <div {...stylex.props(s.navColumn)}>
              <SettingsNav
                sections={sections}
                active={section}
                invitationCount={invitationCount}
                onSelect={select}
              />
            </div>
          )}
          {showList ? (
            <div {...stylex.props(s.listColumn)}>
              <SettingsNav
                variant="list"
                sections={sections}
                active={null}
                invitationCount={invitationCount}
                onSelect={select}
              />
            </div>
          ) : (
            <div {...stylex.props(s.content)} data-settings-section={section}>
              {online ? null : (
                <Notice tone="warning">{t("settings.offline")}</Notice>
              )}
              <SectionBody
                key={`${workspace.id}:${section}`}
                section={section}
                initialProvider={section === "keys" ? initialProvider : null}
              />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
