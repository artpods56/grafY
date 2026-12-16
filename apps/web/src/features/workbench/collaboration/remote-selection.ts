import type { PresenceParticipant } from "./protocol";

/** Each is at least 4.5:1 under the white initials and names drawn on it. */
const ACTOR_COLOR: Record<string, string> = {
  indigo: "#4f46e5",
  emerald: "#047857",
  amber: "#b45309",
  rose: "#e11d48",
  sky: "#0369a1",
  violet: "#7c3aed",
  teal: "#0f766e",
  orange: "#c2410c",
};

export function actorColor(color: string): string {
  return ACTOR_COLOR[color] ?? ACTOR_COLOR.indigo ?? "#4f46e5";
}

/** First remote collaborator color for a node, if any. */
export function remoteSelectionColor(
  participants: readonly PresenceParticipant[],
  localSessionId: string | null,
  nodeId: string,
): string | null {
  for (const participant of participants) {
    if (participant.project_room_session_id === localSessionId) continue;
    if (participant.selected_node_ids.includes(nodeId)) {
      return actorColor(participant.actor.color);
    }
  }
  return null;
}
