import { describe, expect, it } from "vitest";

import { presenceInlineLabel, presenceLabel } from "./presence-label";
import { presencePeople } from "./presence-people";
import type { PresenceParticipant } from "./protocol";

function participant(
  sessionId: string,
  actorId: string,
  overrides: Partial<PresenceParticipant> = {},
): PresenceParticipant {
  return {
    project_room_session_id: sessionId,
    actor: { actor_id: actorId, display_name: actorId, color: "teal" },
    presence_sequence: 1,
    cursor: null,
    selected_node_ids: [],
    selected_edge_ids: [],
    activity: null,
    activity_target_ids: [],
    transient_node_positions: [],
    ...overrides,
  };
}

describe("presencePeople", () => {
  it("keeps every agent apart from the person whose account it uses", () => {
    const people = presencePeople(
      [
        participant("local", "Ada"),
        participant("a1", "Ada", { source: "agent" }),
        participant("a2", "Ada", { source: "agent" }),
        participant("g", "Grace"),
        participant("ga", "Grace", { source: "agent" }),
      ],
      "local",
    );
    expect(people.map(presenceLabel)).toEqual([
      "Your agent",
      "Your agent",
      "Grace",
      "Grace’s agent",
    ]);
    expect(people.map(presenceInlineLabel)[0]).toBe("your agent");
    expect(new Set(people.map((person) => person.key)).size).toBe(4);
  });

  it("shows a person in two tabs once", () => {
    const people = presencePeople(
      [participant("first", "Grace"), participant("second", "Grace")],
      "local",
    );
    expect(people.map((person) => person.sessionId)).toEqual(["first"]);
  });

  it("prefers what people act on to what they selected", () => {
    const people = presencePeople(
      [
        participant("acting", "Grace", {
          selected_node_ids: ["a"],
          activity_target_ids: ["b"],
        }),
      ],
      "local",
    );
    expect(people[0]?.focusNodeIds).toEqual(["b"]);
  });
});
