import type { ArtifactOutputValue } from "@/lib/api";
import type { OutputCheck, OutputCheckWrite } from "@/lib/api/contract";

import type { CorrectionItem, ItemCorrection } from "./corrections-commands";
import { isRefSequence, outputItems } from "./review-pairing";

/**
 * Checked marks (§8.4), pure. A mark is keyed by the item's source id when
 * the output carries one, else by `index:{n}` on the list it was made on
 * (shown only while the output's `source_sequence_id` is that list), and
 * `whole` for a single output. It records the reading that was checked; any
 * other reading of the item shows as ◐ New reading.
 */

export interface ItemIdentity extends CorrectionItem {
  /** The key a mark of this item is stored under. */
  readonly key: string;
  /** The list an `index:` key belongs to. */
  readonly sourceSequenceId: string | null;
}

function stringList(value: unknown, length: number): string[] | null {
  if (!Array.isArray(value) || value.length !== length) return null;
  return value.every((entry) => typeof entry === "string")
    ? (value as string[])
    : null;
}

/** Each item of a stored output, as marks and corrections address it. */
export function itemIdentities(value: ArtifactOutputValue): ItemIdentity[] {
  const items = outputItems(value);
  if (!isRefSequence(value)) {
    return items.map((ref) => ({
      key: "whole",
      sourceSequenceId: null,
      sourceId: null,
      readingId: ref.artifact_id,
    }));
  }
  const metadata = (value.metadata ?? {}) as Record<string, unknown>;
  const sourceIds = stringList(metadata.source_item_ids, items.length);
  const sequence =
    typeof metadata.source_sequence_id === "string"
      ? metadata.source_sequence_id
      : null;
  return items.map((ref, index) => {
    const sourceId = sourceIds?.[index] ?? null;
    return {
      key: sourceId ?? `index:${index}`,
      sourceSequenceId: sourceId ? null : sequence,
      sourceId,
      readingId: ref.artifact_id,
    };
  });
}

export type MarkState = "checked" | "newReading";

export interface ItemMark {
  readonly state: MarkState;
  readonly by: string | null;
  readonly at: string;
}

/** Each item's mark, or null when it has none (or its `index:` list changed). */
export function itemMarks(
  identities: readonly ItemIdentity[],
  checks: readonly OutputCheck[],
): (ItemMark | null)[] {
  const byKey = new Map(checks.map((check) => [check.item_key, check]));
  return identities.map((identity) => {
    const check = byKey.get(identity.key);
    if (!check) return null;
    if (
      identity.key.startsWith("index:") &&
      (check.source_sequence_id ?? null) !== identity.sourceSequenceId
    ) {
      return null;
    }
    return {
      state:
        check.seen_artifact_id === identity.readingId
          ? "checked"
          : "newReading",
      by: check.checked_by?.display_name ?? null,
      at: check.checked_at,
    };
  });
}

/** The write that marks an item as checked on `readingId`, or removes its mark (null). */
export function checkWrite(
  identity: ItemIdentity,
  seen: string | null,
): OutputCheckWrite {
  return {
    item_key: identity.key,
    seen_artifact_id: seen,
    ...(identity.key.startsWith("index:")
      ? { source_sequence_id: identity.sourceSequenceId }
      : {}),
  };
}

/** The item indexes each mark-based filter walks. */
export interface ReviewSubsets {
  readonly notChecked: readonly number[];
  readonly corrected: readonly number[];
  readonly newReading: readonly number[];
}

export const EMPTY_SUBSETS: ReviewSubsets = {
  notChecked: [],
  corrected: [],
  newReading: [],
};

export function reviewSubsets(
  marks: readonly (ItemMark | null)[],
  corrections: readonly (ItemCorrection | null)[],
): ReviewSubsets {
  const notChecked: number[] = [];
  const corrected: number[] = [];
  const newReading: number[] = [];
  marks.forEach((mark, index) => {
    const correction = corrections[index] ?? null;
    if (mark?.state !== "checked") notChecked.push(index);
    if (correction) corrected.push(index);
    if (mark?.state === "newReading" || correction?.newReading) {
      newReading.push(index);
    }
  });
  return { notChecked, corrected, newReading };
}

/** Marks on one entry of the strip. */
export interface StripMarks {
  readonly corrected: boolean;
  readonly checked: boolean;
  readonly newReading: boolean;
}

export function stripMarks(
  mark: ItemMark | null,
  correction: ItemCorrection | null,
): StripMarks {
  return {
    corrected: correction !== null,
    checked: mark?.state === "checked",
    newReading: mark?.state === "newReading" || Boolean(correction?.newReading),
  };
}
