import { describe, expect, it } from "vitest";

import type { PlacedLibraryItem } from "@/lib/api";

import {
  addFilesPlacement,
  addFilesReducer,
  entriesFolderName,
  fileKind,
  initialAddFilesState,
  needsAddFilesDialog,
  orderedEntries,
  resolveAddFilesFolder,
  type AddFilesEntry,
} from "./add-files-reducer";

function entry(path: string, type = "image/jpeg"): AddFilesEntry {
  const name = path.split("/").pop() ?? path;
  return { file: new File(["x"], name, { type }), path };
}

function item(id: string, type = "image"): PlacedLibraryItem {
  return {
    artifact: {
      artifact_id: id,
      artifact_type: type,
      schema_version: 1,
      sha256: null,
    },
    folder_id: null,
  } as unknown as PlacedLibraryItem;
}

describe("add files", () => {
  it("asks only for several files or a folder", () => {
    expect(needsAddFilesDialog([entry("a.jpg")], false)).toBe(false);
    expect(needsAddFilesDialog([entry("a.jpg"), entry("b.jpg")], false)).toBe(
      true,
    );
    expect(needsAddFilesDialog([entry("Parish/a.jpg")], true)).toBe(true);
  });

  it("starts as one list in the Project's folder when the files share a kind", () => {
    const state = initialAddFilesState([entry("a.jpg"), entry("b.png")], {
      projectName: "Parish 1843",
    });
    expect(state.layout).toBe("list");
    expect(state.folder).toEqual({ kind: "named", name: "Parish 1843" });
  });

  it("starts as one list per kind for mixed files and refuses one list", () => {
    const state = initialAddFilesState(
      [entry("a.jpg"), entry("b.pdf", "application/pdf")],
      { projectName: "P" },
    );
    expect(state.layout).toBe("perKind");
    expect(addFilesReducer(state, { type: "layout", layout: "list" })).toBe(
      state,
    );
    expect(
      addFilesReducer(state, { type: "layout", layout: "cards" }).layout,
    ).toBe("cards");
  });

  it("names the folder after a picked folder", () => {
    const entries = [entry("Parish 1843/p2.jpg"), entry("Parish 1843/p1.jpg")];
    expect(entriesFolderName(entries)).toBe("Parish 1843");
    expect(
      initialAddFilesState(entries, {
        projectName: "P",
        folderName: "Parish 1843",
      }).folder,
    ).toEqual({ kind: "named", name: "Parish 1843" });
  });

  it("orders by file name, naturally, or as selected", () => {
    const entries = [entry("p10.jpg"), entry("p2.jpg"), entry("p1.jpg")];
    expect(
      orderedEntries({ entries, order: "name" }).map((e) => e.path),
    ).toEqual(["p1.jpg", "p2.jpg", "p10.jpg"]);
    expect(
      orderedEntries({ entries, order: "selected" }).map((e) => e.path),
    ).toEqual(["p10.jpg", "p2.jpg", "p1.jpg"]);
  });

  it("tells kinds apart", () => {
    expect(fileKind({ name: "scan.TIF", type: "" })).toBe("image");
    expect(fileKind({ name: "a.pdf", type: "" })).toBe("pdf");
    expect(fileKind({ name: "a.csv", type: "" })).toBe("table");
  });

  it("places one list per type, or one card per file", () => {
    const items = [item("a"), item("b"), item("c", "pdf")];
    expect(addFilesPlacement("list", items)).toHaveLength(2);
    expect(addFilesPlacement("cards", items)).toHaveLength(3);
    const [list] = addFilesPlacement("list", items);
    expect(list && "item_refs" in list ? list.item_refs.length : 0).toBe(2);
  });

  it("finds the named root folder or creates it", () => {
    const folders = [
      { folder_id: "f1", parent_id: null, name: "parish 1843" },
      { folder_id: "f2", parent_id: "f1", name: "Other" },
    ];
    expect(
      resolveAddFilesFolder({ kind: "named", name: "Parish 1843" }, folders),
    ).toEqual({ kind: "id", id: "f1" });
    expect(
      resolveAddFilesFolder({ kind: "named", name: "Other" }, folders),
    ).toEqual({ kind: "create", name: "Other" });
    expect(resolveAddFilesFolder({ kind: "none" }, folders)).toBeNull();
  });
});
