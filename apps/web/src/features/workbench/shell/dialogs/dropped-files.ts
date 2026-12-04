import type { AddFilesEntry } from "./add-files-reducer";

/**
 * Files from the operating system (§9.3): a picked list, a picked folder
 * (`<input webkitdirectory>`) or a drop that may hold folders
 * (`DataTransferItem.webkitGetAsEntry()`). Folder entries keep their path, so
 * the dialog can name the list and the Library folder after the folder.
 */

export interface FileSource {
  readonly entries: readonly AddFilesEntry[];
  /** The one folder they came from, when they came from one. */
  readonly fromFolder: boolean;
}

/** Whether this browser lets a file input pick a folder. */
export function canPickFolders(): boolean {
  if (typeof document === "undefined") return false;
  return "webkitdirectory" in document.createElement("input");
}

/** A picked list of files; `webkitRelativePath` is set for a picked folder. */
export function entriesFromFileList(files: readonly File[]): FileSource {
  const entries = files.map((file) => ({
    file,
    path: file.webkitRelativePath || file.name,
  }));
  return {
    entries,
    fromFolder: files.some((file) => file.webkitRelativePath !== ""),
  };
}

/**
 * A drop's files, folders read to any depth. The entries must be taken while
 * the drop event runs (the list empties after it), so this reads them first
 * and walks the folders after.
 */
export function readDroppedFiles(
  dataTransfer: DataTransfer,
): Promise<FileSource> {
  const roots: FileSystemEntry[] = [];
  for (const item of Array.from(dataTransfer.items ?? [])) {
    if (item.kind !== "file") continue;
    const entry =
      typeof item.webkitGetAsEntry === "function"
        ? item.webkitGetAsEntry()
        : null;
    if (entry) roots.push(entry);
  }
  const plain = Array.from(dataTransfer.files ?? []);
  if (roots.length === 0 || roots.every((entry) => entry.isFile)) {
    return Promise.resolve(entriesFromFileList(plain));
  }
  return Promise.all(roots.map((entry) => walk(entry, ""))).then((lists) => ({
    entries: lists.flat(),
    fromFolder: true,
  }));
}

async function walk(
  entry: FileSystemEntry,
  prefix: string,
): Promise<AddFilesEntry[]> {
  const path = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject),
    );
    // Hidden files (".DS_Store") are never pages.
    return entry.name.startsWith(".") ? [] : [{ file, path }];
  }
  if (!entry.isDirectory) return [];
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children: FileSystemEntry[] = [];
  // A directory reader hands entries over in batches until an empty one.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) break;
    children.push(...batch);
  }
  const lists = await Promise.all(children.map((child) => walk(child, path)));
  return lists.flat();
}
