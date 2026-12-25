import { describe, expect, it } from "vitest";

import {
  outboxFull,
  syncStatus,
  type SyncStatusInput,
} from "./sync-status-model";

const saved: SyncStatusInput = {
  draft: false,
  saving: false,
  viewer: false,
  roomStatus: "ready",
  pendingCount: 0,
  hasPending: false,
  unsavedDecisions: 0,
};

describe("syncStatus", () => {
  it("says a draft is not saved yet, then saving while the first save runs", () => {
    expect(syncStatus({ ...saved, draft: true })).toEqual({
      kind: "draft",
      label: "Not saved yet",
      editingPaused: false,
    });
    expect(syncStatus({ ...saved, draft: true, saving: true }).label).toBe(
      "Saving…",
    );
  });

  it("says Couldn't save when the draft's last save was rejected", () => {
    expect(syncStatus({ ...saved, draft: true, saveFailed: true })).toEqual({
      kind: "failed",
      label: "Couldn't save",
      editingPaused: false,
    });
    // Saving takes priority over a previous failure.
    expect(
      syncStatus({ ...saved, draft: true, saving: true, saveFailed: true }),
    ).toEqual({
      kind: "saving",
      label: "Saving…",
      editingPaused: false,
    });
    // A saved Project never shows the draft failure.
    expect(syncStatus({ ...saved, saveFailed: true }).kind).toBe("saved");
  });

  it("says Saving… while the room holds unconfirmed commands, then Saved", () => {
    expect(
      syncStatus({ ...saved, hasPending: true, pendingCount: 1 }).label,
    ).toBe("Saving…");
    expect(syncStatus(saved)).toEqual({
      kind: "saved",
      label: "Saved",
      editingPaused: false,
    });
  });

  it("counts unsaved review decisions instead of saying Saved over them", () => {
    expect(syncStatus({ ...saved, unsavedDecisions: 1 })).toEqual({
      kind: "unsaved-decisions",
      label: "1 unsaved decision",
      editingPaused: false,
    });
    expect(
      syncStatus({
        ...saved,
        unsavedDecisions: 3,
        hasPending: true,
        pendingCount: 1,
      }).label,
    ).toBe("3 unsaved decisions");
    expect(
      syncStatus({
        ...saved,
        unsavedDecisions: 3,
        roomStatus: "reconnecting",
        pendingCount: 2,
      }).kind,
    ).toBe("offline");
  });

  it("says View only to a viewer", () => {
    expect(syncStatus({ ...saved, viewer: true }).label).toBe("View only");
  });

  it("counts the changes waiting while offline", () => {
    expect(
      syncStatus({ ...saved, roomStatus: "reconnecting", pendingCount: 1 })
        .label,
    ).toBe("Offline · 1 change waiting");
    expect(
      syncStatus({ ...saved, roomStatus: "unsynchronized", pendingCount: 3 }),
    ).toEqual({
      kind: "offline",
      label: "Offline · 3 changes waiting",
      editingPaused: false,
    });
  });

  it("pauses editing when the outbox is full (queue_full)", () => {
    expect(outboxFull(31)).toBe(false);
    expect(outboxFull(32)).toBe(true);
    expect(
      syncStatus({ ...saved, roomStatus: "reconnecting", pendingCount: 32 }),
    ).toEqual({
      kind: "paused",
      label: "Offline · editing paused",
      editingPaused: true,
    });
  });
});
