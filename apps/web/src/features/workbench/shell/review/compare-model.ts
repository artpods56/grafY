/**
 * Compare across runs (§7.6), pure: a step's output history (B7) as Compare ▾
 * choices, the settings that differ between two entries named by their
 * schema titles (never raw keys), and the alignment of an earlier list with
 * the current one by source item id, falling back to position.
 */

import type { ArtifactOutputValue, ArtifactRef } from "@/lib/api";
import type { InstanceHistoryEntry } from "@/lib/api/contract";
import { formatDate, LOCALE, t } from "@/lib/i18n";

import { itemIdentities } from "./checks-model";
import { outputItems } from "./review-pairing";

/** The URL's `compare` value for "the output before this one". */
export const COMPARE_PREVIOUS = "previous";

/** The settings an entry was made with, as the API records them (B7). */
export interface SettingsSnapshot {
  readonly operatorId: string | null;
  readonly config: Readonly<Record<string, unknown>>;
  readonly engines: readonly {
    readonly input: string;
    readonly operatorId: string | null;
    readonly config: Readonly<Record<string, unknown>>;
  }[];
}

/** Names for settings: a step's title and its fields' schema titles. */
export interface SettingsNames {
  readonly operatorTitle: (operatorId: string) => string | null;
  /** The schema title of `field` on `operatorId`'s config, if it has one. */
  readonly fieldTitle: (operatorId: string, field: string) => string | null;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Reads the `settings` of a history entry; null when none was recorded. */
export function settingsSnapshot(
  settings: Readonly<Record<string, unknown>> | null | undefined,
): SettingsSnapshot | null {
  if (!settings) return null;
  const engines = Array.isArray(settings.engines) ? settings.engines : [];
  return {
    operatorId:
      typeof settings.operator_id === "string" ? settings.operator_id : null,
    config: record(settings.config),
    engines: engines.map((engine) => {
      const value = record(engine);
      return {
        input: typeof value.input === "string" ? value.input : "",
        operatorId:
          typeof value.operator_id === "string" ? value.operator_id : null,
        config: record(value.config),
      };
    }),
  };
}

const VALUE_MAX = 32;

/** History contains the public configuration recorded for that output. */
function settingValue(value: unknown): string {
  if (value === null || value === undefined || value === "") {
    return t("review.compare.unset");
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Keep the first difference in view, even after a long common prefix. */
function changeExcerpt({ from, to }: SettingChange) {
  let offset = 0;
  while (offset < from.length && from[offset] === to[offset]) offset++;
  const start = offset < VALUE_MAX - 1 ? 0 : offset - Math.floor(VALUE_MAX / 2);
  function excerpt(value: string) {
    if (value.length <= VALUE_MAX) return value;
    const prefix = start ? "…" : "";
    const end = start + VALUE_MAX - prefix.length;
    return (
      prefix +
      (end < value.length
        ? value.slice(start, end - 1) + "…"
        : value.slice(start))
    );
  }
  return { from: excerpt(from), to: excerpt(to) };
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** "Prompt" from a schema title, or the key spaced out when it has none. */
function fieldName(
  names: SettingsNames,
  operatorId: string | null,
  key: string,
): string {
  return (
    (operatorId ? names.fieldTitle(operatorId, key) : null) ??
    key.replaceAll("_", " ")
  );
}

export interface SettingChange {
  readonly field: string;
  readonly from: string;
  readonly to: string;
}

function configChanges(
  earlier: Readonly<Record<string, unknown>>,
  now: Readonly<Record<string, unknown>>,
  operatorId: string | null,
  names: SettingsNames,
): SettingChange[] {
  const keys = [...new Set([...Object.keys(earlier), ...Object.keys(now)])];
  return keys
    .filter((key) => !same(earlier[key], now[key]))
    .map((key) => ({
      field: fieldName(names, operatorId, key),
      from: settingValue(earlier[key]),
      to: settingValue(now[key]),
    }));
}

/**
 * What differs between the settings an earlier output was made with and
 * the current ones: the step's own fields, then each engine's (a changed
 * engine reads "Engine: Mistral OCR → OpenAI"). Missing snapshots return null.
 * Only two comparable snapshots can produce an empty list.
 */
export function settingsChanges(
  earlier: SettingsSnapshot | null,
  now: SettingsSnapshot | null,
  names: SettingsNames,
): SettingChange[] | null {
  if (!earlier || !now) return null;
  const changes = configChanges(
    earlier.config,
    now.config,
    now.operatorId ?? earlier.operatorId,
    names,
  );
  const inputs = [
    ...new Set([
      ...earlier.engines.map((engine) => engine.input),
      ...now.engines.map((engine) => engine.input),
    ]),
  ];
  for (const input of inputs) {
    const before = earlier.engines.find((engine) => engine.input === input);
    const after = now.engines.find((engine) => engine.input === input);
    if (before?.operatorId !== after?.operatorId) {
      const title = (id: string | null | undefined) =>
        id ? (names.operatorTitle(id) ?? id) : t("review.compare.unset");
      changes.push({
        field: t("review.compare.engine"),
        from: title(before?.operatorId),
        to: title(after?.operatorId),
      });
      continue;
    }
    changes.push(
      ...configChanges(
        before?.config ?? {},
        after?.config ?? {},
        after?.operatorId ?? null,
        names,
      ),
    );
  }
  return changes;
}

/** How many changes a one-line summary names before "+2 more". */
const SUMMARY_MAX = 2;

/** "Model: gpt-4.1-mini → gemma-4", or "Model: gpt-4.1-mini" (earlier only). */
export function changesSummary(
  changes: readonly SettingChange[] | null,
  {
    earlierOnly = false,
    full = false,
  }: { earlierOnly?: boolean; full?: boolean } = {},
): string {
  if (changes === null) return t("review.compare.unavailable");
  const visible = full ? changes : changes.slice(0, SUMMARY_MAX);
  const shown = visible.map((change) => {
    const { from, to } = full ? change : changeExcerpt(change);
    return earlierOnly
      ? t("review.compare.value", { field: change.field, value: from })
      : t("review.compare.change", { field: change.field, from, to });
  });
  const rest = changes.length - shown.length;
  if (rest > 0) shown.push(t("review.compare.more", { count: rest }));
  return shown.join(", ");
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** "14:02" today, "Yesterday 09:30", else the calendar day. */
export function formatWhen(
  date: string | number | Date,
  now: number | Date = Date.now(),
): string {
  const then = new Date(date);
  const reference = new Date(now);
  const time = new Intl.DateTimeFormat(LOCALE, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(then);
  if (sameDay(then, reference)) return time;
  const yesterday = new Date(reference);
  yesterday.setDate(reference.getDate() - 1);
  if (sameDay(then, yesterday)) return t("review.compare.yesterday", { time });
  return formatDate(then);
}

/** "you", a member's name, or null when nobody is recorded. */
export function entryWho(
  entry: Pick<InstanceHistoryEntry, "started_by">,
  currentUserId: string | null,
): string | null {
  const starter = entry.started_by;
  if (!starter) return null;
  if (currentUserId && starter.id === currentUserId) {
    return t("review.compare.you");
  }
  return starter.display_name ?? t("review.compare.former");
}

export interface CompareChoice {
  readonly id: string;
  /** The output the step shows now (Compare's "Now"). */
  readonly current: boolean;
  /** "14:02 · you · Model: gpt-4.1-mini → gemma-4". */
  readonly label: string;
  /** "14:02". */
  readonly when: string;
  /** The settings it differs by from now, earlier side only. */
  readonly earlierSummary: string;
  readonly details?: string;
}

export interface CompareChoicesInput {
  /** Newest first, as the API returns them. */
  readonly entries: readonly InstanceHistoryEntry[];
  /** The settings the current output was made with. */
  readonly nowSettings: SettingsSnapshot | null;
  readonly names: SettingsNames;
  readonly currentUserId: string | null;
  /** The output port compared; entries without it are left out. */
  readonly port: string;
  readonly now?: number;
}

/**
 * Compare ▾'s list (§7.6): "Now · 15:10 · you" first, then each earlier
 * output of this step that has the port, newest first, with the settings it
 * differs by from now.
 */
export function compareChoices(input: CompareChoicesInput): CompareChoice[] {
  const { entries, names, currentUserId, port } = input;
  const reference = input.now ?? Date.now();
  return entries
    .filter((entry) => entry.outputs?.[port] !== undefined)
    .map((entry) => {
      const when = formatWhen(entry.recorded_at, reference);
      const who = entryWho(entry, currentUserId);
      const changes = entry.current
        ? []
        : settingsChanges(
            settingsSnapshot(entry.settings),
            input.nowSettings,
            names,
          );
      const summary = changesSummary(changes);
      const details = changesSummary(changes, { full: true });
      const parts = entry.current
        ? t(who ? "review.compare.nowWho" : "review.compare.nowAt", {
            when,
            who: who ?? "",
          })
        : t(who ? "review.compareEntry" : "review.compareEntryNoWho", {
            when,
            who: who ?? "",
            changes: summary || t("review.compare.sameSettings"),
          });
      return {
        id: entry.id,
        current: entry.current,
        label: parts,
        ...(details !== summary ? { details } : {}),
        when,
        earlierSummary: changesSummary(changes, { earlierOnly: true }),
      };
    })
    .sort((a, b) => Number(b.current) - Number(a.current));
}

/**
 * The entry `compare` names: an entry id, or `previous`, the newest output
 * recorded before the current one that is not the same result.
 */
export function resolveCompareEntry(
  entries: readonly InstanceHistoryEntry[],
  value: string | null,
  port: string,
): InstanceHistoryEntry | null {
  if (!value) return null;
  const withPort = entries.filter(
    (entry) => entry.outputs?.[port] !== undefined,
  );
  if (value !== COMPARE_PREVIOUS) {
    return withPort.find((entry) => entry.id === value) ?? null;
  }
  const currentAt = withPort.findIndex((entry) => entry.current);
  const current = currentAt >= 0 ? withPort[currentAt] : null;
  return (
    withPort
      .slice(currentAt + 1)
      .find(
        (entry) => !entry.current && entry.fingerprint !== current?.fingerprint,
      ) ?? null
  );
}

/** Whether there is anything to compare with: at least one earlier output. */
export function canCompare(
  entries: readonly InstanceHistoryEntry[],
  port: string,
): boolean {
  return resolveCompareEntry(entries, COMPARE_PREVIOUS, port) !== null;
}

/**
 * For each item of `now`, the index of the same item in `earlier`: matched
 * by source item id (B4's `source_item_ids`) when both carry them, else by
 * position. Null where the earlier output has no such item.
 */
export function alignEarlier(
  earlier: ArtifactOutputValue,
  now: ArtifactOutputValue,
): (number | null)[] {
  const before = itemIdentities(earlier);
  const after = itemIdentities(now);
  const bySource = new Map<string, number[]>();
  before.forEach((item, index) => {
    if (!item.sourceId) return;
    const list = bySource.get(item.sourceId) ?? [];
    list.push(index);
    bySource.set(item.sourceId, list);
  });
  const useSource = bySource.size > 0 && after.some((item) => item.sourceId);
  return after.map((item, index) => {
    if (useSource && item.sourceId) {
      // The same source twice: hand out its positions in order.
      return bySource.get(item.sourceId)?.shift() ?? null;
    }
    if (useSource) return null;
    return index < before.length ? index : null;
  });
}

/** The earlier output's item paired with item `index` of the current one. */
export function earlierItemAt(
  earlier: ArtifactOutputValue,
  alignment: readonly (number | null)[],
  index: number,
): ArtifactRef | null {
  const at = alignment[index];
  if (at === null || at === undefined) return null;
  return outputItems(earlier)[at] ?? null;
}

/** "The earlier output had 198 pages." when the lengths differ, else null. */
export function lengthNote(
  earlier: ArtifactOutputValue,
  now: ArtifactOutputValue,
): string | null {
  const before = outputItems(earlier).length;
  return before === outputItems(now).length
    ? null
    : t("review.lengthChanged", { count: before });
}
