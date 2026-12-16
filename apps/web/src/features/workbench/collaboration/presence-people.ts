import type { PresenceActivityKind, PresenceParticipant } from "./protocol";
import { actorColor } from "./remote-selection";

/**
 * One entry in the list of who is here. A person's tabs are one entry; every
 * agent session is its own, and never merges with the person whose token it
 * uses even though both carry that person's actor.
 */
export interface PresencePerson {
  /** Stays the same across a person's tabs and reloads. */
  readonly key: string;
  /** The session this entry shows: the one on the open Graph, if any is. */
  readonly sessionId: string;
  readonly kind: "person" | "agent";
  /** The person, or the owner of the agent's token. */
  readonly name: string;
  readonly color: string;
  /** This is the local person's own account: another tab, or their agent. */
  readonly own: boolean;
  readonly graphId: string | null;
  readonly activity: PresenceActivityKind | null;
  readonly focusNodeIds: readonly string[];
  /** There is a pointer to go to when nothing is in focus. */
  readonly hasCursor: boolean;
  readonly viewSession?: PresenceParticipant["view_session"];
}

export function isAgentParticipant(participant: PresenceParticipant): boolean {
  return participant.source === "agent";
}

/** The nodes a participant is working on: what they act on, else their selection. */
export function participantFocusNodeIds(
  participant: PresenceParticipant,
): readonly string[] {
  return participant.activity_target_ids.length > 0
    ? participant.activity_target_ids
    : participant.selected_node_ids;
}

export function presencePeople(
  participants: readonly PresenceParticipant[],
  localSessionId: string | null,
  openGraphId: string | null,
): readonly PresencePerson[] {
  const localActorId = participants.find(
    (participant) => participant.project_room_session_id === localSessionId,
  )?.actor.actor_id;
  const people = new Map<string, PresencePerson>();
  for (const participant of participants) {
    const sessionId = participant.project_room_session_id;
    if (sessionId === localSessionId) continue;
    const agent = isAgentParticipant(participant);
    const { actor } = participant;
    const key = agent ? `agent:${sessionId}` : `person:${actor.actor_id}`;
    const shown = people.get(key);
    if (
      shown &&
      (shown.graphId === openGraphId || participant.graph_id !== openGraphId)
    ) {
      continue;
    }
    people.set(key, {
      key,
      sessionId,
      kind: agent ? "agent" : "person",
      name: actor.display_name,
      color: actorColor(actor.color),
      own: actor.actor_id === localActorId,
      graphId: participant.graph_id,
      activity: participant.activity,
      focusNodeIds: participantFocusNodeIds(participant),
      hasCursor: participant.cursor !== null,
      viewSession: participant.view_session,
    });
  }
  const all = [...people.values()];
  return [
    ...all.filter((person) => person.graphId === openGraphId),
    ...all.filter((person) => person.graphId !== openGraphId),
  ];
}

export function samePresencePeople(
  left: readonly PresencePerson[],
  right: readonly PresencePerson[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((person, index) => {
    const other = right[index];
    return other !== undefined && samePerson(person, other);
  });
}

function samePerson(left: PresencePerson, right: PresencePerson): boolean {
  return (
    left.key === right.key &&
    left.sessionId === right.sessionId &&
    left.name === right.name &&
    left.color === right.color &&
    left.own === right.own &&
    left.graphId === right.graphId &&
    left.activity === right.activity &&
    left.hasCursor === right.hasCursor &&
    left.viewSession?.session_id === right.viewSession?.session_id &&
    left.viewSession?.revision === right.viewSession?.revision &&
    left.viewSession?.view_id === right.viewSession?.view_id &&
    left.viewSession?.pane_id === right.viewSession?.pane_id &&
    left.focusNodeIds.length === right.focusNodeIds.length &&
    left.focusNodeIds.every((id, index) => id === right.focusNodeIds[index])
  );
}
