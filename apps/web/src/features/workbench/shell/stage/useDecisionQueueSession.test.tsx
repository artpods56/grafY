// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef, SubmitReviewDecisionsResponse } from "@/lib/api";
import { ApiError } from "@/lib/api/client";
import { stringifyLosslessJson } from "@/lib/lossless-json";
import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";

import {
  IDLE_REVIEW_CELL,
  reduceReviewCellEdit,
} from "../../artifacts/artifact-renderers/table/review-cell-edit";
import type { RecordDecision } from "../../artifacts/presentation/shared-record-edit-reducer";
import { relatedReflectionFor } from "./DecisionQueueBridge";
import {
  relatedCandidateRows,
  relatedCandidatesPhase,
} from "./related-candidates-model";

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
  listReviewDecisions: vi.fn(),
  submitReviewDecisions:
    vi.fn<typeof import("@/lib/api/reviews").submitReviewDecisions>(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  fetchArtifactJsonPayload: api.fetchArtifactJsonPayload,
  createArtifact: api.createArtifact,
}));
vi.mock("@/lib/api/reviews", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/reviews")>()),
  listReviewDecisions: api.listReviewDecisions,
  submitReviewDecisions: api.submitReviewDecisions,
}));

const payloads = new Map<string, Record<string, unknown> | string>();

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
    pickedCandidateSource: null,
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
const hashA = "a".repeat(64);
const hashB = "b".repeat(64);
const relatedHash = "c".repeat(64);

const itemsPayload = {
  columns: [
    { id: "seat_id", title: "Seat", value_type: "text" },
    { id: "name", title: "Name", value_type: "text" },
    { id: "longitude", title: "Longitude", value_type: "number" },
    { id: "latitude", title: "Latitude", value_type: "number" },
  ],
  rows: [rowA, rowB],
};

const candidateIdColumn = {
  id: "candidate_id",
  title: "ID",
  value_type: "text",
};

const savedRecords = new Map<string, Record<string, RecordDecision>>();
function publish(id: string, decisions: Record<string, RecordDecision>) {
  savedRecords.set(id, decisions);
}

interface HarnessProps {
  decisionsId: string | null;
  groupCandidateIds?: string[];
  relatedKeys?: string[][];
  useMode?: boolean;
  canEdit?: boolean;
  candidatesId?: string;
  originId?: string;
  graphId?: string | null;
  onSaved?: () => void;
}

function SessionProbe({
  decisionsId,
  groupCandidateIds,
  useMode,
  canEdit = true,
  candidatesId,
  originId = "origin-1",
  graphId = "graph-1",
  onSaved,
  onSession,
}: HarnessProps & {
  onSession: (session: UseDecisionQueueSessionResult) => void;
}) {
  const session = useDecisionQueueSession({
    workspaceId: "ws",
    projectId: "proj-1",
    graphId,
    nodeId: "step-1",
    nodeConfig: {
      mode: groupCandidateIds ? "candidate_groups" : "single_row",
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
    useMode,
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
    savedRecords.clear();
    vi.clearAllMocks();
  });

  async function mount(
    initial: HarnessProps,
    items: Record<string, unknown> = itemsPayload,
  ) {
    payloads.set("items-1", items);
    api.fetchArtifactJsonPayload.mockImplementation(
      async (
        _workspace: string,
        id: string,
        _signal,
        parseJson = JSON.parse,
      ) => {
        const payload = payloads.get(id);
        if (!payload) throw new Error(`missing ${id}`);
        return typeof payload === "string" ? parseJson(payload) : payload;
      },
    );
    api.submitReviewDecisions.mockImplementation(
      async (_w, _p, _g, _n, body) => ({
        room_epoch: "epoch",
        collaboration_sequence: 123,
        decisions_artifact_id: "dec-new",
        content_hash: "server",
        decisions: body.changes.map((change) => ({
          ...change,
          needs_review: false,
          decided_by: "Ada",
          decided_at: "2026-12-10",
        })),
      }),
    );

    let latest: UseDecisionQueueSessionResult | null = null;
    const cache = new Map();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const render = (props: HarnessProps) => {
      const mounted = root;
      if (!mounted) return;
      api.listReviewDecisions.mockImplementation(async () => ({
        items_artifact_id: "items-1",
        candidates_artifact_id: props.candidatesId ?? null,
        decisions_artifact_id: props.decisionsId,
        decisions: props.decisionsId
          ? accepted(
              props.decisionsId,
              savedRecords.get(props.decisionsId) ?? {},
            ).decisions
          : [],
        item_keys: props.groupCandidateIds ? ["a", "a"] : ["a", "b"],
        group_candidate_ids: props.groupCandidateIds ?? [],
        related_candidate_keys: props.relatedKeys ?? [["a", "c1"]],
        evidence_hashes: {
          a: { item: hashA, related: { c1: relatedHash, c2: "d".repeat(64) } },
          b: { item: hashB, related: {} },
        },
      }));
      React.act(() => {
        mounted.render(
          <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
            <SessionProbe
              {...props}
              onSession={(session) => {
                latest = session;
              }}
            />
          </SWRConfig>,
        );
      });
    };
    await React.act(async () => render(initial));
    if (!latest) throw new Error("session did not mount");
    return {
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
      room_epoch: "epoch",
      collaboration_sequence: 1,
      decisions: Object.values(records).map((record) => ({
        record_key: record.key,
        decision_status: record.status,
        decision_note: record.note,
        picked_candidate: record.pickedCandidate,
        picked_candidate_source: record.pickedCandidateSource,
        evidence: record.evidence
          ? { ...record.evidence, sources: record.evidence.sources ?? [] }
          : null,
        inspection_context: record.inspectionContext,
        based_on_hash: record.basedOnHash,
        decision_lon: record.lon,
        decision_lat: record.lat,
        field_overrides: record.fieldOverrides,
        decided_at: record.decidedAt,
        decided_by: record.decidedBy,
        needs_review:
          record.basedOnHash !==
          (record.pickedCandidateSource === "related"
            ? relatedHash
            : record.key === "a"
              ? hashA
              : hashB),
      })),
    };
  }

  it("submits only changed decisions, preserves server attribution and ignores older room echoes", async () => {
    const onSaved = vi.fn();
    const base = { decisionsId: null, useMode: true, onSaved };
    const harness = await mount(base);
    const a = decision("a", { basedOnHash: hashA, decidedBy: "Viktoria" });
    const b = decision("b", {
      basedOnHash: hashB,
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
            picked_candidate_source: null,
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

    expect(onSaved).not.toHaveBeenCalled();
  });

  it("submits a reset only for the chosen record and never prunes unrelated orphans in Use", async () => {
    const orphan = decision("orphan");
    publish("old", { a: decision("a", { basedOnHash: hashA }), orphan });
    const harness = await mount({ decisionsId: "old", useMode: true });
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

  it.each([true, false])(
    "preserves stale evidence when only annotating a decision (Use = %s)",
    async (useMode) => {
      const basedOnHash = "d".repeat(64);
      const prior = decision("a", { basedOnHash });
      publish("old", { a: prior });
      const harness = await mount({
        decisionsId: "old",
        useMode,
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

  it.each([false, true])(
    "retains a draft after a 409 and requires conflict resolution before resubmitting (Use = %s)",
    async (useMode) => {
      const base = { decisionsId: null, useMode };
      const harness = await mount(base);
      api.submitReviewDecisions.mockRejectedValueOnce(
        new ApiError(409, "internal details"),
      );
      await React.act(async () => {
        harness.session().editField("name", "Maslaki");
        await harness.session().saveAll();
      });
      expect(harness.session().saveError).toContain(
        "Your edits are still here",
      );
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
    },
  );

  it("keeps a note in progress when another reviewer resets the row during the POST", async () => {
    publish("old", { a: decision("a", { basedOnHash: hashA }) });
    const harness = await mount({ decisionsId: "old", useMode: true });
    const pending = Promise.withResolvers<SubmitReviewDecisionsResponse>();
    api.submitReviewDecisions.mockReturnValueOnce(pending.promise);
    let save: Promise<void> | undefined;
    await React.act(async () => {
      harness.session().selectKey("a");
      harness.session().setNote("Check parish register");
      save = harness.session().saveAll();
    });
    publish("reset", {});
    harness.render({ decisionsId: "reset", useMode: true });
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
    const harness = await mount({ decisionsId: null, useMode: true });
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

    await React.act(async () => harness.session().discardDraft());
    expect(harness.session().saveError).toBeNull();
  });

  it("cannot edit an identifier, reserved or unknown column, external pick or any record without permission", async () => {
    const input = { decisionsId: null, useMode: true };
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
  });

  it("keeps local corrections when a lookup replaces a related choice with a pin", async () => {
    publish("old", {
      a: decision("a", {
        status: "picked",
        pickedCandidate: "c1",
        pickedCandidateSource: "related",
        basedOnHash: relatedHash,
      }),
    });
    const harness = await mount({ decisionsId: "old" });
    await React.act(async () => {
      harness.session().selectKey("a");
      harness.session().editField("name", "Corrected");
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
    expect(
      api.submitReviewDecisions.mock.calls[0]?.[4].changes[0],
    ).toMatchObject({
      decision_status: "manual_pin",
      picked_candidate: null,
      picked_candidate_source: null,
      decision_lon: 12,
      decision_lat: 34,
      field_overrides: { name: "Corrected" },
      based_on_hash: hashA,
    });
  });

  it.each([
    { type: "integer", lon: 3, lat: 4, edit: 53 },
    { type: "decimal", lon: "3.00", lat: "4.00", edit: "53.00" },
  ])(
    "keeps a grouped candidate's $type override free of floating-point replacements",
    async ({ type, lon, lat, edit }) => {
      const harness = await mount(
        { decisionsId: null, groupCandidateIds: ["first", "second"] },
        {
          columns: itemsPayload.columns.map((column) =>
            column.value_type === "number"
              ? { ...column, value_type: type }
              : column,
          ),
          rows: [
            { ...rowA, longitude: null, latitude: null },
            { ...rowB, seat_id: "a", longitude: lon, latitude: lat },
          ],
        },
      );

      await React.act(async () => {
        harness.session().pickCandidate("second");
        harness.session().editField("longitude", edit);
        await harness.session().saveAll();
      });

      const change = api.submitReviewDecisions.mock.calls[0]?.[4].changes[0];
      expect(change).toMatchObject({
        picked_candidate: "second",
        decision_lon: null,
        decision_lat: null,
        field_overrides: { longitude: edit },
      });
      expect(harness.session().items[0]?.effectivePin).toEqual({
        lon: 53,
        lat: 4,
      });
    },
  );

  it.each([
    { type: "number", longitude: null, latitude: null },
    { type: "number", longitude: 5, latitude: null },
    { type: "number", longitude: null, latitude: 6 },
    { type: "integer", longitude: 5, latitude: 6 },
    { type: "decimal", longitude: "5.00", latitude: "6.00" },
  ])(
    "protects the related $type point ($longitude, $latitude) from edits and item defaults",
    async ({ type, longitude, latitude }) => {
      const columns = itemsPayload.columns.map((column) =>
        column.value_type === "number"
          ? { ...column, value_type: type }
          : column,
      );
      payloads.set("related", {
        columns: [...columns, candidateIdColumn],
        rows: [{ seat_id: "a", candidate_id: "c1", longitude, latitude }],
      });
      const harness = await mount(
        { decisionsId: null, candidatesId: "related" },
        {
          columns,
          rows:
            type === "decimal"
              ? [{ ...rowA, longitude: "1.00", latitude: "2.00" }]
              : itemsPayload.rows,
        },
      );
      const candidates = relatedCandidateRows(
        harness.session().related!.index!,
        "a",
      );

      React.act(() =>
        harness.session().pickRelatedCandidate(candidates.rows[0]!),
      );
      const { phase } = relatedCandidatesPhase({
        item: harness.session().activeItem,
        loading: false,
        error: null,
        candidates,
      });
      const editable = harness
        .session()
        .columns.filter((column) => column.editable)
        .map((column) => column.id);

      expect(editable).toEqual(["name"]);
      expect(phase).toMatchObject({
        notice: expect.stringContaining("Coordinates are read-only"),
      });

      await React.act(async () => {
        harness
          .session()
          .editField("longitude", type === "decimal" ? "53.00" : 53);
        harness.session().editField("name", "Corrected");
        await harness.session().saveAll();
      });

      const change = api.submitReviewDecisions.mock.calls[0]?.[4].changes[0];
      expect(change?.decision_lat).toBeNull();
      expect(change?.decision_lon).toBeNull();
      expect(change?.field_overrides).toEqual({ name: "Corrected" });
      expect(harness.session().items[0]?.effectivePin).toEqual(
        longitude === null || latitude === null ? null : { lon: 5, lat: 6 },
      );
    },
  );

  it("drops previous coordinate edits on a pick and unlocks a complete number pair", async () => {
    payloads.set("related", {
      columns: [...itemsPayload.columns, candidateIdColumn],
      rows: [
        { seat_id: "a", candidate_id: "c1", longitude: 5, latitude: null },
        { seat_id: "a", candidate_id: "c2", longitude: 5, latitude: 6 },
      ],
    });
    const harness = await mount({
      decisionsId: null,
      candidatesId: "related",
      relatedKeys: [
        ["a", "c1"],
        ["a", "c2"],
      ],
    });
    const [partial, complete] = relatedCandidateRows(
      harness.session().related!.index!,
      "a",
    ).rows;

    React.act(() => {
      harness.session().editField("longitude", 12);
      harness.session().pickRelatedCandidate(partial!);
    });

    expect(harness.session().activeItem?.decision?.fieldOverrides).toEqual({});
    expect(harness.session().activeItem?.effectivePin).toBeNull();

    await React.act(async () => {
      harness.session().pickRelatedCandidate(complete!);
      harness.session().editField("latitude", 54);
      await harness.session().saveAll();
    });

    const change = api.submitReviewDecisions.mock.calls[0]?.[4].changes[0];
    expect(change).toMatchObject({
      picked_candidate: "c2",
      decision_lon: 5,
      decision_lat: 54,
    });
    expect(change?.field_overrides).toEqual({ latitude: 54 });
  });

  it("edits JSON from the related row without reloading the item's cell", async () => {
    const columns = [
      ...itemsPayload.columns,
      { id: "meta", title: "Meta", value_type: "json" },
    ];
    const relatedColumns = [...columns, candidateIdColumn];
    payloads.set(
      "related",
      `{"columns":${JSON.stringify(relatedColumns)},"rows":[
      {"seat_id":"b","candidate_id":"c1","meta":{"id":2}},
      {"seat_id":"a","candidate_id":"c1","meta":{"id":9007199254740993,"label":"Chosen"}}
    ]}`,
    );
    const harness = await mount(
      {
        decisionsId: null,
        candidatesId: "related",
        relatedKeys: [
          ["b", "c1"],
          ["a", "c1"],
        ],
      },
      { columns, rows: [{ ...rowA, meta: { id: 1 } }, rowB] },
    );
    const candidate = relatedCandidateRows(
      harness.session().related!.index!,
      "a",
    ).rows[0]!;
    React.act(() => harness.session().pickRelatedCandidate(candidate));
    const { activeItem, related } = harness.session();
    const value = relatedReflectionFor(activeItem!, related)?.meta;

    const opened = runEffectReducer(reduceReviewCellEdit, IDLE_REVIEW_CELL, {
      type: "begin",
      source: {
        key: "a",
        artifactId: "items-1",
        rowIndex: 0,
        columnId: "meta",
        valueType: "json",
        value,
      },
    });

    expect(opened.effects).toEqual([]);
    if (opened.state.kind !== "editing") throw new Error("Missing editor");
    const text = opened.state.text.replace("Chosen", "Corrected");

    const result = runEffectSequence(reduceReviewCellEdit, opened.state, [
      { type: "draft", text },
      { type: "commit" },
    ]);

    const edit = result.effects[0];
    if (edit?.type !== "edit") throw new Error("Missing edit");
    expect(stringifyLosslessJson(edit.value)).toBe(
      '{"id":9007199254740993,"label":"Corrected"}',
    );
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
      useMode: true,
    });
    const index = harness.session().related?.index;
    if (!index) throw new Error("Missing candidate index");
    const [candidate] = relatedCandidateRows(index, "a").rows;
    if (!candidate) throw new Error("Missing candidate");
    const basedOnHash = relatedHash;
    api.submitReviewDecisions.mockResolvedValueOnce(
      accepted("picked", {
        a: decision("a", {
          status: "picked",
          pickedCandidate: "c1",
          pickedCandidateSource: "related",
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
      picked_candidate: "c1",
      picked_candidate_source: "related",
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
        pickedCandidate: "c1",
        pickedCandidateSource: "related",
        basedOnHash: relatedHash,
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
        pickedCandidate: "c1",
        pickedCandidateSource: "related",
        basedOnHash: "e".repeat(64),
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
        pickedCandidate: keep ? "c1" : null,
        pickedCandidateSource: keep ? "related" : null,
        lon: keep ? 41 : action === "pin" ? 12 : null,
        lat: keep ? 52 : action === "pin" ? 34 : null,
        note: "Checked sheet 336",
        basedOnHash: keep ? relatedHash : hashA,
      });
      expect(current()?.decision?.fieldOverrides).toEqual(
        keep ? { name: "Previous" } : action === "edit" ? { name: "New" } : {},
      );
      if (action === "approve") {
        await React.act(async () => {
          await harness.session().saveAll();
        });
        expect(
          api.submitReviewDecisions.mock.calls[0]?.[4].changes[0],
        ).toMatchObject({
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

    expect(api.createArtifact).not.toHaveBeenCalled();
    expect(api.submitReviewDecisions.mock.calls[0]?.[4]).toEqual({
      expected_decisions_artifact_id: "dec-1",
      reset_keys: [],
      changes: [
        expect.objectContaining({
          record_key: "a",
          decision_status: "manual_pin",
          decision_lon: 21,
          decision_lat: 22,
          field_overrides: { name: "Alpha edited" },
          based_on_hash: hashA,
        }),
      ],
    });
    expect(harness.session().saving).toBe(false);
    expect(harness.session().dirtyCount).toBe(0);
    expect(harness.session().saveError).toBeNull();
  });

  it("submits against a null base on first save in Edit", async () => {
    const harness = await mount({ decisionsId: null });
    await React.act(async () => {
      harness.session().selectKey("b");
      harness.session().editField("name", "Beta edited");
      await harness.session().saveAll();
    });
    expect(api.submitReviewDecisions.mock.calls[0]?.[4]).toMatchObject({
      expected_decisions_artifact_id: null,
      changes: [{ record_key: "b", based_on_hash: hashB }],
    });
  });

  it("prunes orphans through the delta endpoint in Edit", async () => {
    publish("old", { orphan: decision("orphan") });
    const harness = await mount({ decisionsId: "old" });
    await React.act(async () => {
      harness.session().pruneOrphans();
      await harness.session().saveAll();
    });
    expect(api.submitReviewDecisions.mock.calls[0]?.[4]).toEqual({
      expected_decisions_artifact_id: "old",
      changes: [],
      reset_keys: ["orphan"],
    });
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
        pickedCandidateSource: "group",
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

  it("approval leaves the proposal evidence and context on the server", async () => {
    const evidence = {
      summary: "GeoNames match for the OCR reading",
      confidence: 0.86,
      sources: [],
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
        pickedCandidateSource: "group",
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
    const change = api.submitReviewDecisions.mock.calls[0]?.[4].changes[0];
    expect(change).toMatchObject({
      record_key: "a",
      decision_status: "approved",
      based_on_hash: hashA,
    });
    expect(change).not.toHaveProperty("evidence");
    expect(change).not.toHaveProperty("inspection_context");
  });

  it("hands the map every decided record but the one in hand", async () => {
    publish("dec-1", {
      a: decision("a", { basedOnHash: hashA, lon: 11, lat: 12 }),
      b: decision("b", {
        status: "rejected",
        lon: 3,
        lat: 4,
        basedOnHash: hashB,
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

  it.each(["unmount", "switch"])(
    "ignores a late response after %s",
    async (action) => {
      const onSaved = vi.fn();
      const harness = await mount({
        decisionsId: null,
        graphId: "graph-a",
        onSaved,
      });
      const pending = Promise.withResolvers<SubmitReviewDecisionsResponse>();
      api.submitReviewDecisions.mockReturnValueOnce(pending.promise);
      let save!: Promise<void>;
      await React.act(async () => {
        harness.session().approve();
        save = harness.session().saveAll();
      });
      if (action === "switch") {
        harness.render({ decisionsId: null, graphId: "graph-b", onSaved });
        harness.render({ decisionsId: null, graphId: "graph-a", onSaved });
      } else {
        await React.act(async () => {
          root?.unmount();
          root = null;
        });
      }
      await React.act(async () => {
        pending.resolve(accepted("stale", {}));
        await save;
      });
      expect(onSaved).not.toHaveBeenCalled();
    },
  );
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
