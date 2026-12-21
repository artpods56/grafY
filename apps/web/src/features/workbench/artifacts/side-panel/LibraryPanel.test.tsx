// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LibraryPanel } from "./LibraryPanel";
import { BLOB_ARTIFACT_NOTICE } from "../blob-notice";
import { ARTIFACT_GROUPS_DATA_TYPE } from "../artifact-drop";
import { LIBRARY_MOVE_DATA_TYPE } from "./library-drag";
import {
  LibraryArtifactInUseError,
  LibraryFolderNotEmptyError,
  type LibraryFolder,
  type LibraryTreeData,
  type PlacedLibraryItem,
} from "@/lib/api";

const listTree = vi.hoisted(() => vi.fn());
const createFolder = vi.hoisted(() => vi.fn());
const renameFolder = vi.hoisted(() => vi.fn());
const deleteFolder = vi.hoisted(() => vi.fn());
const moveFolder = vi.hoisted(() => vi.fn());
const moveItems = vi.hoisted(() => vi.fn());
const deleteLibraryArtifact = vi.hoisted(() => vi.fn());
const uploadFile = vi.hoisted(() => vi.fn());
const saveUploadedArtifactToLibrary = vi.hoisted(() => vi.fn());
const renameLibraryArtifact = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  libraryFoldersApi: {
    listTree,
    createFolder,
    renameFolder,
    deleteFolder,
    moveFolder,
    moveItems,
  },
  deleteLibraryArtifact,
  saveUploadedArtifactToLibrary,
  renameLibraryArtifact,
}));
vi.mock("@/lib/api/uploads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/uploads")>()),
  uploadFile,
}));
vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  artifactContentUrl: (
    _workspaceId: string,
    contentUrl: string | null | undefined,
  ) => (contentUrl ? `/api/v1/${contentUrl}` : null),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const FIELDWORK: LibraryFolder = {
  folder_id: "fieldwork",
  workspace_id: "workspace",
  parent_id: null,
  name: "Fieldwork",
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
};

const SEPTEMBER: LibraryFolder = {
  ...FIELDWORK,
  folder_id: "september",
  parent_id: "fieldwork",
  name: "September",
};

const EMPTY_FOLDER: LibraryFolder = {
  ...FIELDWORK,
  folder_id: "archive",
  name: "Archive",
};

const RUN_ITEM: PlacedLibraryItem = {
  artifact: {
    artifact_id: "artifact-run",
    artifact_type: "table.data",
    schema_version: 1,
    content_type: "application/json",
    byte_size: 2048,
    sha256: "abcdef1234567890",
    content_url: "./artifacts/artifact-run/content",
    download_formats: [],
    metadata: {},
  },
  name: "sales-table",
  provenance: {
    source: "instance",
    call_path: [],
    saved_at: "2026-09-11T12:00:00Z",
    graph_id: "graph-1",
    graph_title: "Sales",
    node_id: "resize-1",
    node_title: "Resize",
    result_fingerprint: "fp-sales-resize",
  },
  folder_id: "september",
};

const UPLOAD_ITEM: PlacedLibraryItem = {
  artifact: {
    artifact_id: "artifact-upload",
    artifact_type: "file.jpeg",
    schema_version: 1,
    content_type: "image/jpeg",
    byte_size: 2_684_354_560,
    sha256: null,
    content_url: "./artifacts/artifact-upload/content",
    download_formats: [],
    metadata: {},
  },
  name: "PNG image",
  provenance: {
    source: "upload",
    call_path: [],
    saved_at: "2026-09-11T12:00:00Z",
    original_filename: "harbour-front.jpg",
  },
  folder_id: null,
};

const BLOB_ITEM: PlacedLibraryItem = {
  artifact: {
    artifact_id: "artifact-blob",
    artifact_type: "file.blob",
    schema_version: 1,
    content_type: "application/octet-stream",
    byte_size: null,
    sha256: null,
    content_url: "./artifacts/artifact-blob/content",
    download_formats: [],
    metadata: {},
  },
  name: "scan.unknown",
  provenance: {
    source: "upload",
    call_path: [],
    saved_at: "2026-09-11T12:00:00Z",
    original_filename: "scan.unknown",
  },
  folder_id: null,
};

const roots: ReturnType<typeof createRoot>[] = [];

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-tree-key]")];
}

function folderRow(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    `[data-tree-key="folder:${id}"]`,
  );
  if (!found) throw new Error(`No folder row ${id}`);
  return found;
}

function fileRow(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    `[data-tree-key="file:${id}"]`,
  );
  if (!found) throw new Error(`No file row ${id}`);
  return found;
}

function dropRegion(): HTMLElement {
  const region = document.querySelector<HTMLElement>(
    '[aria-label="Workspace Library files"]',
  );
  if (!region) throw new Error("No Library file drop region");
  return region;
}

const FOLDER_DROP_TYPE = "application/x-grafy-library-folder";

/**
 * Opens a folder's row menu and returns its Delete item so a test can state
 * whether the panel offered the delete. Base UI renders the menu in a portal on
 * `document.body`, never inside the row.
 */
async function deleteItemOfFolder(folderId: string): Promise<HTMLElement> {
  const label = folderRow(folderId).dataset.treeLabel ?? "";
  const trigger = folderRow(folderId).querySelector<HTMLElement>(
    `[aria-label="Actions for ${label}"]`,
  );
  if (!trigger) throw new Error(`No action trigger for folder ${folderId}`);
  await React.act(async () => {
    trigger.click();
  });
  const item = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((element) => element.textContent?.startsWith("Delete folder"));
  if (!item) throw new Error(`No Delete item in the menu for ${folderId}`);
  return item;
}

async function openArtifactMenu(artifactId: string): Promise<HTMLElement[]> {
  const label = fileRow(artifactId).dataset.treeLabel ?? "";
  const trigger = fileRow(artifactId).querySelector<HTMLElement>(
    `[aria-label="Actions for ${label}"]`,
  );
  if (!trigger) throw new Error(`No action trigger for artifact ${artifactId}`);
  await React.act(async () => {
    trigger.click();
  });
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

async function deleteItemOfArtifact(artifactId: string): Promise<HTMLElement> {
  const item = (await openArtifactMenu(artifactId)).find((element) =>
    element.textContent?.startsWith("Delete"),
  );
  if (!item) throw new Error(`No Delete item in the menu for ${artifactId}`);
  return item;
}

/** The panel's delete confirmation, once it is up. */
function confirmDialog(): HTMLElement {
  const dialog = document.querySelector<HTMLElement>(
    '[role="dialog"], [role="alertdialog"]',
  );
  if (!dialog) throw new Error("No delete confirmation");
  return dialog;
}

function buttonIn(dialog: HTMLElement, label: string): HTMLElement {
  const button = [...dialog.querySelectorAll<HTMLElement>("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  if (!button) throw new Error(`No ${label} button in the confirmation`);
  return button;
}

/** Opens the artifact menu, chooses Delete, and returns the confirmation. */
async function confirmArtifactDelete(artifactId: string): Promise<HTMLElement> {
  await selectMenuItem(await deleteItemOfArtifact(artifactId));
  await React.act(async () => {
    await vi.waitFor(() => expect(confirmDialog()).toBeDefined());
  });
  return confirmDialog();
}

/** Renders the same two-artifact Library most delete tests need, then asks. */
async function confirmArtifactDeleteViaRender(
  artifactId: string,
): Promise<HTMLElement> {
  await renderPanel({ folders: [FIELDWORK], items: [RUN_ITEM, UPLOAD_ITEM] });
  return confirmArtifactDelete(artifactId);
}

async function selectMenuItem(item: HTMLElement): Promise<void> {
  await React.act(async () => {
    item.click();
  });
}

/** React tracks input values, so a controlled input only changes through its setter. */
function typeInto(input: HTMLInputElement, value: string): void {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!;
  setValue.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function press(
  element: HTMLElement,
  key: string,
  modifiers: { shiftKey?: boolean; metaKey?: boolean } = {},
): void {
  element.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...modifiers,
    }),
  );
}

/**
 * A drop with the payload shape the real drag carries. jsdom has no
 * DataTransfer, and the tree only ever reads `types` and `getData`.
 */
function dropPayload(target: HTMLElement, data: Record<string, string>): void {
  const dataTransfer = {
    files: [],
    types: Object.keys(data),
    getData: (type: string) => data[type] ?? "",
    setData: () => {},
    dropEffect: "move",
    effectAllowed: "all",
  };
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  target.dispatchEvent(event);
}

function dropFiles(target: HTMLElement, files: File[]): void {
  const dataTransfer = {
    files,
    types: ["Files"],
    getData: () => "",
    setData: () => {},
    dropEffect: "copy",
    effectAllowed: "all",
  };
  for (const type of ["dragenter", "dragover", "drop"]) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    target.dispatchEvent(event);
  }
}

const ARTIFACT_DROP_TYPE = "application/x-grafy-artifact";

function artifactDropValue(artifactId: string): string {
  return JSON.stringify({
    value: {
      artifact_id: artifactId,
      artifact_type: "file.png",
      schema_version: 1,
      content_hash: null,
    },
    shape: "one",
  });
}

/** jsdom's storage is shadowed by Node's experimental one, so provide our own. */
function installMemoryStorage(): void {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  });
}

let workspaceCounter = 0;

async function renderPanel(
  tree: { folders: LibraryFolder[]; items: PlacedLibraryItem[] },
  onShowUses = vi.fn(),
  panelProps: {
    canEdit?: boolean;
    embedded?: boolean;
    onPlace?: (items: readonly PlacedLibraryItem[]) => void;
    usedArtifactIds?: ReadonlySet<string>;
  } = {},
): Promise<{ onShowUses: ReturnType<typeof vi.fn>; workspaceId: string }> {
  listTree.mockResolvedValue(tree);
  workspaceCounter += 1;
  const workspaceId = `workspace-${workspaceCounter}`;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await React.act(async () => {
    root.render(
      <LibraryPanel
        workspaceId={workspaceId}
        onShowUses={onShowUses}
        {...panelProps}
      />,
    );
  });
  await React.act(async () => {
    await vi.waitFor(() =>
      expect(document.body.textContent).not.toContain("Loading the Library"),
    );
  });
  return { onShowUses, workspaceId };
}

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  for (const call of [
    listTree,
    createFolder,
    renameFolder,
    deleteFolder,
    moveFolder,
    moveItems,
    deleteLibraryArtifact,
    uploadFile,
    saveUploadedArtifactToLibrary,
    renameLibraryArtifact,
  ]) {
    call.mockReset();
  }
});

describe("LibraryPanel", () => {
  it("downloads an authored artifact's advertised formats from its row menu", async () => {
    const authored: PlacedLibraryItem = {
      ...RUN_ITEM,
      name: "Edited table",
      provenance: {
        source: "authored",
        saved_at: "2026-09-11T12:00:00Z",
        call_path: [],
      },
      artifact: {
        ...RUN_ITEM.artifact,
        download_formats: [
          {
            format: "json",
            content_type: "application/json",
            filename: "table.json",
          },
          { format: "csv", content_type: "text/csv", filename: "table.csv" },
        ],
      },
      folder_id: null,
    };
    const { workspaceId } = await renderPanel({
      folders: [],
      items: [authored],
    });
    const items = await openArtifactMenu(authored.artifact.artifact_id);
    expect(items.map((item) => item.textContent)).toEqual(
      expect.arrayContaining([
        "Open original",
        "Download JSON",
        "Download CSV",
      ]),
    );
    const csv = items.find((item) => item.textContent === "Download CSV");
    if (!csv) throw new Error("No CSV download in the artifact menu");
    const downloads: string[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        expect(this.hasAttribute("download")).toBe(true);
        downloads.push(this.getAttribute("href") ?? "");
      });
    try {
      await selectMenuItem(csv);
      expect(downloads).toEqual([
        `/api/v1/workspaces/${workspaceId}/artifacts/artifact-run/download?format=csv`,
      ]);
    } finally {
      click.mockRestore();
    }
  });

  beforeEach(() => {
    installMemoryStorage();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("plot(x),y(x)\n1,2\n")),
    );
  });

  it("paints the user's folders and the artifacts filed in them", async () => {
    await renderPanel({
      folders: [FIELDWORK, SEPTEMBER, EMPTY_FOLDER],
      items: [RUN_ITEM, UPLOAD_ITEM],
    });

    expect(rows().map((element) => element.dataset.treeLabel)).toEqual([
      "Archive",
      "Fieldwork",
      "September",
      "sales-table",
      "harbour-front.jpg",
    ]);
    expect(folderRow("fieldwork").getAttribute("aria-expanded")).toBe("true");
    expect(folderRow("fieldwork").textContent).toContain("1");
    expect(folderRow("archive").textContent).toContain("0");
  });

  it("marks where an artifact sits in the tree", async () => {
    await renderPanel({
      folders: [FIELDWORK, SEPTEMBER],
      items: [RUN_ITEM],
    });

    expect(fileRow("artifact-run").getAttribute("aria-level")).toBe("3");
    expect(folderRow("fieldwork").getAttribute("aria-level")).toBe("1");
  });

  it("says the Library is empty when there is nothing to file", async () => {
    await renderPanel({ folders: [], items: [] });

    expect(document.body.textContent).toContain("The Library is empty");
    expect(document.body.textContent).toContain("0 artifacts · 0 folders");
  });

  it("folds a folder away and remembers it", async () => {
    await renderPanel({
      folders: [FIELDWORK, SEPTEMBER],
      items: [RUN_ITEM],
    });

    await React.act(async () => {
      folderRow("fieldwork").click();
    });
    expect(
      document.querySelector('[data-tree-key="folder:september"]'),
    ).toBeNull();

    await React.act(async () => {
      folderRow("fieldwork").click();
    });
    expect(
      document.querySelector('[data-tree-key="folder:september"]'),
    ).not.toBeNull();
  });

  it("exposes folder and upload controls in the embedded explorer without a context click", async () => {
    await renderPanel({ folders: [], items: [] }, vi.fn(), { embedded: true });
    expect(document.querySelector('[aria-label="New folder"]')).not.toBeNull();
    expect(
      document.querySelector('[aria-label="Upload files to the Library"]'),
    ).not.toBeNull();
    expect(document.querySelectorAll('input[type="file"]')).toHaveLength(1);
    expect(document.body.textContent).toContain(
      "Upload files or drop them here",
    );
  });

  it("never promises uploads in an empty read-only Library", async () => {
    await renderPanel({ folders: [], items: [] }, vi.fn(), {
      embedded: true,
      canEdit: false,
    });
    expect(document.body.textContent).toContain("The Library is empty");
    expect(document.body.textContent).not.toContain("Upload files");
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(document.querySelector('[aria-label="New folder"]')).toBeNull();
  });

  it("makes a folder from the toolbar and names it on the spot", async () => {
    const folder = { ...EMPTY_FOLDER, name: "New folder" };
    createFolder.mockResolvedValue(folder);
    await renderPanel({ folders: [], items: [] });
    listTree.mockResolvedValue({ folders: [folder], items: [] });

    await React.act(async () => {
      document.querySelector<HTMLElement>('[aria-label="New folder"]')!.click();
    });

    expect(createFolder).toHaveBeenCalledWith({
      workspaceId: expect.any(String),
      name: "New folder",
      parentId: null,
    });
    expect(createFolder.mock.calls.length).toBe(1);
    const editor = folderRow("archive").querySelector("input")!;
    expect(document.activeElement).toBe(editor);
    expect(editor.selectionStart).toBe(0);
    expect(editor.selectionEnd).toBe(folder.name.length);
  });

  it("keeps a search started while New folder is pending", async () => {
    const creation = Promise.withResolvers<LibraryFolder>();
    createFolder.mockReturnValue(creation.promise);
    await renderPanel({ folders: [], items: [UPLOAD_ITEM] });
    await React.act(async () => {
      document.querySelector<HTMLElement>('[aria-label="New folder"]')!.click();
    });
    const search = document.querySelector<HTMLInputElement>(
      'input[type="search"]',
    )!;
    await React.act(async () => {
      search.focus();
      typeInto(search, "harbour");
    });
    listTree.mockResolvedValue({
      folders: [EMPTY_FOLDER],
      items: [UPLOAD_ITEM],
    });

    await React.act(async () => creation.resolve(EMPTY_FOLDER));

    expect(search.value).toBe("harbour");
    expect(document.activeElement).toBe(search);
    expect(listTree).toHaveBeenCalledTimes(2);

    await React.act(async () => press(search, "Escape"));

    expect(folderRow("archive").querySelector("input")).toBeNull();
    expect(document.activeElement).toBe(search);
  });

  it("leaves focus in Search when the new folder appears after a slow refresh", async () => {
    const refresh = Promise.withResolvers<LibraryTreeData>();
    createFolder.mockResolvedValue(EMPTY_FOLDER);
    await renderPanel({ folders: [], items: [] });
    listTree.mockReturnValueOnce(refresh.promise);
    await React.act(async () => {
      document.querySelector<HTMLElement>('[aria-label="New folder"]')!.click();
    });
    const search = document.querySelector<HTMLInputElement>(
      'input[type="search"]',
    )!;
    await React.act(async () => search.focus());

    await React.act(async () =>
      refresh.resolve({ folders: [EMPTY_FOLDER], items: [] }),
    );

    expect(folderRow("archive")).toBeTruthy();
    expect(document.activeElement).toBe(search);
  });

  it("keeps a file draft when a previously requested folder arrives", async () => {
    const creation = Promise.withResolvers<LibraryFolder>();
    createFolder.mockReturnValue(creation.promise);
    await renderPanel({ folders: [], items: [UPLOAD_ITEM] });
    const search = document.querySelector<HTMLInputElement>(
      'input[type="search"]',
    )!;
    await React.act(async () => typeInto(search, "harbour"));
    await React.act(async () => {
      document.querySelector<HTMLElement>('[aria-label="New folder"]')!.click();
    });
    const row = fileRow("artifact-upload");
    await React.act(async () => {
      row.focus();
      press(row, "F2");
    });
    const editor = row.querySelector<HTMLInputElement>("input")!;
    await React.act(async () => typeInto(editor, "Unsaved name"));
    listTree.mockResolvedValue({
      folders: [EMPTY_FOLDER],
      items: [UPLOAD_ITEM],
    });

    await React.act(async () => creation.resolve(EMPTY_FOLDER));

    expect(fileRow("artifact-upload").querySelector("input")).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe("Unsaved name");
    expect(search.value).toBe("harbour");
    expect(listTree).toHaveBeenCalledTimes(2);
  });

  it.each(["succeeds", "fails"])(
    "keeps a newer rename refusal visible when an earlier folder creation %s",
    async (outcome) => {
      const creation = Promise.withResolvers<LibraryFolder>();
      createFolder.mockReturnValue(creation.promise);
      renameLibraryArtifact.mockRejectedValueOnce(new Error("Name taken"));
      await renderPanel({ folders: [], items: [UPLOAD_ITEM] });
      await React.act(async () => {
        document
          .querySelector<HTMLElement>('[aria-label="New folder"]')!
          .click();
      });
      const row = fileRow("artifact-upload");
      await React.act(async () => {
        row.focus();
        press(row, "F2");
      });
      const editor = row.querySelector<HTMLInputElement>("input")!;
      await React.act(async () => typeInto(editor, "New name"));
      await React.act(async () => press(editor, "Enter"));

      expect(
        dropRegion().querySelector('[role="alert"]')?.textContent,
      ).toContain("Name taken");

      await React.act(async () => {
        if (outcome === "succeeds") {
          listTree.mockResolvedValue({
            folders: [EMPTY_FOLDER],
            items: [UPLOAD_ITEM],
          });
          creation.resolve(EMPTY_FOLDER);
        } else {
          creation.reject(new Error("Cannot create folder"));
        }
      });

      expect(fileRow("artifact-upload").querySelector("input")).toBe(editor);
      expect(editor.value).toBe("New name");
      expect(editor.readOnly).toBe(false);
      expect(editor.getAttribute("aria-invalid")).toBe("true");
      expect(
        dropRegion().querySelector('[role="alert"]')?.textContent,
      ).toContain("Name taken");
    },
  );

  it("preserves the filter and scroll position when folder creation is refused", async () => {
    const creation = Promise.withResolvers<LibraryFolder>();
    createFolder.mockReturnValue(creation.promise);
    await renderPanel({ folders: [EMPTY_FOLDER], items: [UPLOAD_ITEM] });
    const search = document.querySelector<HTMLInputElement>(
      'input[type="search"]',
    )!;
    await React.act(async () => typeInto(search, "harbour"));
    const viewport = dropRegion().querySelector<HTMLElement>(
      "[data-library-viewport]",
    )!;
    viewport.scrollTop = 90;
    const button = document.querySelector<HTMLButtonElement>(
      '[aria-label="New folder"]',
    )!;

    await React.act(async () => button.click());

    expect(button.disabled).toBe(true);
    expect(search.value).toBe("harbour");

    await React.act(async () =>
      creation.reject(new Error("Cannot create folder")),
    );

    expect(button.disabled).toBe(false);
    expect(search.value).toBe("harbour");
    expect(dropRegion().querySelector("[data-library-viewport]")).toBe(
      viewport,
    );
    expect(viewport.scrollTop).toBe(90);
    expect(dropRegion().querySelector('[role="alert"]')?.textContent).toContain(
      "Cannot create folder",
    );
  });

  it.each(["folder", "file"])(
    "keeps a refused %s rename editable across a refresh",
    async (kind) => {
      const request = Promise.withResolvers<void>();
      const rename = kind === "folder" ? renameFolder : renameLibraryArtifact;
      rename
        .mockReturnValueOnce(request.promise)
        .mockResolvedValueOnce(undefined);
      await renderPanel({ folders: [EMPTY_FOLDER], items: [UPLOAD_ITEM] });
      const row =
        kind === "folder" ? folderRow("archive") : fileRow("artifact-upload");
      await React.act(async () => {
        row.focus();
        press(row, "F2");
      });
      const editor = row.querySelector<HTMLInputElement>("input")!;
      await React.act(async () => typeInto(editor, "New name"));

      await React.act(async () => press(editor, "Enter"));

      expect(editor.readOnly).toBe(true);
      await React.act(async () => press(editor, "Enter"));
      expect(rename).toHaveBeenCalledOnce();

      await React.act(async () => request.reject(new Error("Name taken")));

      expect(listTree).toHaveBeenCalledTimes(2);
      expect(row.querySelector("input")).toBe(editor);
      expect(editor.value).toBe("New name");
      expect(editor.readOnly).toBe(false);
      expect(
        dropRegion().querySelector('[role="alert"]')?.textContent,
      ).toContain("Name taken");

      await React.act(async () => typeInto(editor, "Another name"));
      await React.act(async () => press(editor, "Enter"));

      expect(rename).toHaveBeenCalledTimes(2);
      expect(row.querySelector("input")).toBeNull();
      expect(document.activeElement).toBe(row);
    },
  );

  it("keeps focus in Search when Escape brings back a refused rename", async () => {
    const request = Promise.withResolvers<void>();
    renameLibraryArtifact.mockReturnValue(request.promise);
    await renderPanel({ folders: [], items: [UPLOAD_ITEM] });
    const row = fileRow("artifact-upload");
    await React.act(async () => {
      row.focus();
      press(row, "F2");
    });
    const editor = row.querySelector<HTMLInputElement>("input")!;
    await React.act(async () => typeInto(editor, "New name"));
    await React.act(async () => press(editor, "Enter"));
    await React.act(async () => request.reject(new Error("Name taken")));
    const search = document.querySelector<HTMLInputElement>(
      'input[type="search"]',
    )!;
    await React.act(async () => {
      search.focus();
      typeInto(search, "nothing matches");
    });

    expect(row.isConnected).toBe(false);

    await React.act(async () => press(search, "Escape"));

    const draft = fileRow("artifact-upload").querySelector("input")!;
    expect(document.activeElement).toBe(search);
    expect(draft.value).toBe("New name");
    expect(draft.selectionStart).toBe(draft.selectionEnd);
    expect(draft.getAttribute("aria-invalid")).toBe("true");
  });

  it("allows editing and cancelling a refused rename while the tree refresh is pending", async () => {
    const refresh = Promise.withResolvers<unknown>();
    renameLibraryArtifact.mockRejectedValue(new Error("Name taken"));
    await renderPanel({ folders: [], items: [UPLOAD_ITEM] });
    listTree.mockReturnValueOnce(refresh.promise);
    const row = fileRow("artifact-upload");
    await React.act(async () => {
      row.focus();
      press(row, "F2");
    });
    const editor = row.querySelector<HTMLInputElement>("input")!;
    await React.act(async () => typeInto(editor, "New name"));

    await React.act(async () => press(editor, "Enter"));

    expect(listTree).toHaveBeenCalledTimes(2);
    expect(dropRegion().querySelector('[role="alert"]')?.textContent).toContain(
      "Name taken",
    );
    expect(editor.readOnly).toBe(false);

    await React.act(async () => typeInto(editor, "Another name"));
    await React.act(async () => press(editor, "Escape"));

    expect(row.querySelector("input")).toBeNull();
    expect(renameLibraryArtifact).toHaveBeenCalledOnce();
  });

  it.each(["folder", "file"])(
    "closes a saved %s rename and allows F2 elsewhere before the tree refreshes",
    async (kind) => {
      const refresh = Promise.withResolvers<unknown>();
      const folder = { ...EMPTY_FOLDER, name: "Cold store" };
      const item = { ...RUN_ITEM, folder_id: null };
      const file = { ...item, name: "Invoices" };
      const renamingFolder = kind === "folder";
      const name = renamingFolder ? folder.name : file.name;
      renameFolder.mockResolvedValue(folder);
      renameLibraryArtifact.mockResolvedValue(file);
      await renderPanel({ folders: [EMPTY_FOLDER], items: [item] });
      listTree.mockReturnValueOnce(refresh.promise);
      const row = renamingFolder
        ? folderRow("archive")
        : fileRow("artifact-run");
      const next = renamingFolder
        ? fileRow("artifact-run")
        : folderRow("archive");
      await React.act(async () => {
        row.focus();
        press(row, "F2");
      });
      const editor = row.querySelector<HTMLInputElement>("input")!;
      await React.act(async () => typeInto(editor, name));

      await React.act(async () => press(editor, "Enter"));

      expect(listTree).toHaveBeenCalledTimes(2);
      expect(row.querySelector("input")).toBeNull();
      expect(row.dataset.treeLabel).toBe(name);

      await React.act(async () => {
        next.focus();
        press(next, "F2");
      });

      const nextEditor = next.querySelector("input");
      expect(nextEditor).not.toBeNull();
      expect(document.activeElement).toBe(nextEditor);

      await React.act(async () =>
        refresh.resolve({
          folders: [renamingFolder ? folder : EMPTY_FOLDER],
          items: [renamingFolder ? item : file],
        }),
      );

      expect(next.querySelector("input")).toBe(nextEditor);
      expect(document.activeElement).toBe(nextEditor);
    },
  );

  it("renames a folder with F2 and sends the new name", async () => {
    renameFolder.mockResolvedValue({ ...EMPTY_FOLDER, name: "Cold store" });

    await renderPanel({ folders: [EMPTY_FOLDER], items: [] });

    await React.act(async () => {
      folderRow("archive").focus();
      press(folderRow("archive"), "F2");
    });
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Folder name"]',
    );
    expect(input).not.toBeNull();

    await React.act(async () => {
      typeInto(input!, "Cold store");
    });
    await React.act(async () => {
      press(input!, "Enter");
    });

    expect(renameFolder).toHaveBeenCalledWith({
      workspaceId: expect.any(String),
      folderId: "archive",
      name: "Cold store",
    });
  });

  it.each([
    ["zoo", "fieldwork"],
    ["fieldwork", "zoo"],
  ])(
    "focuses the surviving row when deleting %s then %s before refresh",
    async (first, second) => {
      const last = { ...FIELDWORK, folder_id: "zoo", name: "Zoo" };
      const folders = [EMPTY_FOLDER, FIELDWORK, last];
      await renderPanel({ folders, items: [] });
      const firstRefresh = Promise.withResolvers<LibraryTreeData>();
      listTree
        .mockReturnValueOnce(firstRefresh.promise)
        .mockResolvedValueOnce({ folders: [EMPTY_FOLDER], items: [] });

      await selectMenuItem(await deleteItemOfFolder(first));
      await selectMenuItem(await deleteItemOfFolder(second));
      await React.act(async () => {
        firstRefresh.resolve({
          folders: folders.filter((folder) => folder.folder_id !== first),
          items: [],
        });
      });

      const survivor = folderRow("archive");
      expect(rows()).toEqual([survivor]);
      expect(document.activeElement).toBe(survivor);
      expect(survivor.tabIndex).toBe(0);
    },
  );

  it("refuses a folder delete and names what it still holds", async () => {
    deleteFolder.mockRejectedValue(new LibraryFolderNotEmptyError("fieldwork"));

    // Fieldwork holds nothing but the empty September folder, so its badge reads
    // 0 and the row offers Delete; the server counts the child folder instead.
    await renderPanel({ folders: [FIELDWORK, SEPTEMBER], items: [] });

    const deleteItem = await deleteItemOfFolder("fieldwork");
    expect(deleteItem.getAttribute("aria-disabled")).not.toBe("true");
    await selectMenuItem(deleteItem);

    await React.act(async () => {
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain(
          "Move them out first — this folder still holds 1 folder.",
        ),
      );
    });
    expect(deleteFolder).toHaveBeenCalledWith({
      workspaceId: expect.any(String),
      folderId: "fieldwork",
    });
  });

  it("refuses a folder delete the panel cannot count", async () => {
    deleteFolder.mockRejectedValue(new LibraryFolderNotEmptyError("archive"));

    // The last listing saw Archive as empty, so there is no number to state —
    // another browser filed something in it. The refusal still says so.
    await renderPanel({ folders: [EMPTY_FOLDER], items: [] });

    await selectMenuItem(await deleteItemOfFolder("archive"));

    await React.act(async () => {
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain(
          "Move them out first — this folder is not empty.",
        ),
      );
    });
    expect(document.body.textContent).not.toContain(
      "0 artifacts and 0 folders",
    );
  });

  it("names the artifact before it deletes anything", async () => {
    deleteLibraryArtifact.mockResolvedValue(undefined);

    const { workspaceId } = await renderPanel({
      folders: [FIELDWORK],
      items: [RUN_ITEM, UPLOAD_ITEM],
    });
    // Its tile is open, because a previewed artifact is the likeliest one to
    // decide against.
    await React.act(async () => {
      fileRow("artifact-upload").click();
    });

    const dialog = await confirmArtifactDelete("artifact-upload");

    // The row reads `harbour-front.jpg` because an upload is named by its file.
    expect(dialog.textContent).toContain("Delete 1 Library artifact?");
    expect(dialog.textContent).toContain("harbour-front.jpg");
    expect(deleteLibraryArtifact).not.toHaveBeenCalled();

    await React.act(async () => {
      buttonIn(dialog, "Delete 1 artifact").click();
    });

    expect(deleteLibraryArtifact).toHaveBeenCalledWith(
      workspaceId,
      "artifact-upload",
    );
    await React.act(async () => {
      await vi.waitFor(() =>
        expect(document.querySelector('[role="dialog"]')).toBeNull(),
      );
    });
    // The tree is reread the way every other Library change rereads it, and the
    // tile that was showing it goes with it.
    expect(listTree.mock.calls.length).toBeGreaterThan(1);
    expect(
      document.querySelector('[aria-label="Selected artifact"]'),
    ).toBeNull();
    expect(document.body.textContent).toContain("2 artifacts · 1 folder");
  });

  it("sends nothing when the artifact delete is answered Cancel", async () => {
    const dialog = await confirmArtifactDeleteViaRender("artifact-upload");

    await React.act(async () => {
      buttonIn(dialog, "Cancel").click();
    });

    expect(deleteLibraryArtifact).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(fileRow("artifact-upload")).not.toBeNull();
  });

  it("shows the graphs the server named and keeps the artifact", async () => {
    deleteLibraryArtifact.mockRejectedValue(
      new LibraryArtifactInUseError(
        "artifact-run",
        "Still used by: Sales, Salt maps",
      ),
    );

    await renderPanel({ folders: [FIELDWORK], items: [RUN_ITEM, UPLOAD_ITEM] });
    await React.act(async () => {
      fileRow("artifact-run").click();
    });
    const dialog = await confirmArtifactDelete("artifact-run");

    await React.act(async () => {
      buttonIn(dialog, "Delete 1 artifact").click();
    });

    await React.act(async () => {
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain(
          "Still used by: Sales, Salt maps",
        ),
      );
    });
    expect(fileRow("artifact-run")).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    // Nothing left, so the preview it was in stays open on the same artifact.
    expect(
      document.querySelector('[aria-label="Selected artifact"]'),
    ).not.toBeNull();
  });

  it("will not offer a delete to a member who cannot change the Library", async () => {
    await renderPanel({ folders: [], items: [UPLOAD_ITEM] }, vi.fn(), {
      canEdit: false,
    });

    const item = await deleteItemOfArtifact("artifact-upload");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("needs edit access");

    await selectMenuItem(item);
    expect(deleteLibraryArtifact).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps the keyboard inside the tree", async () => {
    await renderPanel({
      folders: [FIELDWORK, SEPTEMBER],
      items: [RUN_ITEM],
    });

    await React.act(async () => {
      fileRow("artifact-run").focus();
      press(fileRow("artifact-run"), "ArrowLeft");
    });
    expect(document.activeElement).toBe(folderRow("september"));

    // A folder closes before the keyboard walks out of it, as in a file tree.
    await React.act(async () => {
      press(folderRow("september"), "ArrowLeft");
    });
    expect(folderRow("september").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(folderRow("september"));

    await React.act(async () => {
      press(folderRow("september"), "ArrowLeft");
    });
    expect(document.activeElement).toBe(folderRow("fieldwork"));
  });

  it("filters the tree, not just the rows", async () => {
    await renderPanel({
      folders: [FIELDWORK, EMPTY_FOLDER],
      items: [RUN_ITEM, UPLOAD_ITEM],
    });

    const filter = document.querySelector<HTMLInputElement>(
      'input[aria-label="Filter the Library"]',
    )!;
    await React.act(async () => {
      typeInto(filter, "harbour");
    });

    expect(rows().map((element) => element.dataset.treeLabel)).toEqual([
      "harbour-front.jpg",
    ]);
  });

  it("files an artifact dropped on a folder", async () => {
    moveItems.mockResolvedValue(undefined);

    await renderPanel({ folders: [FIELDWORK], items: [UPLOAD_ITEM] });

    await React.act(async () => {
      dropPayload(folderRow("fieldwork"), {
        [ARTIFACT_DROP_TYPE]: artifactDropValue("artifact-upload"),
      });
    });

    expect(moveItems).toHaveBeenCalledWith({
      workspaceId: expect.any(String),
      artifactIds: ["artifact-upload"],
      folderId: "fieldwork",
    });
  });

  it("moves a folder dropped inside another folder", async () => {
    moveFolder.mockResolvedValue({ ...EMPTY_FOLDER, parent_id: "fieldwork" });

    await renderPanel({ folders: [FIELDWORK, EMPTY_FOLDER], items: [] });

    await React.act(async () => {
      dropPayload(folderRow("fieldwork"), { [FOLDER_DROP_TYPE]: "archive" });
    });

    expect(moveFolder).toHaveBeenCalledWith({
      workspaceId: expect.any(String),
      folderId: "archive",
      parentId: "fieldwork",
    });
  });

  it("uploads files dropped on a folder straight into it", async () => {
    uploadFile.mockResolvedValue({
      artifact_id: "artifact-new",
      filename: "core.png",
    });
    saveUploadedArtifactToLibrary.mockResolvedValue({
      ...UPLOAD_ITEM,
      artifact: { ...UPLOAD_ITEM.artifact, artifact_id: "artifact-new" },
    });
    moveItems.mockResolvedValue(undefined);

    await renderPanel({ folders: [FIELDWORK], items: [] });

    await React.act(async () => {
      dropFiles(folderRow("fieldwork"), [new File(["x"], "core.png")]);
    });

    expect(saveUploadedArtifactToLibrary).toHaveBeenCalledWith(
      expect.any(String),
      { artifact_id: "artifact-new", original_filename: "core.png" },
    );
    expect(moveItems).toHaveBeenCalledWith({
      workspaceId: expect.any(String),
      artifactIds: ["artifact-new"],
      folderId: "fieldwork",
    });
  });

  it("frees an artifact dropped on the panel background", async () => {
    moveItems.mockResolvedValue(undefined);

    await renderPanel({ folders: [FIELDWORK], items: [RUN_ITEM] });

    await React.act(async () => {
      dropPayload(dropRegion(), {
        [ARTIFACT_DROP_TYPE]: artifactDropValue("artifact-run"),
      });
    });

    expect(moveItems).toHaveBeenCalledWith({
      workspaceId: expect.any(String),
      artifactIds: ["artifact-run"],
      folderId: null,
    });
  });

  it("previews the selected artifact on the tile under the browser", async () => {
    await renderPanel({ folders: [FIELDWORK, SEPTEMBER], items: [RUN_ITEM] });

    await React.act(async () => {
      fileRow("artifact-run").click();
    });

    const tile = document.querySelector<HTMLElement>(
      '[aria-label="Selected artifact"]',
    );
    expect(tile).not.toBeNull();
    expect(tile!.textContent).toContain("Library / Fieldwork / September");
    expect(tile!.textContent).toContain("Sales › Resize");
    expect(tile!.querySelector("pre")?.textContent).toContain("plot(x),y(x)");
  });

  it("shows where a selected artifact is used in this Project", async () => {
    const { onShowUses } = await renderPanel(
      { folders: [FIELDWORK], items: [RUN_ITEM] },
      vi.fn(),
      { usedArtifactIds: new Set(["artifact-run"]) },
    );

    await React.act(async () => {
      fileRow("artifact-run").click();
    });
    await React.act(async () => {
      [
        ...document.querySelectorAll<HTMLElement>(
          '[aria-label="Selected artifact"] button',
        ),
      ]
        .find((button) => button.textContent === "Show where it's used")!
        .click();
    });

    expect(onShowUses).toHaveBeenCalledWith("artifact-run");
  });

  it("tags the rows this Project uses, and only those", async () => {
    await renderPanel(
      { folders: [], items: [RUN_ITEM, UPLOAD_ITEM] },
      vi.fn(),
      {
        usedArtifactIds: new Set(["artifact-upload"]),
      },
    );

    expect(
      fileRow("artifact-upload").querySelector("[data-in-project]")
        ?.textContent,
    ).toBe("In project");
    expect(
      fileRow("artifact-run").querySelector("[data-in-project]"),
    ).toBeNull();
  });

  it("places a file on the canvas on double-click and Enter", async () => {
    const onPlace = vi.fn();
    await renderPanel({ folders: [], items: [UPLOAD_ITEM] }, vi.fn(), {
      onPlace,
    });
    const open = vi.spyOn(window, "open").mockImplementation(() => null);

    await React.act(async () => {
      fileRow("artifact-upload").dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true }),
      );
    });
    expect(onPlace).toHaveBeenCalledWith([UPLOAD_ITEM]);

    await React.act(async () => {
      fileRow("artifact-upload").focus();
      press(fileRow("artifact-upload"), "Enter");
    });
    expect(onPlace).toHaveBeenCalledTimes(2);
    // The original moved to ⋯ Open original.
    expect(open).not.toHaveBeenCalled();
  });

  it("renames a file with F2 through the Library", async () => {
    renameLibraryArtifact.mockResolvedValue({
      ...UPLOAD_ITEM,
      name: "Harbour",
    });
    const { workspaceId } = await renderPanel({
      folders: [],
      items: [UPLOAD_ITEM],
    });

    await React.act(async () => {
      fileRow("artifact-upload").focus();
      press(fileRow("artifact-upload"), "F2");
    });
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Name"]',
    );
    expect(input?.value).toBe("harbour-front.jpg");

    await React.act(async () => {
      typeInto(input!, "Harbour");
    });
    await React.act(async () => {
      press(input!, "Enter");
    });

    expect(renameLibraryArtifact).toHaveBeenCalledWith(
      workspaceId,
      "artifact-upload",
      "Harbour",
    );
  });

  it("offers a viewer no folder or upload actions", async () => {
    await renderPanel({ folders: [FIELDWORK], items: [] }, vi.fn(), {
      canEdit: false,
    });

    expect(document.querySelector('[aria-label="New folder"]')).toBeNull();
    expect(
      document.querySelector('[aria-label="Upload files to the Library"]'),
    ).toBeNull();
    expect(
      document.querySelector('[aria-label="Actions for Fieldwork"]'),
    ).toBeNull();
  });

  it("falls back to the file icon when a thumbnail cannot load", async () => {
    await renderPanel({ folders: [], items: [UPLOAD_ITEM] });

    const image = fileRow("artifact-upload").querySelector("img");
    expect(image?.getAttribute("src")).toContain("/thumbnail?edge=128");
    await React.act(async () => {
      image!.dispatchEvent(new Event("error", { bubbles: false }));
    });

    expect(fileRow("artifact-upload").querySelector("img")).toBeNull();
  });

  it("keeps a click on a row menu from folding its folder", async () => {
    await renderPanel({ folders: [FIELDWORK, SEPTEMBER], items: [RUN_ITEM] });

    const trigger = folderRow("fieldwork").querySelector<HTMLElement>(
      '[aria-label="Actions for Fieldwork"]',
    )!;
    await React.act(async () => {
      trigger.click();
    });
    expect(folderRow("fieldwork").getAttribute("aria-expanded")).toBe("true");

    const rename = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((item) => item.textContent === "Rename")!;
    await selectMenuItem(rename);

    expect(folderRow("fieldwork").getAttribute("aria-expanded")).toBe("true");
    expect(
      document.querySelector('input[aria-label="Folder name"]'),
    ).not.toBeNull();
  });

  it("opens every folder while a filter is on, and restores the folds after", async () => {
    await renderPanel({ folders: [FIELDWORK, SEPTEMBER], items: [RUN_ITEM] });
    await React.act(async () => {
      folderRow("fieldwork").click();
    });
    expect(
      document.querySelector('[data-tree-key="file:artifact-run"]'),
    ).toBeNull();

    const filter = document.querySelector<HTMLInputElement>(
      'input[aria-label="Filter the Library"]',
    )!;
    await React.act(async () => {
      typeInto(filter, "sales");
    });
    expect(fileRow("artifact-run")).not.toBeNull();

    await React.act(async () => {
      typeInto(filter, "");
    });
    expect(folderRow("fieldwork").getAttribute("aria-expanded")).toBe("false");
  });

  it("says when a filter matches nothing", async () => {
    await renderPanel({ folders: [FIELDWORK], items: [RUN_ITEM] });

    await React.act(async () => {
      typeInto(
        document.querySelector<HTMLInputElement>(
          'input[aria-label="Filter the Library"]',
        )!,
        "kestrel",
      );
    });

    expect(rows()).toEqual([]);
    expect(document.body.textContent).toContain(
      "Nothing in the Library matches “kestrel”.",
    );
    expect(document.body.textContent).toContain("0 of 1 artifact");
  });

  it("files an artifact dropped on another into that one's folder", async () => {
    moveItems.mockResolvedValue(undefined);

    await renderPanel({
      folders: [FIELDWORK, SEPTEMBER],
      items: [RUN_ITEM, UPLOAD_ITEM],
    });

    await React.act(async () => {
      dropPayload(fileRow("artifact-run"), {
        [ARTIFACT_DROP_TYPE]: artifactDropValue("artifact-upload"),
      });
    });

    expect(moveItems).toHaveBeenCalledWith({
      workspaceId: expect.any(String),
      artifactIds: ["artifact-upload"],
      folderId: "september",
    });
  });

  it("sends nothing for a rename that keeps the name or clears it", async () => {
    await renderPanel({ folders: [EMPTY_FOLDER], items: [] });

    for (const value of ["Archive", "   "]) {
      await React.act(async () => {
        folderRow("archive").focus();
        press(folderRow("archive"), "F2");
      });
      const input = document.querySelector<HTMLInputElement>(
        'input[aria-label="Folder name"]',
      )!;
      await React.act(async () => {
        typeInto(input, value);
      });
      await React.act(async () => {
        press(input, "Enter");
      });
      expect(
        document.querySelector('input[aria-label="Folder name"]'),
      ).toBeNull();
      expect(document.activeElement).toBe(folderRow("archive"));
    }

    expect(renameFolder).not.toHaveBeenCalled();
  });

  it("closes the preview from its tile and with Escape", async () => {
    await renderPanel({ folders: [], items: [UPLOAD_ITEM] });
    const tile = () =>
      document.querySelector('[aria-label="Selected artifact"]');

    await React.act(async () => {
      fileRow("artifact-upload").click();
    });
    await React.act(async () => {
      document
        .querySelector<HTMLElement>('button[aria-label="Close preview"]')!
        .click();
    });
    expect(tile()).toBeNull();

    await React.act(async () => {
      fileRow("artifact-upload").click();
      fileRow("artifact-upload").focus();
    });
    expect(tile()).not.toBeNull();
    await React.act(async () => {
      press(fileRow("artifact-upload"), "Escape");
    });
    expect(tile()).toBeNull();
  });

  it("never previews an error page as the artifact's text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Not found", { status: 404 })),
    );
    await renderPanel({ folders: [FIELDWORK, SEPTEMBER], items: [RUN_ITEM] });

    await React.act(async () => {
      fileRow("artifact-run").click();
    });
    await React.act(async () => {
      await vi.waitFor(() =>
        expect(document.body.textContent).not.toContain("Reading preview"),
      );
    });

    const tile = document.querySelector('[aria-label="Selected artifact"]')!;
    expect(tile.querySelector("pre")).toBeNull();
    expect(tile.textContent).toContain("Preview unavailable");
    expect(tile.textContent).not.toContain("Not found");
  });

  it("says the Library could not be loaded, and never that it is empty", async () => {
    listTree.mockRejectedValue(new Error("offline"));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await React.act(async () => {
      root.render(<LibraryPanel workspaceId="unreachable" />);
    });
    await React.act(async () => {
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain(
          "The Library could not be loaded.",
        ),
      );
    });

    expect(document.body.textContent).not.toContain("The Library is empty");
  });

  it("says an unreadable artifact will not open, without hiding the row", async () => {
    await renderPanel({ folders: [], items: [BLOB_ITEM] });

    expect(document.body.textContent).toContain("scan.unknown");
    expect(fileRow("artifact-blob").textContent).toContain(
      BLOB_ARTIFACT_NOTICE,
    );
  });

  it("keeps the format and size visible for TIFF scans without loading an unsupported image", async () => {
    const tiffItem: PlacedLibraryItem = {
      artifact: {
        artifact_id: "artifact-tiff",
        artifact_type: "file.tiff",
        schema_version: 1,
        content_type: "image/tiff",
        byte_size: 54_525_952,
        sha256: null,
        content_url: "./artifacts/artifact-tiff/content",
        download_formats: [],
        metadata: {},
      },
      name: "folio-01.tif",
      provenance: {
        source: "upload",
        call_path: [],
        saved_at: "2026-09-11T12:00:00Z",
        original_filename: "folio-01.tif",
      },
      folder_id: null,
    };
    await renderPanel({ folders: [], items: [tiffItem] });

    const row = fileRow("artifact-tiff");
    expect(row.querySelector("img")).toBeNull();
    expect(row.textContent).toContain("TIFF52 MB");
  });

  it("shows file type filters only for the available categories", async () => {
    await renderPanel({ folders: [], items: [RUN_ITEM, UPLOAD_ITEM] });

    const group = document.querySelector<HTMLElement>(
      '[role="group"][aria-label="Filter by file type"]',
    );
    expect(group).not.toBeNull();
    const imagesFilter = [...group!.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Images",
    );
    expect(imagesFilter?.getAttribute("aria-pressed")).toBe("false");

    await React.act(async () => {
      imagesFilter!.click();
    });

    expect(imagesFilter?.getAttribute("aria-pressed")).toBe("true");

    expect(rows().map((el) => el.dataset.treeLabel)).toEqual([
      "harbour-front.jpg",
    ]);
    expect(document.body.textContent).toContain("1 of 2 artifacts");
  });
});

/**
 * Several artifacts selected at once: what the tree shows, what a drag carries,
 * and what one Delete asks for.
 */
describe("LibraryPanel multi-selection", () => {
  function upload(
    id: string,
    filename: string,
    artifactType = "file.png",
    folderId: string | null = null,
  ): PlacedLibraryItem {
    return {
      artifact: {
        artifact_id: id,
        artifact_type: artifactType,
        schema_version: 1,
        content_type: artifactType === "file.png" ? "image/png" : "text/csv",
        byte_size: 10,
        sha256: `hash-${id}`,
        content_url: `/api/v1/artifacts/${id}/content`,
        download_formats: [],
        metadata: {},
      },
      name: filename,
      provenance: {
        source: "upload",
        call_path: [],
        saved_at: "2026-09-11T12:00:00Z",
        original_filename: filename,
      },
      folder_id: folderId,
    };
  }

  const A = upload("art-a", "a.png");
  const B = upload("art-b", "b.png");
  const C = upload("art-c", "c.png");
  const D = upload("art-d", "d.csv", "file.csv");

  /** Every root artifact the panel lists, in the order the tree shows them. */
  function three() {
    return renderPanel({ folders: [], items: [C, A, B] });
  }

  function selectedLabels(): string[] {
    return rows()
      .filter((row) => row.getAttribute("aria-selected") === "true")
      .map((row) => row.dataset.treeLabel ?? "");
  }

  function click(
    rowId: string,
    modifiers: { metaKey?: boolean; shiftKey?: boolean } = {},
  ): Promise<void> {
    return React.act(async () => {
      fileRow(rowId).dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          ...modifiers,
        }),
      );
    });
  }

  function tile(): HTMLElement | null {
    return document.querySelector<HTMLElement>(
      '[aria-label="Selected artifact"]',
    );
  }

  /** The rows a drag starting on this row carries, as the tree wrote them. */
  async function dragFrom(rowId: string): Promise<Record<string, string>> {
    const written: Record<string, string> = {};
    const dataTransfer = {
      types: [] as string[],
      files: [],
      getData: (type: string) => written[type] ?? "",
      setData: (type: string, value: string) => {
        written[type] = value;
      },
      effectAllowed: "uninitialized",
      dropEffect: "none",
    };
    const event = new Event("dragstart", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    await React.act(async () => {
      fileRow(rowId).dispatchEvent(event);
    });
    return written;
  }

  function moveIds(written: Record<string, string>): string[] {
    return JSON.parse(written[LIBRARY_MOVE_DATA_TYPE] ?? "[]") as string[];
  }

  async function pressAction(text: string) {
    await React.act(async () => buttonIn(document.body, text).click());
  }

  it("can build a selection by tapping rows or checkboxes and place it in tree order", async () => {
    const onPlace = vi.fn();
    await renderPanel({ folders: [], items: [C, B, A] }, vi.fn(), {
      embedded: true,
      onPlace,
    });
    await pressAction("Select");
    await click("art-c");
    expect(selectedLabels()).toEqual(["c.png"]);
    expect(tile()).toBeNull();

    await React.act(async () => {
      fileRow("art-a")
        .querySelector<HTMLElement>(
          '[role="checkbox"][aria-label="Select a.png"]',
        )!
        .click();
    });
    expect(selectedLabels()).toEqual(["a.png", "c.png"]);
    expect(moveIds(await dragFrom("art-c"))).toEqual(["art-a", "art-c"]);
    await pressAction("Place on canvas");
    expect(onPlace).toHaveBeenCalledWith([A, C]);
    await pressAction("Done");
    expect(document.querySelector('[role="checkbox"]')).toBeNull();
    expect(selectedLabels()).toEqual(["a.png", "c.png"]);
    await React.act(async () =>
      document
        .querySelector<HTMLElement>('[aria-label="Clear selection"]')!
        .click(),
    );
    expect(selectedLabels()).toEqual([]);
  });

  it("shows filtered-out selections and limits Select visible to the filtered tree", async () => {
    await three();
    await pressAction("Select");
    await click("art-a");
    const search = document.querySelector<HTMLInputElement>(
      'input[aria-label="Filter the Library"]',
    )!;
    await React.act(async () => typeInto(search, "b.png"));
    expect(document.body.textContent).toContain("1 selected · 1 hidden");
    await pressAction("Select visible");
    expect(selectedLabels()).toEqual(["b.png"]);
    await React.act(async () => press(search, "Escape"));
    expect(search.value).toBe("");
    expect(selectedLabels()).toEqual(["b.png"]);

    await React.act(async () => {
      fileRow("art-a").focus();
      press(fileRow("art-a"), "Enter");
    });
    expect(selectedLabels()).toEqual(["a.png", "b.png"]);
    await React.act(async () => press(fileRow("art-a"), "Escape"));
    expect(selectedLabels()).toEqual([]);
    expect(document.querySelector('[role="checkbox"]')).toBeNull();
  });

  it("keeps keyboard select-all inside the tree and excludes folded descendants", async () => {
    await renderPanel({
      folders: [FIELDWORK],
      items: [{ ...C, folder_id: "fieldwork" }, A, B],
    });
    await React.act(async () => folderRow("fieldwork").click());
    await React.act(async () => {
      fileRow("art-b").focus();
      press(fileRow("art-b"), "a", { metaKey: true });
    });
    expect(selectedLabels()).toEqual(["a.png", "b.png"]);
    await React.act(async () => folderRow("fieldwork").click());
    expect(selectedLabels()).toEqual(["a.png", "b.png"]);
  });

  it("selects one row at a time until a second modifier says otherwise", async () => {
    await three();

    await click("art-a");
    expect(selectedLabels()).toEqual(["a.png"]);
    // One selected artifact is the one case the preview tile has anything to say
    // about, so it is up.
    expect(tile()).not.toBeNull();

    await click("art-b");
    expect(selectedLabels()).toEqual(["b.png"]);

    await click("art-c", { metaKey: true });
    expect(selectedLabels()).toEqual(["b.png", "c.png"]);
  });

  it("counts a shift range over the rows on screen and drops the preview", async () => {
    await renderPanel({ folders: [], items: [A, B, C, D] });

    await click("art-a");
    await click("art-c", { shiftKey: true });

    expect(selectedLabels()).toEqual(["a.png", "b.png", "c.png"]);
    // Two artifacts have no one preview, and a tile showing one of three would
    // claim to be what a drag or a delete means.
    expect(tile()).toBeNull();
    expect(document.body.textContent).toContain("3 selected");
    expect(document.body.textContent).toContain("4 artifacts · 0 folders");
  });

  it("counts a range upwards from the anchor just the same", async () => {
    await renderPanel({ folders: [], items: [A, B, C, D] });

    await click("art-d");
    await click("art-b", { shiftKey: true });

    expect(selectedLabels()).toEqual(["b.png", "c.png", "d.csv"]);
  });

  it("clears the selection on Escape, preview and all", async () => {
    await three();
    await click("art-a");
    await click("art-b", { shiftKey: true });
    expect(selectedLabels()).toHaveLength(2);

    await React.act(async () => {
      press(rows()[0]!, "Escape");
    });

    expect(selectedLabels()).toEqual([]);
    expect(tile()).toBeNull();
  });

  it("lists hidden selections and warns about permanent workspace deletion before confirming", async () => {
    await three();
    await click("art-a");
    await click("art-b", { metaKey: true });
    const search = document.querySelector<HTMLInputElement>(
      'input[aria-label="Filter the Library"]',
    )!;
    await React.act(async () => typeInto(search, "b.png"));

    const dialog = await confirmArtifactDelete("art-b");

    expect(dialog.textContent).toContain("Delete 2 Library artifacts?");
    expect(dialog.textContent).toContain("1 selected artifact is hidden.");
    expect(dialog.textContent).toContain(
      "affects everyone in this workspace and cannot be undone.",
    );
    expect(
      [...dialog.querySelectorAll("li")].map((li) => li.textContent),
    ).toEqual(["b.png", "a.png (hidden)"]);
    expect(deleteLibraryArtifact).not.toHaveBeenCalled();

    await React.act(async () => buttonIn(dialog, "Delete 2 artifacts").click());

    expect(deleteLibraryArtifact.mock.calls.map(([, id]) => id)).toEqual([
      "art-b",
      "art-a",
    ]);
  });

  it("asks for the whole selection when the row asked about is part of it", async () => {
    await three();
    await click("art-a");
    await click("art-b", { metaKey: true });
    deleteLibraryArtifact.mockResolvedValue(undefined);

    const dialog = await confirmArtifactDelete("art-a");
    expect(dialog.textContent).toContain("Delete 2 Library artifacts?");

    await React.act(async () => {
      buttonIn(dialog, "Delete 2 artifacts").click();
    });

    // Tree order, one call each, whatever order the rows were clicked in.
    await React.act(async () => {
      await vi.waitFor(() =>
        expect(deleteLibraryArtifact.mock.calls.length).toBe(2),
      );
    });
    expect(deleteLibraryArtifact.mock.calls.map(([, id]) => id)).toEqual([
      "art-a",
      "art-b",
    ]);
    expect(selectedLabels()).toEqual([]);
  });

  it("deletes one row when the row asked about is outside the selection", async () => {
    await renderPanel({ folders: [], items: [A, B, D] });
    deleteLibraryArtifact.mockResolvedValue(undefined);
    await click("art-a");
    await click("art-b", { metaKey: true });

    const dialog = await confirmArtifactDelete("art-d");
    expect(dialog.textContent).toContain("Delete 1 Library artifact?");
    expect(dialog.textContent).toContain("d.csv");
    expect(dialog.textContent).not.toContain("hidden");

    await React.act(async () => {
      buttonIn(dialog, "Delete 1 artifact").click();
    });

    await React.act(async () => {
      await vi.waitFor(() =>
        expect(deleteLibraryArtifact.mock.calls).toEqual([
          [expect.any(String), "art-d"],
        ]),
      );
    });
    // The two rows the user had selected are nothing to do with that delete.
    expect(selectedLabels()).toEqual(["a.png", "b.png"]);
  });

  it("extends selection from the anchor with a Shift checkbox click", async () => {
    await renderPanel({ folders: [], items: [A, B, C] }, vi.fn(), {
      embedded: true,
      onPlace: vi.fn(),
    });
    await pressAction("Select");
    await click("art-a");
    const box =
      fileRow("art-c").querySelector<HTMLElement>('[role="checkbox"]')!;

    await React.act(async () => {
      box.dispatchEvent(
        new MouseEvent("click", { bubbles: true, shiftKey: true }),
      );
    });

    expect(selectedLabels()).toEqual(["a.png", "b.png", "c.png"]);
  });

  it("returns focus to the next surviving row after confirmed deletion", async () => {
    await renderPanel({ folders: [], items: [A, B, C] });
    const dialog = await confirmArtifactDelete("art-b");
    listTree.mockResolvedValue({ folders: [], items: [A, C] });

    await React.act(async () => buttonIn(dialog, "Delete 1 artifact").click());

    expect(document.activeElement).toBe(fileRow("art-c"));
  });

  it("keeps the artifact that refused selected, and names it once", async () => {
    await renderPanel({ folders: [], items: [A, B, D] });
    deleteLibraryArtifact.mockImplementation(
      async (_workspaceId: string, artifactId: string) => {
        if (artifactId === "art-b") {
          throw new LibraryArtifactInUseError(
            artifactId,
            "Still used by: Salt maps",
          );
        }
      },
    );

    await click("art-a");
    await click("art-b", { metaKey: true });
    await click("art-d", { metaKey: true });

    const dialog = await confirmArtifactDelete("art-a");
    await React.act(async () => {
      buttonIn(dialog, "Delete 3 artifacts").click();
    });

    await React.act(async () => {
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain(
          "2 artifacts deleted. 1 artifact could not be deleted.",
        ),
      );
    });
    expect(document.activeElement).toBe(fileRow("art-b"));
    expect(
      document.querySelector('[role="alert"] details')?.textContent,
    ).toContain("b.png Still used by: Salt maps");
    // A refusal never stops the artifact after it.
    expect(deleteLibraryArtifact.mock.calls.map(([, id]) => id)).toEqual([
      "art-a",
      "art-b",
      "art-d",
    ]);
    // What refused stays selected so the user can see it; what went away is gone
    // from the tree and from the selection with it.
    expect(selectedLabels()).toEqual(["b.png"]);
    expect(fileRow("art-b")).not.toBeNull();
  });

  it("offers the keyboard delete to a member who cannot edit and takes nothing", async () => {
    await renderPanel({ folders: [], items: [A, B] }, vi.fn(), {
      canEdit: false,
    });

    await click("art-a");
    await React.act(async () => {
      press(fileRow("art-a"), "Delete");
    });

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(deleteLibraryArtifact).not.toHaveBeenCalled();
  });

  it("carries an arrow held with a modifier into the selection", async () => {
    await renderPanel({ folders: [], items: [A, B, D] });
    await click("art-a");

    await React.act(async () => {
      const row = fileRow("art-a");
      row.focus();
      press(row, "ArrowDown", { shiftKey: true });
    });

    // The arrow moved to the next row and took the run with it, exactly as
    // Shift-click on that row would have.
    expect(selectedLabels()).toEqual(["a.png", "b.png"]);
    expect(document.activeElement).toBe(fileRow("art-b"));
  });

  it("asks for the selection from the keyboard as well", async () => {
    await renderPanel({ folders: [], items: [A, B, D] });
    await click("art-a");
    await click("art-d", { metaKey: true });

    await React.act(async () => {
      fileRow("art-d").focus();
      press(fileRow("art-d"), "Backspace");
    });

    const dialog = confirmDialog();
    expect(dialog.textContent).toContain("Delete 2 Library artifacts?");
    expect(deleteLibraryArtifact).not.toHaveBeenCalled();
  });

  it("carries the whole selection in a drag from one of its rows", async () => {
    await renderPanel({ folders: [FIELDWORK], items: [A, B, D] });
    await click("art-a");
    await click("art-b", { metaKey: true });

    const written = await dragFrom("art-a");

    expect(moveIds(written)).toEqual(["art-a", "art-b"]);
    const drop = written[ARTIFACT_DROP_TYPE];
    if (!drop) throw new Error("expected a drop payload");
    // Two images, one sequence card, so there is nothing to group.
    expect(written[ARTIFACT_GROUPS_DATA_TYPE]).toBeUndefined();
    expect(JSON.parse(drop).value.item_refs).toHaveLength(2);
  });

  it("splits a selection of mixed kinds into one card each", async () => {
    await renderPanel({ folders: [], items: [A, B, D] });
    await click("art-a");
    await click("art-d", { metaKey: true });

    const written = await dragFrom("art-a");

    expect(moveIds(written)).toEqual(["art-a", "art-d"]);
    const groupsPayload = written[ARTIFACT_GROUPS_DATA_TYPE];
    if (!groupsPayload) throw new Error("expected drop groups");
    const groups = JSON.parse(groupsPayload);
    expect(
      groups.map((group: { value: Record<string, unknown>; shape: string }) => [
        group.value.artifact_type,
        group.shape,
      ]),
    ).toEqual([
      ["file.png", "one"],
      ["file.csv", "one"],
    ]);
    // A canvas that predates grouped drops still lands the first card.
    const drop = written[ARTIFACT_DROP_TYPE];
    if (!drop) throw new Error("expected a drop payload");
    expect(JSON.parse(drop).value.artifact_type).toBe("file.png");
  });

  it("carries one row when the dragged row is outside the selection", async () => {
    await renderPanel({ folders: [], items: [A, B, D] });
    await click("art-a");
    await click("art-b", { metaKey: true });

    const written = await dragFrom("art-d");

    expect(moveIds(written)).toEqual(["art-d"]);
    expect(written[ARTIFACT_GROUPS_DATA_TYPE]).toBeUndefined();
    // The panel follows the drag: what it has selected is what was dragged.
    expect(selectedLabels()).toEqual(["d.csv"]);
  });

  it("moves every artifact of a dropped selection into the folder it lands on", async () => {
    await renderPanel({ folders: [FIELDWORK], items: [A, B, D] });
    moveItems.mockResolvedValue(undefined);

    await React.act(async () => {
      dropPayload(folderRow("fieldwork"), {
        [LIBRARY_MOVE_DATA_TYPE]: JSON.stringify(["art-a", "art-b"]),
        [ARTIFACT_DROP_TYPE]: artifactDropValue("art-a"),
      });
    });

    expect(moveItems).toHaveBeenCalledWith({
      workspaceId: expect.any(String),
      artifactIds: ["art-a", "art-b"],
      folderId: "fieldwork",
    });
  });

  it("files an artifact dragged from the canvas, which carries no move list", async () => {
    await renderPanel({ folders: [FIELDWORK], items: [A] });
    moveItems.mockResolvedValue(undefined);

    await React.act(async () => {
      dropPayload(folderRow("fieldwork"), {
        [ARTIFACT_DROP_TYPE]: artifactDropValue("art-a"),
      });
    });

    expect(moveItems).toHaveBeenCalledWith({
      workspaceId: expect.any(String),
      artifactIds: ["art-a"],
      folderId: "fieldwork",
    });
  });
});

it("moves a folder via Shift+F10, omitting itself and descendants", async () => {
  const { workspaceId } = await renderPanel({
    folders: [FIELDWORK, SEPTEMBER, EMPTY_FOLDER],
    items: [],
  });
  const source = folderRow("fieldwork");
  const stops = rows()
    .flatMap((row) => [row, ...row.querySelectorAll<HTMLElement>("button")])
    .filter((el) => el.tabIndex === 0);
  expect(stops).toHaveLength(1);
  await React.act(async () => {
    source.focus();
    press(source, "F10", { shiftKey: true });
  });
  const item = Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ).find((el) => el.textContent === "Move to folder…")!;

  await selectMenuItem(item);

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(
    Array.from(
      dialog.querySelectorAll('[role="listitem"] button'),
      (el) => el.textContent,
    ),
  ).toEqual(["Library (no folder)", "Archive"]);
  listTree.mockResolvedValue({
    folders: [{ ...FIELDWORK, parent_id: "archive" }, SEPTEMBER, EMPTY_FOLDER],
    items: [],
  });

  await React.act(async () => buttonIn(dialog, "Archive").click());

  expect(moveFolder).toHaveBeenCalledWith({
    workspaceId,
    folderId: "fieldwork",
    parentId: "archive",
  });
  expect(document.activeElement).toBe(folderRow("fieldwork"));
  expect(document.body.textContent).toContain("Moved to Archive.");
});

it("keeps the image frame and shows a fallback after a preview fails", async () => {
  await renderPanel({ folders: [], items: [UPLOAD_ITEM] });
  await React.act(async () => fileRow("artifact-upload").click());
  const image = document.querySelector<HTMLImageElement>(
    '[aria-label="Selected artifact"] img',
  )!;
  const frame = image.parentElement!;

  React.act(() => {
    image.dispatchEvent(new Event("error"));
  });

  expect(frame.isConnected).toBe(true);
  expect(frame.textContent).toContain("Preview unavailable");
  expect(frame.querySelector("img")).toBeNull();
});
