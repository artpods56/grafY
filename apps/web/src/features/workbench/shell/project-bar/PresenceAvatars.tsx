"use client";

import * as stylex from "@stylexjs/stylex";

import { t } from "@/lib/i18n";

import {
  presenceLabel,
  usePresencePeople,
  type ProjectRoomPresenceStore,
} from "../../collaboration";
import { MoreAvatar, ParticipantAvatar } from "../presence/ParticipantAvatar";

import { projectBarStyles as s } from "./project-bar.styles";

const SHOWN = 3;

/**
 * Who else is in this Project, in the bar. The shell shows it while Review
 * covers the canvas, whose own corner (`PresenceCorner`) is then out of sight.
 */
export function PresenceAvatars({
  store,
}: {
  store: ProjectRoomPresenceStore;
}) {
  const people = usePresencePeople(store, null);
  if (people.length === 0) return null;
  const extra = people.length - SHOWN;
  return (
    <span
      role="group"
      aria-label={t("project.presence.label")}
      {...stylex.props(s.avatars)}
    >
      {people.slice(0, SHOWN).map((person) => (
        <span
          key={person.key}
          role="img"
          title={presenceLabel(person)}
          aria-label={presenceLabel(person)}
          {...stylex.props(s.avatarSlot)}
        >
          <ParticipantAvatar person={person} small />
        </span>
      ))}
      {extra > 0 ? (
        <MoreAvatar small>
          {t("project.presence.more", { count: extra })}
        </MoreAvatar>
      ) : null}
    </span>
  );
}
