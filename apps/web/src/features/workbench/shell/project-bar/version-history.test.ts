import { describe, expect, it, vi } from "vitest";

import {
  dayRelation,
  diffIsEmpty,
  diffVersion,
  groupVersions,
  restoreVersion,
  summarizeDocument,
} from "./version-history";

function doc(graphs: Record<string, string[]>) {
  return {
    graphs: Object.entries(graphs).map(([id]) => ({
      id,
      name: id,
      color: "#475569",
    })),
    nodes: Object.entries(graphs).flatMap(([graphId, nodes]) =>
      nodes.map((id) => ({ id, graph_id: graphId })),
    ),
  } as never;
}

const head = (checkpointed: boolean) => ({
  checkpoint_revision: 3,
  checkpoint_sequence: checkpointed ? 9 : 7,
  collaboration_sequence: 9,
  room_epoch: "epoch-1",
});

describe("version history", () => {
  it("groups versions newest first by day and marks the checkpointed head", () => {
    const days = groupVersions(
      [
        { revision: 1, name: "P", created_at: "2026-12-01T10:00:00" },
        { revision: 3, name: "P", created_at: "2026-12-04T14:02:00" },
        { revision: 2, name: "P", created_at: "2026-12-04T09:00:00" },
      ],
      head(true),
    );
    expect(days.map((day) => day.day)).toEqual(["2026-12-04", "2026-12-01"]);
    expect(days[0]?.entries.map((entry) => entry.revision)).toEqual([3, 2]);
    expect(days[0]?.entries[0]?.current).toBe(true);
    expect(
      groupVersions(
        [{ revision: 3, name: "P", created_at: "2026-12-04T14:02:00" }],
        head(false),
      )[0]?.entries[0]?.current,
    ).toBe(false);
  });

  it("names today and yesterday", () => {
    const now = new Date("2026-12-04T12:00:00");
    expect(dayRelation("2026-12-04", now)).toBe("today");
    expect(dayRelation("2026-12-03", now)).toBe("yesterday");
    expect(dayRelation("2026-11-30", now)).toBe("earlier");
  });

  it("summarises and diffs by Graph and node ids", () => {
    const version = doc({ main: ["a", "b", "c"], old: ["x"] });
    const now = doc({ main: ["a", "d"], fresh: [] });
    expect(summarizeDocument(version)).toEqual({ graphs: 2, steps: 4 });
    expect(diffVersion(version, now)).toEqual({
      stepsAdded: 3,
      stepsRemoved: 1,
      graphsAdded: 1,
      graphsRemoved: 1,
    });
    expect(diffIsEmpty(diffVersion(now, now))).toBe(true);
  });

  it("checkpoints now before restoring, with the head that checkpoint returned", async () => {
    const api = {
      getHead: vi.fn(async () => head(false)),
      checkpoint: vi.fn(async () => ({
        checkpoint_revision: 4,
        head: { room_epoch: "epoch-1", collaboration_sequence: 10 },
      })),
      restore: vi.fn(async () => ({ checkpoint_revision: 5 })),
    };
    await restoreVersion("ws", "p", 2, api as never);
    expect(api.checkpoint).toHaveBeenCalledWith("ws", "p", {
      expected_room_epoch: "epoch-1",
      expected_sequence: 9,
    });
    expect(api.restore).toHaveBeenCalledWith("ws", "p", 2, {
      expected_room_epoch: "epoch-1",
      expected_sequence: 10,
    });
  });

  it("skips the checkpoint when the head is already checkpointed", async () => {
    const api = {
      getHead: vi.fn(async () => head(true)),
      checkpoint: vi.fn(),
      restore: vi.fn(async () => ({ checkpoint_revision: 4 })),
    };
    await restoreVersion("ws", "p", 2, api as never);
    expect(api.checkpoint).not.toHaveBeenCalled();
    expect(api.restore).toHaveBeenCalledWith("ws", "p", 2, {
      expected_room_epoch: "epoch-1",
      expected_sequence: 9,
    });
  });
});
