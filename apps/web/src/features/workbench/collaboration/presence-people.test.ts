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
    graph_id: "main",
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
      "main",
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

  it("shows a person in two tabs once, on the open Graph", () => {
    const people = presencePeople(
      [
        participant("far", "Grace", { graph_id: "report" }),
        participant("near", "Grace"),
      ],
      "local",
      "main",
    );
    expect(people.map((person) => person.sessionId)).toEqual(["near"]);
  });

  it("lists who is on the open Graph first and prefers what they act on", () => {
    const people = presencePeople(
      [
        participant("far", "Linus", { graph_id: "report" }),
        participant("near", "Grace", {
          selected_node_ids: ["a"],
          activity_target_ids: ["b"],
        }),
      ],
      "local",
      "main",
    );
    expect(people.map((person) => person.name)).toEqual(["Grace", "Linus"]);
    expect(people[0]?.focusNodeIds).toEqual(["b"]);
  });
});
