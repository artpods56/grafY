import {
  type CheckpointProjectResponse,
  type CollaborativeHead,
  type ProjectCheckpoint,
  type ProjectCheckpointSummary,
} from "@/lib/api";
import {
  checkpointProject,
  getCollaborativeHead,
  restoreProjectCheckpoint,
} from "@/lib/api/projects";

/**
 * Version history (F17), the pure part: the list grouped by day, the summary
 * and the diff against now (by Graph and node ids, client-side), and the
 * checkpoint-then-restore steps.
 */

type ProjectDocument = ProjectCheckpoint["document"];

export interface VersionEntry {
  readonly revision: number;
  readonly createdAt: string;
  /** The head's own revision: what everyone sees now. */
  readonly current: boolean;
}

export interface VersionDay {
  /** A calendar day key, `YYYY-MM-DD` in local time. */
  readonly day: string;
  readonly entries: readonly VersionEntry[];
}

function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Whether the head has nothing past its last checkpoint. */
export function headIsCheckpointed(
  head: Pick<
    CollaborativeHead,
    "checkpoint_sequence" | "collaboration_sequence"
  >,
): boolean {
  return head.checkpoint_sequence >= head.collaboration_sequence;
}

/**
 * Versions newest first, grouped by local day. "Current" marks the head's
 * revision only while the head is checkpointed; with edits past it, no
 * listed version is what everyone sees.
 */
export function groupVersions(
  checkpoints: readonly ProjectCheckpointSummary[],
  head: Pick<
    CollaborativeHead,
    "checkpoint_revision" | "checkpoint_sequence" | "collaboration_sequence"
  > | null,
): VersionDay[] {
  const currentRevision =
    head && headIsCheckpointed(head) ? head.checkpoint_revision : null;
  const sorted = [...checkpoints].sort((a, b) => b.revision - a.revision);
  const days: { day: string; entries: VersionEntry[] }[] = [];
  for (const checkpoint of sorted) {
    const day = dayKey(new Date(checkpoint.created_at));
    let group = days[days.length - 1];
    if (!group || group.day !== day) {
      group = { day, entries: [] };
      days.push(group);
    }
    group.entries.push({
      revision: checkpoint.revision,
      createdAt: checkpoint.created_at,
      current: checkpoint.revision === currentRevision,
    });
  }
  return days;
}

/** "today", "yesterday" or the day itself, relative to `now`. */
export function dayRelation(
  day: string,
  now: Date = new Date(),
): "today" | "yesterday" | "earlier" {
  if (day === dayKey(now)) return "today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  return day === dayKey(yesterday) ? "yesterday" : "earlier";
}

export interface VersionSummary {
  readonly graphs: number;
  readonly steps: number;
}

export function summarizeDocument(document: ProjectDocument): VersionSummary {
  return {
    graphs: document.graphs.length,
    steps: document.graphs.reduce(
      (total, graph) => total + graph.document.nodes.length,
      0,
    ),
  };
}

export interface VersionDiff {
  /** In the version, not now: restoring brings them back. */
  readonly stepsAdded: number;
  /** Now, not in the version: restoring takes them away. */
  readonly stepsRemoved: number;
  readonly graphsAdded: number;
  readonly graphsRemoved: number;
}

function stepIds(document: ProjectDocument): Set<string> {
  const ids = new Set<string>();
  for (const graph of document.graphs) {
    for (const node of graph.document.nodes) ids.add(`${graph.id}/${node.id}`);
  }
  return ids;
}

function countMissing(from: Set<string>, in_: Set<string>): number {
  let count = 0;
  for (const id of from) if (!in_.has(id)) count += 1;
  return count;
}

/**
 * The selected version compared with now, by Graph ids and by node ids within
 * a Graph: what the version has that now lacks is "added", and the reverse
 * "removed", so the sentence says what a restore would change.
 */
export function diffVersion(
  version: ProjectDocument,
  now: ProjectDocument,
): VersionDiff {
  const versionGraphs = new Set(version.graphs.map((graph) => graph.id));
  const nowGraphs = new Set(now.graphs.map((graph) => graph.id));
  const versionSteps = stepIds(version);
  const nowSteps = stepIds(now);
  return {
    stepsAdded: countMissing(versionSteps, nowSteps),
    stepsRemoved: countMissing(nowSteps, versionSteps),
    graphsAdded: countMissing(versionGraphs, nowGraphs),
    graphsRemoved: countMissing(nowGraphs, versionGraphs),
  };
}

export function diffIsEmpty(diff: VersionDiff): boolean {
  return (
    diff.stepsAdded === 0 &&
    diff.stepsRemoved === 0 &&
    diff.graphsAdded === 0 &&
    diff.graphsRemoved === 0
  );
}

export interface RestoreApi {
  readonly getHead: typeof getCollaborativeHead;
  readonly checkpoint: typeof checkpointProject;
  readonly restore: typeof restoreProjectCheckpoint;
}

const LIVE_API: RestoreApi = {
  getHead: getCollaborativeHead,
  checkpoint: checkpointProject,
  restore: restoreProjectCheckpoint,
};

/**
 * Restore `revision` the way F17 promises: first checkpoint now (skipped when
 * the head is already checkpointed), then restore with the epoch and sequence
 * that checkpoint returned. The room's epoch reset rehydrates every tab.
 */
export async function restoreVersion(
  workspaceId: string,
  projectId: string,
  revision: number,
  api: RestoreApi = LIVE_API,
): Promise<CheckpointProjectResponse> {
  let head: Pick<CollaborativeHead, "room_epoch" | "collaboration_sequence"> =
    await api.getHead(workspaceId, projectId);
  const live = head as CollaborativeHead;
  if (!headIsCheckpointed(live)) {
    const saved = await api.checkpoint(workspaceId, projectId, {
      expected_room_epoch: live.room_epoch,
      expected_sequence: live.collaboration_sequence,
    });
    head = saved.head;
  }
  return api.restore(workspaceId, projectId, revision, {
    expected_room_epoch: head.room_epoch,
    expected_sequence: head.collaboration_sequence,
  });
}
