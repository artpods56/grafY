"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronLeft } from "lucide-react";

import { ErrorBoundary } from "@/components/error-boundary";
import { IconButton } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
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
import { SettingsNav, settingsSectionLabel } from "./SettingsNav";
import {
  visibleSettingsSections,
  type SettingsSectionId,
} from "./settings-sections";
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
  offline: {
    color: tokens.colorWarning,
    fontSize: tokens.fontSizeSm,
    flexShrink: 0,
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
});

const SectionBody = React.lazy(() => import("./SettingsSectionBody"));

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
  const requested: SettingsSectionId =
    route.section && sections.includes(route.section)
      ? route.section
      : "general";

  const [section, setSection] = React.useState(requested);
  if (open && section !== requested) setSection(requested);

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

  const backRef = React.useRef<HTMLButtonElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const focusOnSwitch = React.useRef<SettingsSectionId | "back" | null>(null);
  const select = (next: SettingsSectionId) => {
    if (compact) focusOnSwitch.current = "back";
    if (route.section !== next) route.select(next);
    setCompactView("section");
  };

  const showList = compact && compactView === "list";
  React.useLayoutEffect(() => {
    const target = focusOnSwitch.current;
    if (!target) return;
    focusOnSwitch.current = null;
    if (!open || !compact) return;
    if (target === "back") backRef.current?.focus();
    else
      listRef.current
        ?.querySelector<HTMLButtonElement>(
          `button[data-settings-section="${target}"]`,
        )
        ?.focus();
  }, [open, compact, showList]);

  const workspaceName = workspaceSelectorLabel(workspace);
  const title =
    compact && !showList
      ? t("settings.title", { workspace: settingsSectionLabel(section) })
      : t("settings.title", { workspace: workspaceName });

  return (
    <Dialog
      open={open}
      onOpenChangeComplete={(next) => {
        if (!next && !open) setSection("general");
      }}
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
              ref={backRef}
              label={t("settings.back")}
              variant="ghost"
              size="md"
              xstyle={phoneTouch.square}
              onClick={() => {
                focusOnSwitch.current = section;
                setCompactView("list");
              }}
            >
              <ChevronLeft size={18} aria-hidden="true" />
            </IconButton>
          ) : null}
          <DialogTitle className={stylex.props(s.title).className}>
            {title}
          </DialogTitle>
          {online ? null : (
            <span
              role="status"
              title={t("settings.offline")}
              aria-label={t("settings.offline")}
              {...stylex.props(s.offline)}
            >
              {t("workspace.offline")}
            </span>
          )}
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
            <div ref={listRef} {...stylex.props(s.listColumn)}>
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
              <ErrorBoundary
                boundary="settings"
                resetKeys={[workspace.id, section]}
              >
                <React.Suspense
                  fallback={<div role="status">{t("settings.loading")}</div>}
                >
                  <SectionBody
                    key={`${workspace.id}:${section}`}
                    section={section}
                    initialProvider={
                      section === "keys" ? initialProvider : null
                    }
                  />
                </React.Suspense>
              </ErrorBoundary>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
