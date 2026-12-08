import type { PlacedLibraryItem } from "@/lib/api";

import type { ArtifactDropValue } from "../../artifacts/artifact-drop";
import { artifactDropGroups } from "../../artifacts/side-panel/library-drag";

/**
 * Add files (§9.3), pure: what the "Add {n} files" dialog holds and the cards
 * an upload becomes. The grouping into cards is the Library's own rule
 * (`artifactDropGroups`: one card per artifact type), so a canvas drop, a
 * Library drag and an upload never disagree about what makes one list.
 */

/** One file to add, with the path it had inside a picked or dropped folder. */
export interface AddFilesEntry {
  readonly file: File;
  /** "Parish 1843/register-07.jpg" for a folder's file, else the file name. */
  readonly path: string;
}

export type AddFilesLayout = "list" | "cards" | "perKind";
export type AddFilesOrder = "name" | "selected";

/** Where the uploads are filed in the Library. */
export type AddFilesFolder =
  /** A root folder of this name, created when missing. */
  | { readonly kind: "named"; readonly name: string }
  | { readonly kind: "existing"; readonly id: string }
  | { readonly kind: "none" };

export interface AddFilesState {
  readonly entries: readonly AddFilesEntry[];
  readonly layout: AddFilesLayout;
  readonly order: AddFilesOrder;
  readonly folder: AddFilesFolder;
}

export type AddFilesAction =
  | { readonly type: "layout"; readonly layout: AddFilesLayout }
  | { readonly type: "order"; readonly order: AddFilesOrder }
  | { readonly type: "folder"; readonly folder: AddFilesFolder };

export type FileKind = "image" | "pdf" | "table" | "text" | "other";

const IMAGE = /\.(jpe?g|png|gif|webp|tiff?|bmp|heic|heif|avif|jp2)$/i;
const TABLE = /\.(csv|tsv|xlsx?|ods|parquet)$/i;
const TEXT = /\.(txt|md|json|xml|html?|geojson)$/i;

/** The kind of file an upload will most likely become, from its name and type. */
export function fileKind(file: Pick<File, "name" | "type">): FileKind {
  const mime = file.type.toLowerCase();
  if (mime.startsWith("image/") || IMAGE.test(file.name)) return "image";
  if (mime === "application/pdf" || /\.pdf$/i.test(file.name)) return "pdf";
  if (
    mime === "text/csv" ||
    mime.includes("spreadsheet") ||
    mime.includes("excel") ||
    TABLE.test(file.name)
  )
    return "table";
  if (mime.startsWith("text/") || TEXT.test(file.name)) return "text";
  return "other";
}

/** Whether every file is of one kind, so one list can hold them. */
export function sharesOneKind(entries: readonly AddFilesEntry[]): boolean {
  const kinds = new Set(entries.map((entry) => fileKind(entry.file)));
  return kinds.size <= 1;
}

/** One file goes straight to the canvas; several, or a folder, ask first. */
export function needsAddFilesDialog(
  entries: readonly AddFilesEntry[],
  fromFolder: boolean,
): boolean {
  return entries.length > 1 || (fromFolder && entries.length > 0);
}

/**
 * The dialog's first state: one list when the files share a kind, else one
 * list per kind; ordered by name; filed in the picked folder's name, else the
 * Project's folder.
 */
export function initialAddFilesState(
  entries: readonly AddFilesEntry[],
  options: {
    readonly projectName: string;
    readonly folderName?: string | null;
  },
): AddFilesState {
  const folderName = options.folderName?.trim() || options.projectName.trim();
  return {
    entries,
    layout: sharesOneKind(entries) ? "list" : "perKind",
    order: "name",
    folder: folderName ? { kind: "named", name: folderName } : { kind: "none" },
  };
}

export function addFilesReducer(
  state: AddFilesState,
  action: AddFilesAction,
): AddFilesState {
  switch (action.type) {
    case "layout":
      // One list cannot hold two kinds of file.
      if (action.layout === "list" && !sharesOneKind(state.entries))
        return state;
      return { ...state, layout: action.layout };
    case "order":
      return { ...state, order: action.order };
    case "folder":
      return { ...state, folder: action.folder };
  }
}

const naturalCompare = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
}).compare;

/** The files in the order they are uploaded and placed. */
export function orderedEntries(
  state: Pick<AddFilesState, "entries" | "order">,
): AddFilesEntry[] {
  if (state.order === "selected") return [...state.entries];
  return [...state.entries].sort((a, b) => naturalCompare(a.path, b.path));
}

/** The folder name a set of folder entries came from ("Parish 1843"). */
export function entriesFolderName(
  entries: readonly AddFilesEntry[],
): string | null {
  const [first] = entries;
  if (!first) return null;
  const top = first.path.split("/")[0] ?? "";
  if (!first.path.includes("/") || top === "") return null;
  return entries.every((entry) => entry.path.startsWith(`${top}/`))
    ? top
    : null;
}

/**
 * The cards the uploaded files become, in order: one list (per artifact type)
 * or one card per file.
 */
export function addFilesPlacement(
  layout: AddFilesLayout,
  items: readonly PlacedLibraryItem[],
): ArtifactDropValue[] {
  if (layout === "cards")
    return items.flatMap((item) => artifactDropGroups([item]));
  return artifactDropGroups(items);
}

/**
 * The Library folder to file uploads in: a named root folder's id when one
 * exists, the name to create when none does, or nothing.
 */
export function resolveAddFilesFolder(
  folder: AddFilesFolder,
  folders: readonly {
    readonly folder_id: string;
    readonly parent_id: string | null;
    readonly name: string;
  }[],
):
  | { readonly kind: "id"; readonly id: string }
  | { readonly kind: "create"; readonly name: string }
  | null {
  if (folder.kind === "none") return null;
  if (folder.kind === "existing") return { kind: "id", id: folder.id };
  const name = folder.name.trim();
  if (name === "") return null;
  const match = folders.find(
    (candidate) =>
      candidate.parent_id === null &&
      candidate.name.localeCompare(name, undefined, {
        sensitivity: "base",
      }) === 0,
  );
  return match ? { kind: "id", id: match.folder_id } : { kind: "create", name };
}
