"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { t } from "@/lib/i18n";

import type {
  PresenceParticipant,
  ProjectRoomPresenceStore,
} from "../../collaboration";

import { projectBarStyles as s } from "./project-bar.styles";

const SHOWN = 3;

/** One entry per person: a person in two tabs is still one avatar. */
export function presencePeople(
  participants: readonly PresenceParticipant[],
): readonly { id: string; name: string; color: string }[] {
  const people = new Map<string, { id: string; name: string; color: string }>();
  for (const participant of participants) {
    const { actor } = participant;
    if (people.has(actor.actor_id)) continue;
    people.set(actor.actor_id, {
      id: actor.actor_id,
      name: actor.display_name,
      color: actor.color,
    });
  }
  return [...people.values()];
}

/** The other people in this Project, kept current from the presence store. */
export function usePresencePeople(
  store: ProjectRoomPresenceStore,
): readonly { id: string; name: string; color: string }[] {
  const getSnapshot = React.useCallback(() => store.getParticipants(), [store]);
  const participants = React.useSyncExternalStore(
    store.subscribe,
    getSnapshot,
    getSnapshot,
  );
  return React.useMemo(() => presencePeople(participants), [participants]);
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words.at(-1)] : [words[0]];
  return letters
    .map((word) => word?.[0] ?? "")
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

/**
 * Up to three avatars of the other people in this Project, then "+N". It
 * subscribes to the presence store itself, so only the avatars re-render when
 * someone moves their cursor.
 */
export function PresenceAvatars({
  store,
}: {
  store: ProjectRoomPresenceStore;
}) {
  const people = usePresencePeople(store);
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
          key={person.id}
          title={person.name}
          aria-label={person.name}
          role="img"
          {...stylex.props(s.avatar)}
          style={{ backgroundColor: person.color }}
        >
          {initials(person.name)}
        </span>
      ))}
      {extra > 0 ? (
        <span {...stylex.props(s.avatar, s.avatarMore)}>
          {t("project.presence.more", { count: extra })}
        </span>
      ) : null}
    </span>
  );
}
