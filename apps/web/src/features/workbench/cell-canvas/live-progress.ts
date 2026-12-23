import { t } from "@/lib/i18n";
import type { CellNodeLiveProgress } from "./cell-contracts";

export interface ItemsProgress {
  readonly done: number;
  readonly total: number;
}

/** The newest items frame the room keeps for an instance. */
export interface ItemsFrame {
  readonly fingerprint: string;
  readonly current: number | null;
  readonly total: number | null;
}

/** The count in an items frame, when it belongs to the instance's fingerprint. */
export function itemsProgressOfFrame(
  frame: ItemsFrame | null | undefined,
  fingerprint: string | null | undefined,
): ItemsProgress | null {
  if (!frame || fingerprint == null || frame.fingerprint !== fingerprint) {
    return null;
  }
  if (frame.current === null || frame.total === null || frame.total <= 0) {
    return null;
  }
  return { done: Math.min(frame.current, frame.total), total: frame.total };
}

interface CellLiveProgressEntry {
  readonly sequence: number;
  readonly message: string;
  readonly current: number | null;
  readonly total: number | null;
  readonly fingerprint: string;
}

export interface CellLiveProgressHistory {
  /** Inner frames, newest first. */
  readonly entries: readonly CellLiveProgressEntry[];
  /** A mapped step's own count (`unit: "items"`, empty path), kept apart. */
  readonly items?: CellLiveProgressEntry | null;
}

export function liveProgressFor(
  history: CellLiveProgressHistory | undefined,
  fingerprint: string,
): CellNodeLiveProgress | null {
  const recentMessages = (history?.entries ?? [])
    .filter((entry) => entry.fingerprint === fingerprint)
    .map((entry) => ({
      sequence: entry.sequence,
      message: entry.message,
      current: entry.current,
      total: entry.total,
    }));
  // A mapped step reads "Working · 57/200" from its own count; its items'
  // inner frames stay in the trail below (§7.2).
  const items = itemsProgressOfFrame(history?.items, fingerprint);
  if (items) {
    return {
      latestMessage: t("status.working"),
      current: items.done,
      total: items.total,
      recentMessages,
    };
  }
  const latest = history?.entries[0];
  if (!latest || latest.fingerprint !== fingerprint) return null;
  return {
    latestMessage: latest.message,
    current: latest.current,
    total: latest.total,
    recentMessages,
  };
}
