import type { InstanceStateName } from "@/lib/api";
import { t } from "@/lib/i18n";

/**
 * Data › Project combines sources across the document with live output cards
 * the author deliberately named. Other outputs stay with their steps.
 * Item-level "read" states are never inferred from progress: maps run with
 * concurrency, so only the step's own state and its failure detail count.
 */

/** One step instance's state, as the room or the instance list reports it. */
export interface FilesStepState {
  readonly state: InstanceStateName;
  readonly lastResultFingerprint: string | null;
  readonly errorCode?: string | null;
  readonly errorDetail?: Readonly<Record<string, unknown>> | null;
}

/** An origin: artifacts handed straight to a step's input. */
export interface FilesOrigin {
  readonly toNode: string;
  /** The cards this origin was made from, when it records them. */
  readonly sourceCardIds: readonly (string | null)[] | null;
  readonly artifactIds: readonly string[];
  readonly artifactType: string;
  readonly isList: boolean;
}

/** An artifact card on the canvas (a single file or a list). */
export interface FilesCard {
  readonly id: string;
  readonly artifactIds: readonly string[];
  readonly artifactType: string;
  readonly isList: boolean;
}

/** Only cards with a live link to a step output can be named as results. */
export interface OutputCard {
  readonly cardId: string;
  readonly nodeId: string;
  readonly portTitle: string;
  readonly title: string | null;
}

export interface FilesGraphInput {
  readonly id: string;
  readonly name: string;
  /** Step titles by id. */
  readonly stepTitles: Readonly<Record<string, string>>;
  readonly origins: readonly FilesOrigin[];
  readonly cards: readonly FilesCard[];
  readonly outputCards?: readonly OutputCard[];
  /** The steps' states by id; null while they load. */
  readonly states: Readonly<Record<string, FilesStepState>> | null;
  /** A working mapped step's items (the open Graph only). */
  readonly itemsOf?: (
    nodeId: string,
  ) => { readonly done: number; readonly total: number } | null;
}

/** What the Library says about one artifact. */
export interface FilesLibraryFacts {
  readonly name: string;
  readonly folderName: string | null;
  readonly byteSize: number | null;
}

export type FilesFilter =
  "all" | "sources" | "results" | "notProcessed" | "failed" | "notUsed";

export interface ProjectFilesInput {
  readonly graphs: readonly FilesGraphInput[];
  readonly openGraphId: string | null;
  /** The open Project's name; auto-created project folders don't name file stacks. */
  readonly projectName?: string | null;
  readonly library: ReadonlyMap<string, FilesLibraryFacts>;
  /** The name of an artifact the Library doesn't hold (its type's title). */
  readonly fallbackName: (artifactType: string) => string;
  readonly filter?: FilesFilter;
  readonly query?: string;
}

export type FileChipState =
  "processed" | "outOfDate" | "notProcessed" | "working" | "failed" | "loading";

/** One reading step's processed state for one file (§9.2). */
export interface FileChip {
  readonly nodeId: string;
  readonly step: string;
  readonly state: FileChipState;
  /** The chip's words: "Processed", "Working · 57/200", "Failed (page 7)". */
  readonly label: string;
}

/** One individual file inside an expandable list stack. */
export interface FileStackPage {
  readonly id: string;
  readonly name: string;
  readonly sizeLabel: string | null;
}

export interface FileEntry {
  readonly key: string;
  readonly graphId: string;
  /** The card that shows it; null for an origin with no card. */
  readonly cardId: string | null;
  readonly kind: "list" | "file";
  readonly artifactIds: readonly string[];
  readonly artifactType: string;
  readonly name: string;
  /** "14 pages" for a list; the size for a file, when known. */
  readonly detail: string | null;
  /** Primary right-column value: summed/single byte size, or page count when bytes aren't all known. */
  readonly sizeLabel: string | null;
  /** Secondary right-column value: page count under summed bytes for lists. */
  readonly countLabel: string | null;
  /** Individual pages for expandable list stacks (empty for single files). */
  readonly pages: readonly FileStackPage[];
  /** A page name was the only match. Keep the whole stack for canvas actions. */
  readonly matchingPages?: readonly FileStackPage[];
  readonly chips: readonly FileChip[];
}

export interface FilesSection {
  readonly graphId: string;
  readonly graphName: string;
  /** The Graph on the canvas now. */
  readonly open: boolean;
  readonly results: readonly ProjectResult[];
  /** Choices for an explicit naming action, never counted as project data. */
  readonly nameable: readonly ResultChoice[];
  readonly lists: readonly FileEntry[];
  readonly files: readonly FileEntry[];
  /** On the canvas, not used yet. */
  readonly unused: readonly FileEntry[];
}

export interface ResultChoice {
  readonly cardId: string;
  readonly origin: string;
}

export interface ProjectResult extends ResultChoice {
  readonly name: string;
  readonly producer: FileChip;
}

/** Where one artifact is used: a card, or a step's input with no card. */
export interface FileUse {
  readonly graphId: string;
  readonly cardId: string | null;
  readonly nodeId: string | null;
}

export interface ProjectFilesModel {
  /** The open Graph first, then the others in Project order. */
  readonly sections: readonly FilesSection[];
  /** Distinct source artifacts plus named live output cards. */
  readonly count: number;
  readonly usedArtifactIds: ReadonlySet<string>;
  /** Every place each artifact is used, the open Graph's first. */
  readonly uses: ReadonlyMap<string, readonly FileUse[]>;
}

const STATE_ORDER: Record<FileChipState, number> = {
  failed: 0,
  working: 1,
  notProcessed: 2,
  outOfDate: 3,
  loading: 4,
  processed: 5,
};

function failedPage(state: FilesStepState): number | null {
  if (state.errorCode !== "items_failed") return null;
  const first = state.errorDetail?.first;
  return typeof first === "number" && Number.isFinite(first) ? first + 1 : null;
}

/** One reading step's chip for a file (§9.2 table). */
export function fileChip(graph: FilesGraphInput, nodeId: string): FileChip {
  const step = graph.stepTitles[nodeId] ?? t("runs.what.unknown");
  const make = (state: FileChipState, label: string): FileChip => ({
    nodeId,
    step,
    state,
    label,
  });
  if (graph.states === null) return make("loading", t("steps.chip.loading"));
  const state = graph.states[nodeId];
  if (!state) return make("notProcessed", t("files.state.notProcessed"));
  switch (state.state) {
    case "fresh":
      return make("processed", t("files.state.processed"));
    case "stale":
      return state.lastResultFingerprint === null
        ? make("notProcessed", t("files.state.notProcessed"))
        : make("outOfDate", t("files.state.outOfDate"));
    case "queued":
      return make("working", t("status.waiting"));
    case "running": {
      const items = graph.itemsOf?.(nodeId) ?? null;
      return make(
        "working",
        items
          ? t("files.state.working", { done: items.done, count: items.total })
          : t("status.working"),
      );
    }
    case "failed": {
      const page = failedPage(state);
      return make(
        "failed",
        page === null
          ? t("status.failed")
          : t("files.state.failed", { item: page }),
      );
    }
  }
  return make("loading", t("steps.chip.loading"));
}

function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((id) => set.has(id));
}

/** The origins that read a card: by the card ids they record, else by content. */
function readersOfCard(
  card: FilesCard,
  origins: readonly FilesOrigin[],
  claimed: Set<FilesOrigin>,
): string[] {
  const readers: string[] = [];
  for (const origin of origins) {
    const byId = origin.sourceCardIds?.includes(card.id) ?? false;
    const byContent =
      !origin.sourceCardIds?.some((id) => id !== null) &&
      sameMembers(origin.artifactIds, card.artifactIds);
    if (!byId && !byContent) continue;
    claimed.add(origin);
    if (!readers.includes(origin.toNode)) readers.push(origin.toNode);
  }
  return readers;
}

/**
 * Uploads into a Project auto-create a Library folder named after the Project
 * (often "Untitled project" before the user renames it). Library facts carry
 * only folder names, not a project-folder id, so we match against the current
 * Project name and the default untitled name.
 */
function isProjectAutoFolder(
  folder: string | null | undefined,
  projectName: string | null | undefined,
): boolean {
  if (!folder) return false;
  const normalized = folder.trim().toLowerCase();
  if (normalized === t("project.untitled").trim().toLowerCase()) return true;
  if (!projectName) return false;
  return normalized === projectName.trim().toLowerCase();
}

function entryName(
  input: ProjectFilesInput,
  kind: "list" | "file",
  artifactIds: readonly string[],
  artifactType: string,
): string {
  const facts = artifactIds.map((id) => input.library.get(id));
  const first = facts[0]?.name ?? input.fallbackName(artifactType);
  if (kind === "file") return first;
  const folders = new Set(facts.map((fact) => fact?.folderName ?? null));
  const [folder] = folders;
  if (
    folders.size === 1 &&
    folder &&
    !isProjectAutoFolder(folder, input.projectName)
  ) {
    return folder;
  }
  return artifactIds.length > 1
    ? t("files.listName", { first, count: artifactIds.length - 1 })
    : first;
}

function entrySizes(
  input: ProjectFilesInput,
  kind: "list" | "file",
  artifactIds: readonly string[],
): {
  readonly detail: string | null;
  readonly sizeLabel: string | null;
  readonly countLabel: string | null;
  readonly pages: readonly FileStackPage[];
} {
  if (kind === "file") {
    const bytes = input.library.get(artifactIds[0] ?? "")?.byteSize;
    const formatted = bytes == null ? null : formatBytes(bytes);
    return {
      detail: formatted,
      sizeLabel: formatted,
      countLabel: null,
      pages: [],
    };
  }
  const countLabel = t("files.list", { count: artifactIds.length });
  const pages: FileStackPage[] = [];
  let sumBytes = 0;
  let allSized = artifactIds.length > 0;
  for (let index = 0; index < artifactIds.length; index += 1) {
    const id = artifactIds[index] ?? "";
    const fact = input.library.get(id);
    if (fact?.byteSize == null) {
      allSized = false;
    } else {
      sumBytes += fact.byteSize;
    }
    pages.push({
      id,
      name: fact?.name ?? t("files.stack.pageFallback", { index: index + 1 }),
      sizeLabel: fact?.byteSize == null ? null : formatBytes(fact.byteSize),
    });
  }
  return {
    detail: countLabel,
    sizeLabel: allSized ? formatBytes(sumBytes) : countLabel,
    countLabel: allSized ? countLabel : null,
    pages,
  };
}

/** "791 KB", "2.4 MB": the row's size. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function sortChips(chips: FileChip[]): FileChip[] {
  return chips.sort(
    (a, b) =>
      STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
      a.step.localeCompare(b.step),
  );
}

function matchesFilter(entry: FileEntry, filter: FilesFilter): boolean {
  switch (filter) {
    case "all":
    case "sources":
      return true;
    case "results":
      return false;
    case "notProcessed":
      return entry.chips.some((chip) => chip.state === "notProcessed");
    case "failed":
      return entry.chips.some((chip) => chip.state === "failed");
    case "notUsed":
      return entry.chips.length === 0;
  }
}

function graphEntries(
  input: ProjectFilesInput,
  graph: FilesGraphInput,
): FileEntry[] {
  const claimed = new Set<FilesOrigin>();
  const entries: FileEntry[] = [];
  for (const card of graph.cards) {
    if (card.artifactIds.length === 0) continue;
    const kind = card.isList ? "list" : "file";
    const readers = readersOfCard(card, graph.origins, claimed);
    const sizes = entrySizes(input, kind, card.artifactIds);
    entries.push({
      key: `${graph.id}:card:${card.id}`,
      graphId: graph.id,
      cardId: card.id,
      kind,
      artifactIds: card.artifactIds,
      artifactType: card.artifactType,
      name: entryName(input, kind, card.artifactIds, card.artifactType),
      detail: sizes.detail,
      sizeLabel: sizes.sizeLabel,
      countLabel: sizes.countLabel,
      pages: sizes.pages,
      chips: sortChips(readers.map((nodeId) => fileChip(graph, nodeId))),
    });
  }
  // Origins with no card: the same artifacts handed to several steps are one
  // entry with one chip per step.
  const loose = new Map<string, { origin: FilesOrigin; readers: string[] }>();
  for (const origin of graph.origins) {
    if (claimed.has(origin) || origin.artifactIds.length === 0) continue;
    const key = [...origin.artifactIds].sort().join(",");
    const found = loose.get(key);
    if (found) {
      if (!found.readers.includes(origin.toNode))
        found.readers.push(origin.toNode);
    } else loose.set(key, { origin, readers: [origin.toNode] });
  }
  for (const [key, { origin, readers }] of loose) {
    const kind = origin.isList ? "list" : "file";
    const sizes = entrySizes(input, kind, origin.artifactIds);
    entries.push({
      key: `${graph.id}:origin:${key}`,
      graphId: graph.id,
      cardId: null,
      kind,
      artifactIds: origin.artifactIds,
      artifactType: origin.artifactType,
      name: entryName(input, kind, origin.artifactIds, origin.artifactType),
      detail: sizes.detail,
      sizeLabel: sizes.sizeLabel,
      countLabel: sizes.countLabel,
      pages: sizes.pages,
      chips: sortChips(readers.map((nodeId) => fileChip(graph, nodeId))),
    });
  }
  return entries;
}

function projectResults(
  graph: FilesGraphInput,
  open: boolean,
  filter: FilesFilter,
  query: string,
) {
  const results: ProjectResult[] = [];
  const nameable: ResultChoice[] = [];
  const labels = new Map<string, number>();
  let count = 0;
  for (const card of graph.outputCards ?? []) {
    const name = card.title?.trim();
    if (name) count += 1;
    const step = graph.stepTitles[card.nodeId] ?? t("runs.what.unknown");
    const label = t("files.result.origin", { step, port: card.portTitle });
    const index = (labels.get(label) ?? 0) + 1;
    labels.set(label, index);
    const origin =
      index === 1 ? label : t("files.result.numbered", { label, index });
    const cardId = card.cardId;
    if (!name) {
      if (open && !query && (filter === "all" || filter === "results")) {
        nameable.push({ cardId, origin });
      }
      continue;
    }
    if (filter === "sources" || filter === "notUsed") continue;
    if (
      query &&
      !name.toLocaleLowerCase().includes(query) &&
      !origin.toLocaleLowerCase().includes(query)
    )
      continue;
    const producer = fileChip(graph, card.nodeId);
    if (
      (filter === "failed" || filter === "notProcessed") &&
      producer.state !== filter
    )
      continue;
    results.push({ cardId, origin, name, producer });
  }
  return { results, nameable, count };
}

/** Project data is derived without loading the intermediate output payloads. */
export function projectFilesModel(input: ProjectFilesInput): ProjectFilesModel {
  const filter = input.filter ?? "all";
  const query = (input.query ?? "").trim().toLocaleLowerCase();
  const ordered = [
    ...input.graphs.filter((graph) => graph.id === input.openGraphId),
    ...input.graphs.filter((graph) => graph.id !== input.openGraphId),
  ];
  const used = new Set<string>();
  const uses = new Map<string, FileUse[]>();
  const sections: FilesSection[] = [];
  let resultCount = 0;
  for (const graph of ordered) {
    const open = graph.id === input.openGraphId;
    const { results, nameable, count } = projectResults(
      graph,
      open,
      filter,
      query,
    );
    resultCount += count;
    const entries = graphEntries(input, graph);
    for (const entry of entries) {
      for (const id of entry.artifactIds) {
        used.add(id);
        const list = uses.get(id) ?? [];
        list.push({
          graphId: graph.id,
          cardId: entry.cardId,
          nodeId: entry.cardId ? null : (entry.chips[0]?.nodeId ?? null),
        });
        uses.set(id, list);
      }
    }
    const shown: FileEntry[] = [];
    for (const entry of entries) {
      if (!matchesFilter(entry, filter)) continue;
      if (
        !query ||
        entry.name.toLocaleLowerCase().includes(query) ||
        entry.chips.some((reader) =>
          reader.step.toLocaleLowerCase().includes(query),
        )
      ) {
        shown.push(entry);
        continue;
      }
      const matchingPages = entry.pages.filter((page) =>
        page.name.toLocaleLowerCase().includes(query),
      );
      if (matchingPages.length) shown.push({ ...entry, matchingPages });
    }
    sections.push({
      graphId: graph.id,
      graphName: graph.name,
      open,
      results,
      nameable,
      lists: shown.filter(
        (entry) => entry.kind === "list" && entry.chips.length > 0,
      ),
      files: shown.filter(
        (entry) => entry.kind === "file" && entry.chips.length > 0,
      ),
      unused: shown.filter((entry) => entry.chips.length === 0),
    });
  }
  return {
    sections,
    count: used.size + resultCount,
    usedArtifactIds: used,
    uses,
  };
}

/** Whether a section has any row to show. */
export function sectionIsEmpty(
  section: FilesSection,
  canName = false,
): boolean {
  return (
    section.results.length === 0 &&
    (!canName || section.nameable.length === 0) &&
    section.lists.length === 0 &&
    section.files.length === 0 &&
    section.unused.length === 0
  );
}
