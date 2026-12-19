// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef, SubmitReviewDecisionsResponse } from "@/lib/api";
import { ApiError } from "@/lib/api/client";

import {
  computeRowSnapshotHash,
  decisionsToTablePayload,
  type RecordDecision,
} from "../../artifacts/presentation/shared-record-edit-reducer";
import { decisionSnapshotHash } from "./decision-queue-model";
import { relatedCandidateRows } from "./related-candidates-model";

import {
  autoSelectQueueKey,
  useDecisionQueueSession,
  type DecisionQueueItem,
  type UseDecisionQueueSessionResult,
} from "./useDecisionQueueSession";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({
  fetchArtifactJsonPayload: vi.fn(),
  createArtifact: vi.fn(),
  submitReviewDecisions:
    vi.fn<typeof import("@/lib/api").submitReviewDecisions>(),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    fetchArtifactJsonPayload: api.fetchArtifactJsonPayload,
    createArtifact: api.createArtifact,
    submitReviewDecisions: api.submitReviewDecisions,
  };
});

const payloads = new Map<string, Record<string, unknown>>();

function artifact(id: string): ArtifactRef {
  return {
    artifact_id: id,
    artifact_type: "table.data",
    schema_version: 1,
    content_hash: null,
  };
}

function decision(
  key: string,
  overrides: Partial<RecordDecision> = {},
): RecordDecision {
  return {
    key,
    status: "approved",
    pickedCandidate: null,
    lon: null,
    lat: null,
    note: null,
    fieldOverrides: {},
    basedOnHash: "hash",
    decidedBy: "Ada",
    decidedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

const rowA = { seat_id: "a", name: "Alpha", longitude: 1, latitude: 2 };
const rowB = { seat_id: "b", name: "Beta", longitude: 3, latitude: 4 };
const hashA = computeRowSnapshotHash([rowA]);

const itemsPayload = {
  columns: [
    { id: "seat_id", title: "Seat", value_type: "text" },
    { id: "name", title: "Name", value_type: "text" },
    { id: "longitude", title: "Longitude", value_type: "number" },
    { id: "latitude", title: "Latitude", value_type: "number" },
  ],
  rows: [rowA, rowB],
};

function publish(id: string, decisions: Record<string, RecordDecision>) {
  const table = decisionsToTablePayload(decisions);
  payloads.set(id, {
    columns: table.columns.map((column) => ({ ...column })),
    rows: table.rows.map((row) => ({ ...row })),
  });
}

interface HarnessProps {
  decisionsId: string | null;
  submitDecisions?: boolean;
  canEdit?: boolean;
  candidatesId?: string;
  originId?: string;
  graphId?: string | null;
  onSaved?: () => void;
}

function SessionProbe({
  decisionsId,
  submitDecisions,
  canEdit = true,
  candidatesId,
  originId = "origin-1",
  graphId = "graph-1",
  onSaved,
  onSession,
  commitCommands,
}: HarnessProps & {
  onSession: (session: UseDecisionQueueSessionResult) => void;
  commitCommands: (commands: readonly unknown[]) => Promise<void>;
}) {
  const session = useDecisionQueueSession({
    workspaceId: "ws",
    projectId: "proj-1",
    graphId,
    nodeId: "step-1",
    nodeConfig: {
      key_column: "seat_id",
      label_column: "name",
      lon_column: "longitude",
      lat_column: "latitude",
    },
    itemsArtifactRef: artifact("items-1"),
    candidatesArtifactRef: candidatesId ? artifact(candidatesId) : null,
    decisionsOrigin: decisionsId
      ? { id: originId, artifactRef: artifact(decisionsId) }
      : null,
    canEdit,
    submitDecisions,
    actorName: "Ada",
    commitCommands,
    onSaved,
  });
  onSession(session);
  return null;
}

describe("useDecisionQueueSession", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(async () => {
    if (root) {
      const mounted = root;
      await React.act(async () => mounted.unmount());
    }
    container?.remove();
    container = null;
    root = null;
    payloads.clear();
    vi.clearAllMocks();
  });

  async function mount(
    initial: HarnessProps,
    items: Record<string, unknown> = itemsPayload,
  ) {
    payloads.set("items-1", items);
    api.fetchArtifactJsonPayload.mockImplementation(
      async (_workspace: string, id: string) => {
        const payload = payloads.get(id);
        if (!payload) throw new Error(`missing ${id}`);
        return payload;
      },
    );
    api.createArtifact.mockImplementation(
      async (
        _workspace: string,
        body: {
          artifact_type: string;
          schema_version: number;
          derived_from_artifact_id?: string | null;
        },
      ) => ({
        artifact_id: "art-new",
        artifact_type: body.artifact_type,
        schema_version: body.schema_version,
        content_hash: "hashed",
        created_at: "2026-12-09T00:00:00.000Z",
        derived_from_artifact_id: body.derived_from_artifact_id ?? null,
      }),
    );
    const commitCommands = vi.fn(async (_commands: readonly unknown[]) => {});
    let latest: UseDecisionQueueSessionResult | null = null;
    const cache = new Map();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const render = (props: HarnessProps) => {
      const mounted = root;
      if (!mounted) return;
      React.act(() => {
        mounted.render(
          <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
            <SessionProbe
              {...props}
              commitCommands={commitCommands}
              onSession={(session) => {
                latest = session;
              }}
            />
          </SWRConfig>,
        );
      });
    };
    render(initial);
    await settle(
      () =>
        latest != null && latest.loading === false && latest.items.length > 0,
    );
    if (!latest) throw new Error("session did not mount");
    return {
      commitCommands,
      render,
      session: () => {
        if (!latest) throw new Error("session is gone");
        return latest;
      },
    };
  }

  async function settle(ready: () => boolean) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (ready()) return;
      await React.act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    throw new Error("session did not settle");
  }

  function accepted(
    id: string,
    records: Record<string, RecordDecision>,
  ): SubmitReviewDecisionsResponse {
    publish(id, records);
    return {
      decisions_artifact_id: id,
      content_hash: "server-content",
      collaboration_sequence: 1,
      room_epoch: "epoch",
      decisions: Object.values(records).map((record) => ({
        record_key: record.key,
        decision_status: record.status,
        decision_note: record.note,
        picked_candidate: record.pickedCandidate,
        based_on_hash: record.basedOnHash,
        decision_lon: record.lon,
        decision_lat: record.lat,
        field_overrides: record.fieldOverrides,
        decided_at: record.decidedAt,
        decided_by: record.decidedBy,
        needs_review: false,
      })),
    };
  }

  it("submits only changed decisions, preserves server attribution and ignores older room echoes", async () => {
    const onSaved = vi.fn();
    const base = { decisionsId: null, submitDecisions: true, onSaved };
    const harness = await mount(base);
    const a = decision("a", { basedOnHash: hashA, decidedBy: "Viktoria" });
    const b = decision("b", {
      basedOnHash: computeRowSnapshotHash([rowB]),
      status: "rejected",
    });
    api.submitReviewDecisions
      .mockResolvedValueOnce(accepted("first", { a }))
      .mockResolvedValueOnce(accepted("second", { a, b }));
    await React.act(async () => {
      harness.session().approve();
      await harness.session().saveAll();
    });
    expect(api.submitReviewDecisions).toHaveBeenCalledWith(
      "ws",
      "proj-1",
      "graph-1",
      "step-1",
      {
        expected_decisions_artifact_id: null,
        reset_keys: [],
        changes: [
          {
            record_key: "a",
            decision_status: "approved",
            picked_candidate: null,
            decision_lon: null,
            decision_lat: null,
            decision_note: null,
            based_on_hash: hashA,
            field_overrides: {},
          },
        ],
      },
    );
    expect(harness.session().items[0]?.decision).toMatchObject({
      decidedBy: "Viktoria",
    });
    expect(harness.session().dirtyCount).toBe(0);
    await React.act(async () => {
      harness.session().reject();
      await harness.session().saveAll();
    });
    expect(api.submitReviewDecisions.mock.calls[1]?.[4]).toMatchObject({
      expected_decisions_artifact_id: "first",
      reset_keys: [],
      changes: [{ record_key: "b", decision_status: "rejected" }],
    });
    expect(harness.session().counts).toMatchObject({
      verified: 1,
      rejected: 1,
    });
    for (const decisionsId of ["first", "second"]) {
      harness.render({ ...base, decisionsId });
      await settle(() => !harness.session().loading);
      expect(harness.session().counts).toMatchObject({
        verified: 1,
        rejected: 1,
      });
    }
    publish("later", { b });
    harness.render({ ...base, decisionsId: "later" });
    await settle(() => !harness.session().loading);
    expect(harness.session().counts).toMatchObject({
      verified: 0,
      rejected: 1,
    });
    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(harness.commitCommands).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("submits a reset only for the chosen record and never prunes unrelated orphans in Use", async () => {
    const orphan = decision("orphan");
    publish("old", { a: decision("a", { basedOnHash: hashA }), orphan });
    const harness = await mount({ decisionsId: "old", submitDecisions: true });
    api.submitReviewDecisions.mockResolvedValueOnce(
      accepted("after-reset", { orphan }),
    );
    await React.act(async () => {
      harness.session().pruneOrphans();
      harness.session().selectKey("a");
      harness.session().revertDecision();
      await harness.session().saveAll();
    });
    expect(api.submitReviewDecisions.mock.calls[0]?.[4]).toEqual({
      expected_decisions_artifact_id: "old",
      changes: [],
      reset_keys: ["a"],
    });
    expect(harness.session().counts.pending).toBe(2);
    expect(harness.session().orphanKeys).toEqual([]);
    expect(harness.session().dirtyCount).toBe(0);
  });

  it.each(["", "obsolete"])(
    "keeps a stale hash %j when only annotating a decision in Use",
    async (basedOnHash) => {
      const prior = decision("a", { basedOnHash });
      publish("old", { a: prior });
      const harness = await mount({
        decisionsId: "old",
        submitDecisions: true,
      });
      api.submitReviewDecisions.mockResolvedValueOnce(
        accepted("annotated", { a: { ...prior, note: "Sheet 9" } }),
      );
      await React.act(async () => {
        harness.session().setNote("Sheet 9");
        await harness.session().saveAll();
      });
      expect(
        api.submitReviewDecisions.mock.calls[0]?.[4].changes[0],
      ).toMatchObject({
        decision_note: "Sheet 9",
        based_on_hash: basedOnHash,
      });
      expect(harness.session().items[0]).toMatchObject({
        hasNewData: true,
        isDirty: false,
      });
      expect(harness.session().counts.verified).toBe(0);
    },
  );

  it("retains a draft after a 409 and requires conflict resolution before resubmitting", async () => {
    const base = { decisionsId: null, submitDecisions: true };
    const harness = await mount(base);
    api.submitReviewDecisions.mockRejectedValueOnce(
      new ApiError(409, "internal details"),
    );
    await React.act(async () => {
      harness.session().editField("name", "Maslaki");
      await harness.session().saveAll();
    });
    expect(harness.session().saveError).toContain("Your edits are still here");
    expect(harness.session().saveError).not.toContain("internal details");
    expect(harness.session().dirtyCount).toBe(1);
    publish("collaborator", {
      a: decision("a", { basedOnHash: hashA, status: "rejected" }),
    });
    harness.render({ ...base, decisionsId: "collaborator" });
    await settle(() => harness.session().conflict?.key === "a");
    await React.act(async () => harness.session().saveAll());
    expect(api.submitReviewDecisions).toHaveBeenCalledTimes(1);
    const edited = decision("a", {
      status: "edited",
      fieldOverrides: { name: "Maslaki" },
      basedOnHash: hashA,
    });
    api.submitReviewDecisions.mockResolvedValueOnce(
      accepted("mine", { a: edited }),
    );
    await React.act(async () => {
      harness.session().resolveConflict("keep_mine");
      await harness.session().saveAll();
    });
    expect(api.submitReviewDecisions.mock.calls[1]?.[4]).toMatchObject({
      expected_decisions_artifact_id: "collaborator",
      changes: [{ field_overrides: { name: "Maslaki" } }],
    });
    expect(harness.session().dirtyCount).toBe(0);
    expect(harness.session().saveError).toBeNull();
    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(harness.commitCommands).not.toHaveBeenCalled();
  });

  it("keeps a note in progress when another reviewer resets the row during the POST", async () => {
    publish("old", { a: decision("a", { basedOnHash: hashA }) });
    const harness = await mount({ decisionsId: "old", submitDecisions: true });
    const pending = Promise.withResolvers<SubmitReviewDecisionsResponse>();
    api.submitReviewDecisions.mockReturnValueOnce(pending.promise);
    let save: Promise<void> | undefined;
    await React.act(async () => {
      harness.session().selectKey("a");
      harness.session().setNote("Check parish register");
      save = harness.session().saveAll();
    });
    publish("reset", {});
    harness.render({ decisionsId: "reset", submitDecisions: true });
    await settle(() => !harness.session().loading);
    await React.act(async () => {
      pending.reject(new ApiError(409, "conflict"));
      await save;
    });
    expect(harness.session().dirtyCount).toBe(1);
    expect(harness.session().items[0]?.decision?.note).toBe(
      "Check parish register",
    );
    expect(harness.session().saveError).toContain("Your edits are still here");
  });

  it("retains edits on permission loss without falling back to project commands", async () => {
    const harness = await mount({ decisionsId: null, submitDecisions: true });
    api.submitReviewDecisions.mockRejectedValueOnce(
      new ApiError(403, "permission denied"),
    );
    await React.act(async () => {
      harness.session().setNote("Please check the map");
      await harness.session().saveAll();
    });
    expect(harness.session().saveError).toContain("no longer have permission");
    expect(harness.session().dirtyCount).toBe(1);
    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(harness.commitCommands).not.toHaveBeenCalled();
    await React.act(async () => harness.session().discardDraft());
    expect(harness.session().saveError).toBeNull();
  });

  it("cannot edit an identifier, reserved or unknown column, external pick or any record without permission", async () => {
    const input = { decisionsId: null, submitDecisions: true };
    const harness = await mount(input, {
      columns: [
        ...itemsPayload.columns,
        { id: "decided_by", title: "Author", value_type: "text" },
      ],
      rows: itemsPayload.rows.map((row) => ({
        ...row,
        decided_by: "Historian",
      })),
    });
    expect(
      harness.session().columns.find((column) => column.id === "decided_by")
        ?.editable,
    ).toBe(false);
    await React.act(async () => {
      harness.session().editField("seat_id", "replace");
      harness.session().editField("decided_by", "unknown");
      harness.session().editField("unexpected", "value");
      harness.session().pickFoundCandidate({
        id: "external",
        label: "Other",
        source: "live",
        lon: 12,
        lat: 34,
        distanceKm: null,
      });
      await harness.session().saveAll();
    });
    expect(harness.session().dirtyCount).toBe(0);
    harness.render({ ...input, canEdit: false });
    await React.act(async () => {
      harness.session().approve();
      harness.session().setNote("forbidden");
      harness.session().moveOrDropPin(1, 2);
      await harness.session().saveAll();
    });
    expect(harness.session().dirtyCount).toBe(0);
    expect(api.submitReviewDecisions).not.toHaveBeenCalled();
    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(harness.commitCommands).not.toHaveBeenCalled();
  });

  it("submits a unique related candidate with the chosen row in its snapshot", async () => {
    const row = { seat_id: "a", candidate_id: "c1", name: "Maslaki" };
    payloads.set("related", {
      columns: Object.keys(row).map((id) => ({
        id,
        title: id,
        value_type: "text",
      })),
      rows: [row],
    });
    const harness = await mount({
      decisionsId: null,
      candidatesId: "related",
      submitDecisions: true,
    });
    const index = harness.session().related?.index;
    if (!index) throw new Error("Missing candidate index");
    const [candidate] = relatedCandidateRows(index, "a").rows;
    if (!candidate) throw new Error("Missing candidate");
    const basedOnHash = decisionSnapshotHash([rowA], "seat_id", row);
    api.submitReviewDecisions.mockResolvedValueOnce(
      accepted("picked", {
        a: decision("a", {
          status: "picked",
          pickedCandidate: "related:c1",
          basedOnHash,
        }),
      }),
    );
    await React.act(async () => {
      harness.session().pickRelatedCandidate(candidate);
      await harness.session().saveAll();
    });
    expect(
      api.submitReviewDecisions.mock.calls[0]?.[4].changes[0],
    ).toMatchObject({
      record_key: "a",
      decision_status: "picked",
      picked_candidate: "related:c1",
      based_on_hash: basedOnHash,
    });
    expect(harness.session().items[0]).toMatchObject({
      hasNewData: false,
      isDirty: false,
    });
  });

  it("waits for the picked candidate before checking or confirming a decision", async () => {
    const row = { seat_id: "a", candidate_id: "c1", name: "Alpha" };
    const table = {
      columns: Object.keys(row).map((id) => ({
        id,
        title: id,
        value_type: "text",
      })),
      rows: [row],
    };
    publish("dec-1", {
      a: decision("a", {
        status: "picked",
        pickedCandidate: "related:c1",
        basedOnHash: decisionSnapshotHash([rowA], "seat_id", row),
      }),
    });
    payloads.set("known", table);
    const harness = await mount({
      decisionsId: "dec-1",
      candidatesId: "known",
    });
    expect(harness.session().counts.verified).toBe(1);
    const delayed = Promise.withResolvers<typeof table>();
    api.fetchArtifactJsonPayload.mockImplementationOnce(() => delayed.promise);
    harness.render({ decisionsId: "dec-1", candidatesId: "refresh" });
    expect(harness.session().loading).toBe(true);
    expect(harness.session().activeItem).toBeNull();
    expect(harness.session().counts.newData).toBe(0);
    await React.act(async () => {
      harness.session().keepDecisionForNewData();
      harness.session().approve();
      delayed.resolve(table);
    });
    await settle(() => !harness.session().loading);
    expect(harness.session().counts).toMatchObject({ verified: 1, newData: 0 });
    expect(harness.session().items[0]?.decision?.status).toBe("picked");
    expect(harness.session().items[0]?.isDirty).toBe(false);
  });

  it.each(["approve", "keep", "pin", "edit", "reject"] as const)(
    "re-reviews the displayed source without silently restoring a hidden pick (%s)",
    async (action) => {
      const row = { seat_id: "a", candidate_id: "c1", name: "Changed" };
      payloads.set("related", {
        columns: Object.keys(row).map((id) => ({
          id,
          title: id,
          value_type: "text",
        })),
        rows: [row],
      });
      const old = decision("a", {
        status: "picked",
        pickedCandidate: "related:c1",
        basedOnHash: decisionSnapshotHash([rowA], "seat_id", {
          ...row,
          name: "Original",
        }),
        fieldOverrides: { name: "Previous" },
        lon: 41,
        lat: 52,
        note: "Sheet 336",
      });
      publish("dec-1", { a: old });
      const harness = await mount({
        decisionsId: "dec-1",
        candidatesId: "related",
      });
      const current = () =>
        harness.session().items.find((item) => item.key === "a");
      expect(current()).toMatchObject({
        title: "Alpha",
        hasNewData: true,
        effectivePin: { lon: 1, lat: 2 },
      });
      await React.act(async () => {
        harness.session().selectKey("a");
        harness.session().setNote("Checked sheet 336");
      });
      expect(current()?.hasNewData).toBe(true);
      await React.act(async () => {
        const session = harness.session();
        if (action === "keep") session.keepDecisionForNewData();
        if (action === "approve") session.approve();
        if (action === "reject") session.reject();
        if (action === "pin") session.moveOrDropPin(12, 34);
        if (action === "edit") session.editField("name", "New");
      });
      expect(current()?.hasNewData).toBe(false);
      const keep = action === "keep";
      expect(current()?.decision).toMatchObject({
        pickedCandidate: keep ? "related:c1" : null,
        lon: keep ? 41 : action === "pin" ? 12 : null,
        lat: keep ? 52 : action === "pin" ? 34 : null,
        note: "Checked sheet 336",
        basedOnHash: keep
          ? decisionSnapshotHash([rowA], "seat_id", row)
          : hashA,
      });
      expect(current()?.decision?.fieldOverrides).toEqual(
        keep ? { name: "Previous" } : action === "edit" ? { name: "New" } : {},
      );
      if (action === "approve") {
        await React.act(async () => {
          await harness.session().saveAll();
        });
        const saved = api.createArtifact.mock.calls[0]?.[1] as {
          payload: { rows: Record<string, unknown>[] };
        };
        expect(saved.payload.rows[0]).toMatchObject({
          decision_status: "approved",
          picked_candidate: null,
          decision_lon: null,
          decision_lat: null,
          based_on_hash: hashA,
        });
      }
    },
  );

  it("hydrates decisions, then saves a field edit and a pin as one update", async () => {
    publish("dec-1", {
      a: decision("a", { basedOnHash: hashA, note: "checked" }),
    });
    const harness = await mount({ decisionsId: "dec-1" });
    const hydrated = harness.session();
    // Opening a queue draws no radius ring: the map stays a plain review map.
    expect(hydrated.editOverlay).not.toBeNull();
    expect(hydrated.editOverlay?.radiusKm).toBeNull();
    expect(hydrated.editOverlay).not.toHaveProperty("onRadiusKmChange");
    expect(hydrated.filter).toBe("pending");
    expect(hydrated.visibleItems.map((item) => item.key)).toEqual(["b"]);
    expect(
      hydrated.items.find((item) => item.key === "a")?.decision,
    ).toMatchObject({
      status: "approved",
      note: "checked",
    });
    expect(hydrated.conflict).toBeNull();

    await React.act(async () => {
      harness.session().selectKey("a");
      harness.session().editField("name", "Alpha edited");
      harness.session().moveOrDropPin(21, 22);
    });
    const edited = harness.session().items.find((item) => item.key === "a");
    expect(edited?.isDirty).toBe(true);
    expect(edited?.decision).toMatchObject({
      status: "manual_pin",
      fieldOverrides: { name: "Alpha edited" },
      lon: 21,
      lat: 22,
    });
    expect(edited?.effectivePin).toEqual({ lon: 21, lat: 22 });

    await React.act(async () => {
      await harness.session().saveAll();
    });

    expect(api.createArtifact).toHaveBeenCalledTimes(1);
    const body = api.createArtifact.mock.calls[0]?.[1] as {
      artifact_type: string;
      schema_version: number;
      derived_from_artifact_id: string | null;
      payload: { rows: Record<string, unknown>[] };
    };
    expect(body).toMatchObject({
      artifact_type: "table.data",
      schema_version: 1,
      derived_from_artifact_id: "dec-1",
    });
    expect(body.payload.rows).toEqual([
      expect.objectContaining({
        record_key: "a",
        decision_status: "manual_pin",
        decision_lon: 21,
        decision_lat: 22,
        field_overrides: { name: "Alpha edited" },
        based_on_hash: hashA,
        decided_by: "Ada",
      }),
    ]);
    expect(harness.commitCommands).toHaveBeenCalledTimes(1);
    expect(harness.commitCommands.mock.calls[0]?.[0]).toEqual([
      {
        kind: "update_origin",
        origin_id: "origin-1",
        update: {
          source_card_ids: null,
          value: {
            artifact_id: "art-new",
            artifact_type: "table.data",
            schema_version: 1,
            content_hash: "hashed",
          },
        },
      },
    ]);
    expect(harness.session().saving).toBe(false);
    expect(harness.session().dirtyCount).toBe(0);
    expect(harness.session().saveError).toBeNull();
  });

  it("adds a decisions origin when the port has none", async () => {
    const harness = await mount({ decisionsId: null });
    await React.act(async () => {
      harness.session().selectKey("b");
      harness.session().editField("name", "Beta edited");
      await harness.session().saveAll();
    });
    const body = api.createArtifact.mock.calls[0]?.[1] as {
      derived_from_artifact_id: string | null;
    };
    expect(body.derived_from_artifact_id).toBeNull();
    expect(harness.commitCommands.mock.calls[0]?.[0]).toMatchObject([
      {
        kind: "add_origin",
        origin: {
          to_node: "step-1",
          to_port: "decisions",
          source_card_ids: null,
          value: expect.objectContaining({ artifact_id: "art-new" }),
        },
      },
    ]);
  });

  it("merges a remote change on another key and conflicts on the same key", async () => {
    publish("dec-1", {
      a: decision("a", { basedOnHash: hashA, note: "old" }),
    });
    const harness = await mount({ decisionsId: "dec-1" });
    await React.act(async () => {
      harness.session().selectKey("b");
      harness.session().editField("name", "Beta local");
    });

    publish("dec-2", {
      a: decision("a", { basedOnHash: hashA, note: "from a teammate" }),
    });
    harness.render({ decisionsId: "dec-2" });
    await settle(
      () =>
        harness.session().items.find((item) => item.key === "a")?.decision
          ?.note === "from a teammate",
    );

    expect(harness.session().conflict).toBeNull();
    expect(
      harness.session().items.find((item) => item.key === "b"),
    ).toMatchObject({
      isDirty: true,
      decision: { fieldOverrides: { name: "Beta local" } },
    });

    await React.act(async () => {
      harness.session().selectKey("a");
      harness.session().editField("name", "Alpha local");
    });
    publish("dec-3", {
      a: decision("a", {
        status: "rejected",
        basedOnHash: hashA,
        note: "rejected remotely",
      }),
    });
    harness.render({ decisionsId: "dec-3" });
    await settle(() => harness.session().conflict?.key === "a");

    expect(harness.session().conflict?.theirs.status).toBe("rejected");
    expect(
      harness.session().items.find((item) => item.key === "a"),
    ).toMatchObject({
      isDirty: true,
      decision: { fieldOverrides: { name: "Alpha local" } },
    });
    expect(
      harness.session().items.find((item) => item.key === "b")?.isDirty,
    ).toBe(true);
  });

  it("opens on the first record the queue shows, and moves on with it", async () => {
    const harness = await mount({ decisionsId: null });
    expect(harness.session().filter).toBe("pending");
    expect(harness.session().visibleItems.map((item) => item.key)).toEqual([
      "a",
      "b",
    ]);
    expect(harness.session().activeItem?.key).toBe("a");
    expect(harness.session().activeIndex).toBe(0);

    // Rejecting takes the record out of "pending", so the queue lands on the
    // next one instead of reading "0 of 2" over a row a person can see.
    await React.act(async () => {
      harness.session().reject();
    });
    expect(harness.session().visibleItems.map((item) => item.key)).toEqual([
      "b",
    ]);
    expect(harness.session().activeItem?.key).toBe("b");
    expect(harness.session().activeIndex).toBe(0);
  });

  it("keeps the record in hand while it is being edited, and moves on only when it is settled", async () => {
    const harness = await mount({ decisionsId: null });
    expect(harness.session().activeItem?.key).toBe("a");

    // An unsaved edit is work in hand, not a decision: the record stays in
    // the pending queue and under the person's hands, so a field, a note and
    // a pin can all be set on the same record.
    await React.act(async () => {
      harness.session().editField("name", "Alpha edited");
    });
    expect(harness.session().activeItem?.key).toBe("a");
    expect(harness.session().visibleItems.map((item) => item.key)).toEqual([
      "a",
      "b",
    ]);
    expect(harness.session().counts.pending).toBe(2);
    expect(harness.session().dirtyCount).toBe(1);

    await React.act(async () => {
      harness.session().setNote("check the northern pin");
      harness.session().moveOrDropPin(21, 22);
    });
    expect(harness.session().activeItem?.key).toBe("a");
    expect(harness.session().activeItem?.isDirty).toBe(true);

    // Approve settles the record, so the queue moves on to the next one.
    await React.act(async () => {
      harness.session().approve();
    });
    expect(harness.session().activeItem?.key).toBe("b");
    expect(harness.session().visibleItems.map((item) => item.key)).toEqual([
      "b",
    ]);
  });

  it("moves on after Approve and Reject while auto-advance holds, and stays put without it", async () => {
    const harness = await mount({ decisionsId: null });
    // Under All a decided record stays in the list, so only auto-advance
    // decides whether the queue moves.
    await React.act(async () => {
      harness.session().setFilter("all");
    });
    expect(harness.session().autoAdvance).toBe(true);
    expect(harness.session().activeItem?.key).toBe("a");

    await React.act(async () => {
      harness.session().reject();
    });
    expect(harness.session().activeItem?.key).toBe("b");

    await React.act(async () => {
      harness.session().selectPrev();
      harness.session().setAutoAdvance(false);
    });
    expect(harness.session().activeItem?.key).toBe("a");
    await React.act(async () => {
      harness.session().approve();
    });
    expect(harness.session().activeItem?.key).toBe("a");
    expect(harness.session().activeItem?.decision?.status).toBe("approved");
    await React.act(async () => {
      harness.session().reject();
    });
    expect(harness.session().activeItem?.key).toBe("a");
    expect(harness.session().activeItem?.decision?.status).toBe("rejected");

    await React.act(async () => {
      harness.session().setAutoAdvance(true);
    });
    await React.act(async () => {
      harness.session().approve();
    });
    expect(harness.session().activeItem?.key).toBe("b");
  });

  it("moves the selection with the filter, and off it when the filter is empty", async () => {
    publish("dec-1", {
      a: decision("a", { basedOnHash: hashA, lon: 11, lat: 12 }),
    });
    const harness = await mount({ decisionsId: "dec-1" });
    expect(harness.session().activeItem?.key).toBe("b");

    await React.act(async () => {
      harness.session().setFilter("verified");
    });
    expect(harness.session().visibleItems.map((item) => item.key)).toEqual([
      "a",
    ]);
    expect(harness.session().activeItem?.key).toBe("a");
    expect(harness.session().activeIndex).toBe(0);

    await React.act(async () => {
      harness.session().setFilter("rejected");
    });
    expect(harness.session().visibleItems).toEqual([]);
    expect(harness.session().activeItem).toBeNull();
    expect(harness.session().activeIndex).toBe(-1);

    await React.act(async () => {
      harness.session().setFilter("all");
    });
    expect(harness.session().activeItem?.key).toBe("a");
    expect(harness.session().activeIndex).toBe(0);
  });

  it("hands the active record back to the agent with guidance, keeping evidence", async () => {
    const evidence = {
      summary: "GeoNames match for the OCR reading",
      confidence: 0.86,
      sources: [{ kind: "candidate", label: "GeoNames 12345" }],
    } as const;
    publish("dec-1", {
      a: decision("a", {
        status: "proposed",
        basedOnHash: hashA,
        pickedCandidate: "geonames",
        lon: 11,
        lat: 12,
        evidence,
      }),
    });
    const harness = await mount({ decisionsId: "dec-1" });
    // The proposal is counted apart from pending and verified.
    expect(harness.session().counts).toMatchObject({
      pending: 1,
      proposed: 1,
      handback: 0,
      verified: 0,
    });

    await React.act(async () => {
      harness.session().setFilter("proposed");
    });
    expect(harness.session().activeItem?.key).toBe("a");
    await React.act(async () => {
      harness.session().handBack("  re-check scan p. 4  ");
    });
    const item = harness.session().items.find((entry) => entry.key === "a");
    expect(item?.decision).toMatchObject({
      status: "handback",
      note: "re-check scan p. 4",
      evidence,
    });
    expect(harness.session().counts.handback).toBe(1);
    expect(harness.session().counts.proposed).toBe(0);
    expect(harness.session().dirtyCount).toBe(1);
  });

  it("approving a proposal promotes it and saves the evidence and context columns", async () => {
    const evidence = {
      summary: "GeoNames match for the OCR reading",
      confidence: 0.86,
    } as const;
    const context = {
      graph_id: "graph-1",
      view_id: "view-1",
      view_title: "Agent view",
      active_pane_id: "pane-a",
      panes: [
        {
          pane_id: "pane-a",
          candidates: null,
          filters: [],
          selection: null,
          viewport: null,
        },
      ],
    } as const;
    publish("dec-1", {
      a: decision("a", {
        status: "proposed",
        basedOnHash: hashA,
        pickedCandidate: "geonames",
        lon: 11,
        lat: 12,
        evidence,
        inspectionContext: context,
        decidedBy: "agent",
      }),
    });
    const harness = await mount({ decisionsId: "dec-1" });
    await React.act(async () => {
      harness.session().setFilter("proposed");
    });
    expect(harness.session().activeItem?.key).toBe("a");
    // The proposed pin previews on the overlay before the human decides.
    expect(harness.session().editOverlay?.activePin).toEqual({
      lon: 11,
      lat: 12,
    });

    await React.act(async () => {
      harness.session().approve();
    });
    expect(
      harness.session().items.find((item) => item.key === "a")?.decision,
    ).toMatchObject({
      status: "approved",
      evidence,
      inspectionContext: context,
    });
    expect(harness.session().counts.verified).toBe(1);
    expect(harness.session().counts.proposed).toBe(0);

    await React.act(async () => {
      await harness.session().saveAll();
    });
    expect(api.createArtifact).toHaveBeenCalledTimes(1);
    const body = api.createArtifact.mock.calls[0]?.[1] as {
      payload: {
        columns: { id: string }[];
        rows: Record<string, unknown>[];
      };
    };
    expect(body.payload.columns.map((column) => column.id)).toEqual([
      "record_key",
      "decision_status",
      "picked_candidate",
      "decision_lon",
      "decision_lat",
      "decision_note",
      "field_overrides",
      "based_on_hash",
      "decided_by",
      "decided_at",
      "evidence",
      "inspection_context",
    ]);
    expect(body.payload.rows).toEqual([
      expect.objectContaining({
        record_key: "a",
        decision_status: "approved",
        evidence,
        inspection_context: context,
        decided_by: "Ada",
      }),
    ]);
  });

  it("hands the map every decided record but the one in hand", async () => {
    publish("dec-1", {
      a: decision("a", { basedOnHash: hashA, lon: 11, lat: 12 }),
      b: decision("b", {
        status: "rejected",
        lon: 3,
        lat: 4,
        basedOnHash: computeRowSnapshotHash([rowB]),
      }),
    });
    const harness = await mount({ decisionsId: "dec-1" });
    // Nothing is pending: the queue sits on no record, and a rejection earns no
    // pin, because the place is exactly what was refused.
    expect(harness.session().activeItem).toBeNull();
    expect(harness.session().decidedPins).toEqual([
      { key: "a", lon: 11, lat: 12, status: "approved", label: "Alpha" },
    ]);

    await React.act(async () => {
      harness.session().setFilter("all");
    });
    expect(harness.session().activeItem?.key).toBe("a");
    expect(harness.session().decidedPins).toEqual([]);

    await React.act(async () => {
      harness.session().selectKey("b");
    });
    expect(harness.session().activeItem?.key).toBe("b");
    expect(harness.session().decidedPins.map((pin) => pin.key)).toEqual(["a"]);

    // A pin moved but not saved yet is an answer, so it joins the map once the
    // queue has moved off it.
    await React.act(async () => {
      harness.session().moveOrDropPin(31, 32);
      harness.session().selectKey("a");
    });
    expect(harness.session().decidedPins).toEqual([
      { key: "b", lon: 31, lat: 32, status: "manual_pin", label: "Beta" },
    ]);
  });

  it("drops an in-flight upload when the queue unmounts or returns via A -> B -> A", async () => {
    let resolveUpload!: (created: {
      artifact_id: string;
      artifact_type: string;
      schema_version: number;
      content_hash: string;
      created_at: string;
      derived_from_artifact_id: string | null;
    }) => void;
    const onSaved = vi.fn();
    const harness = await mount({
      decisionsId: null,
      graphId: "graph-a",
      onSaved,
    });
    api.createArtifact.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        }),
    );

    await React.act(async () => {
      harness.session().approve();
    });
    let savePromise!: Promise<void>;
    await React.act(async () => {
      savePromise = harness.session().saveAll();
    });

    // Bounce A -> B -> A while upload is still in flight.
    harness.render({ decisionsId: null, graphId: "graph-b", onSaved });
    harness.render({ decisionsId: null, graphId: "graph-a", onSaved });

    await React.act(async () => {
      resolveUpload({
        artifact_id: "art-stale",
        artifact_type: "table.data",
        schema_version: 1,
        content_hash: "h",
        created_at: "2026-12-09T00:00:00.000Z",
        derived_from_artifact_id: null,
      });
      await savePromise;
    });
    expect(harness.commitCommands).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();

    // Also verify unmount mid-upload never commits or calls onSaved.
    let resolveUnmountUpload!: typeof resolveUpload;
    api.createArtifact.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUnmountUpload = resolve;
        }),
    );
    await React.act(async () => {
      harness.session().approve();
    });
    let unmountSave!: Promise<void>;
    await React.act(async () => {
      unmountSave = harness.session().saveAll();
    });
    await React.act(async () => {
      root?.unmount();
      root = null;
    });
    await React.act(async () => {
      resolveUnmountUpload({
        artifact_id: "art-unmounted",
        artifact_type: "table.data",
        schema_version: 1,
        content_hash: "h",
        created_at: "2026-12-09T00:00:00.000Z",
        derived_from_artifact_id: null,
      });
      await unmountSave;
    });
    expect(harness.commitCommands).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("preserves unsaved drafts when an optimistic commit is rejected and rolls back", async () => {
    publish("dec-0", {});
    const harness = await mount({ decisionsId: "dec-0" });

    let rejectCommit!: (error: Error) => void;
    let markCommitEntered!: () => void;
    const commitEntered = new Promise<void>((resolve) => {
      markCommitEntered = resolve;
    });
    harness.commitCommands.mockImplementationOnce(() => {
      // Simulate optimistic origin arriving with our uploaded artifact before
      // the server rejects and rolls back to dec-0.
      publish("art-new", {
        a: decision("a", { basedOnHash: hashA, lon: 10, lat: 20 }),
      });
      harness.render({ decisionsId: "art-new" });
      return new Promise<void>((_resolve, reject) => {
        rejectCommit = reject;
        markCommitEntered();
      });
    });

    await React.act(async () => {
      harness.session().approve();
    });
    expect(harness.session().dirtyCount).toBe(1);

    let savePromise!: Promise<void>;
    await React.act(async () => {
      savePromise = harness.session().saveAll();
      await commitEntered;
    });

    // Wait for SWR to settle art-new (if it ever tried to hydrate, it would
    // have polluted committed state before rollback).
    await settle(() => true);

    // Server rejects and reconciliation rolls the origin back to dec-0.
    await React.act(async () => {
      rejectCommit(new Error("conflict"));
      harness.render({ decisionsId: "dec-0" });
      await savePromise;
    });

    expect(harness.session().dirtyCount).toBe(1);
    expect(harness.session().conflict).toBeNull();
    expect(harness.session().saveError).toBe("conflict");
  });

  it("aborts before commitCommands when a collaborator updates the decisions origin during upload", async () => {
    publish("dec-0", {});
    const harness = await mount({ decisionsId: "dec-0" });
    let resolveUpload!: (created: {
      artifact_id: string;
      artifact_type: string;
      schema_version: number;
      content_hash: string;
      created_at: string;
      derived_from_artifact_id: string | null;
    }) => void;
    api.createArtifact.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        }),
    );

    await React.act(async () => {
      harness.session().approve();
    });
    let savePromise!: Promise<void>;
    await React.act(async () => {
      savePromise = harness.session().saveAll();
    });

    // Peer saves dec-peer while our table is still uploading.
    publish("dec-peer", {
      b: decision("b", {
        basedOnHash: computeRowSnapshotHash([rowB]),
        lon: 30,
        lat: 40,
      }),
    });
    harness.render({ decisionsId: "dec-peer" });

    await React.act(async () => {
      resolveUpload({
        artifact_id: "art-stale-base",
        artifact_type: "table.data",
        schema_version: 1,
        content_hash: "h",
        created_at: "2026-12-09T00:00:00.000Z",
        derived_from_artifact_id: "dec-0",
      });
      await savePromise;
    });

    expect(harness.commitCommands).not.toHaveBeenCalled();
    expect(harness.session().dirtyCount).toBe(1);
    expect(harness.session().saveError).toContain("collaborator");
  });
});

describe("autoSelectQueueKey", () => {
  const items = [{ key: "a" }, { key: "b" }] as DecisionQueueItem[];

  it("opens on the first record, and stays where a person put it", () => {
    expect(autoSelectQueueKey(items, null)).toBe("a");
    expect(autoSelectQueueKey(items, "b")).toBe("b");
  });

  it("moves to the first record a person can still see", () => {
    expect(autoSelectQueueKey(items, "gone")).toBe("a");
    expect(autoSelectQueueKey([], "a")).toBeNull();
  });
});
