"use client";

import * as stylex from "@stylexjs/stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { WorkspaceSettings } from "../WorkspaceSettings";
import { InvitationsSection } from "./InvitationsSection";
import { settingsSectionLabel } from "./SettingsNav";
import type { SettingsSectionId } from "./settings-sections";
import { TeamsSection } from "./TeamsSection";

const s = stylex.create({
  sectionTitle: {
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: "16px",
    fontWeight: 600,
    letterSpacing: "-0.01em",
  },
});

export default function SettingsSectionBody({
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
