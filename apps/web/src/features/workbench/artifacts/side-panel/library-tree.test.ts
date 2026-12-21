import { describe, expect, it } from "vitest";

import type { LibraryFolder, PlacedLibraryItem } from "@/lib/api";

import {
  buildLibraryTree,
  countLibraryArtifacts,
  flattenLibraryRows,
  formatLibraryByteSize,
  isBrowserRenderableImage,
  isThumbnailableImage,
  libraryArtifactCategory,
  libraryFileBadge,
  libraryFileDisplayName,
  libraryFileIcon,
  libraryFileRowMeta,
  libraryFileSubtitle,
  libraryFolderPath,
  libraryProvenanceLine,
  libraryTypeTitles,
  uniqueLibraryFolderName,
} from "./library-tree";

function item(
  id: string,
  overrides: Partial<{
    name: string;
    artifact_type: string;
    content_type: string;
    byte_size: number | null;
    original_filename: string | null;
    source: "upload" | "instance";
    call_path?: readonly string[];
    saved_at: string;
    folder_id: string | null;
  }> = {},
): PlacedLibraryItem {
  return {
    artifact: {
      artifact_id: id,
      artifact_type: overrides.artifact_type ?? "file.png",
      schema_version: 1,
      sha256: `hash-${id}`,
      content_url: `/v1/artifacts/${id}/content`,
      content_type:
        overrides.content_type === undefined
          ? "image/png"
          : overrides.content_type,
      byte_size: overrides.byte_size === undefined ? 2048 : overrides.byte_size,
    },
    name: overrides.name ?? id,
    provenance: {
      source: overrides.source ?? "upload",
      // Every provenance names its call path: an upload has none, and that is
      // stated rather than left to a missing key.
      call_path: overrides.call_path ?? [],
      original_filename:
        overrides.original_filename === undefined
          ? `${id}.png`
          : overrides.original_filename,
      saved_at: overrides.saved_at ?? "2026-01-01T00:00:00Z",
    },
    folder_id: overrides.folder_id ?? null,
  };
}

function folder(
  id: string,
  name: string,
  parentId: string | null,
): LibraryFolder {
  return {
    folder_id: id,
    workspace_id: "ws",
    parent_id: parentId,
    name,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

describe("buildLibraryTree", () => {
  it("nests user folders to any depth", () => {
    const tree = buildLibraryTree({
      folders: [
        folder("field", "Fieldwork", null),
        folder("sep", "September", "field"),
        folder("raw", "Raw photos", "sep"),
      ],
      items: [],
    });

    const field = tree[0];
    expect(field?.kind).toBe("folder");
    expect(field?.kind === "folder" && field.nodes[0]?.key).toBe("folder:sep");

    const september = field?.kind === "folder" ? field.nodes[0] : null;
    expect(september?.kind === "folder" && september.nodes[0]?.key).toBe(
      "folder:raw",
    );
  });

  it("keeps artifacts that are not filed anywhere at the root", () => {
    const tree = buildLibraryTree({
      folders: [folder("field", "Fieldwork", null)],
      items: [item("loose"), item("filed", { folder_id: "field" })],
    });

    expect(tree.map((node) => node.key)).toEqual([
      "folder:field",
      "file:loose",
    ]);
  });

  it("lists folders before artifacts inside a folder", () => {
    const tree = buildLibraryTree({
      folders: [
        folder("field", "Fieldwork", null),
        folder("zeta", "Zeta", "field"),
      ],
      items: [item("aaa", { folder_id: "field" })],
    });

    const fieldwork = tree[0];
    expect(
      fieldwork?.kind === "folder" && fieldwork.nodes.map((n) => n.key),
    ).toEqual(["folder:zeta", "file:aaa"]);
  });

  it("counts every artifact under a folder, however deeply filed", () => {
    const tree = buildLibraryTree({
      folders: [
        folder("field", "Fieldwork", null),
        folder("sep", "September", "field"),
      ],
      items: [
        item("a", { folder_id: "field" }),
        item("b", { folder_id: "sep" }),
        item("c", { folder_id: "sep" }),
      ],
    });

    const fieldwork = tree[0];
    expect(fieldwork?.kind === "folder" && fieldwork.total).toBe(3);
  });

  it("drops folders with nothing matching under a filter", () => {
    const tree = buildLibraryTree({
      folders: [
        folder("field", "Fieldwork", null),
        folder("rep", "Reports", null),
      ],
      items: [item("plot.png", { folder_id: "rep" })],
      query: "plot",
    });

    expect(tree.map((node) => node.key)).toEqual(["folder:rep"]);
  });

  it("keeps the path to a matching artifact", () => {
    const tree = buildLibraryTree({
      folders: [
        folder("field", "Fieldwork", null),
        folder("sep", "September", "field"),
      ],
      items: [
        item("core-samples.csv", {
          folder_id: "sep",
          content_type: "text/csv",
        }),
      ],
      query: "core",
    });

    const fieldwork = tree[0];
    const september = fieldwork?.kind === "folder" ? fieldwork.nodes[0] : null;
    const sample = september?.kind === "folder" ? september.nodes[0] : null;
    expect(fieldwork?.key).toBe("folder:field");
    expect(september?.key).toBe("folder:sep");
    expect(sample?.key).toBe("file:core-samples.csv");
  });

  it("reveals a folder that matches by name", () => {
    const tree = buildLibraryTree({
      folders: [folder("field", "Fieldwork", null)],
      items: [item("photo.png", { folder_id: "field" })],
      query: "fieldwork",
    });

    const fieldwork = tree[0];
    expect(
      fieldwork?.kind === "folder" && fieldwork.nodes.map((n) => n.key),
    ).toEqual(["file:photo.png"]);
  });

  it("sorts by name or by most recently saved", () => {
    const items = [
      item("beta", { saved_at: "2026-02-01T00:00:00Z" }),
      item("alpha", { saved_at: "2026-01-01T00:00:00Z" }),
    ];

    expect(
      buildLibraryTree({ folders: [], items }).map((node) => node.key),
    ).toEqual(["file:alpha", "file:beta"]);
    expect(
      buildLibraryTree({ folders: [], items, sort: "recent" }).map(
        (node) => node.key,
      ),
    ).toEqual(["file:beta", "file:alpha"]);
  });
});

describe("flattenLibraryRows", () => {
  const folders = [
    folder("field", "Fieldwork", null),
    folder("sep", "September", "field"),
  ];
  const items = [item("a", { folder_id: "sep" }), item("loose")];

  it("walks the tree in the order the panel paints it", () => {
    const rows = flattenLibraryRows(buildLibraryTree({ folders, items }));
    expect(rows.map((row) => row.key)).toEqual([
      "folder:field",
      "folder:sep",
      "file:a",
      "file:loose",
    ]);
  });

  it("stops descending into collapsed folders", () => {
    const rows = flattenLibraryRows(buildLibraryTree({ folders, items }), {
      collapsed: new Set(["folder:field"]),
    });
    expect(rows.map((row) => row.key)).toEqual(["folder:field", "file:loose"]);
  });
});

describe("countLibraryArtifacts", () => {
  it("counts filed and root artifacts once each", () => {
    const tree = buildLibraryTree({
      folders: [folder("field", "Fieldwork", null)],
      items: [item("a", { folder_id: "field" }), item("loose")],
    });
    expect(countLibraryArtifacts(tree)).toBe(2);
  });

  it("counts only what a filter leaves in the tree", () => {
    const tree = buildLibraryTree({
      folders: [folder("field", "Fieldwork", null)],
      items: [
        item("kestrel", { folder_id: "field" }),
        item("harrier", { folder_id: "field" }),
        item("kestrel-loose"),
      ],
      query: "kestrel",
    });
    expect(countLibraryArtifacts(tree)).toBe(2);
  });
});

describe("parent links", () => {
  it("names the folder each row sits in, or null at the root", () => {
    const rows = flattenLibraryRows(
      buildLibraryTree({
        folders: [
          folder("field", "Fieldwork", null),
          folder("sep", "September", "field"),
        ],
        items: [item("a", { folder_id: "sep" }), item("loose")],
      }),
    );
    expect(rows.map((row) => [row.key, row.parentId])).toEqual([
      ["folder:field", null],
      ["folder:sep", "field"],
      ["file:a", "sep"],
      ["file:loose", null],
    ]);
  });
});

describe("uniqueLibraryFolderName", () => {
  it("numbers a new folder past the names its siblings already use", () => {
    const folders = [
      folder("a", "new folder", null),
      folder("b", "New folder 2", null),
      folder("c", "New folder", "a"),
    ];
    expect(uniqueLibraryFolderName(folders, null)).toBe("New folder 3");
    expect(uniqueLibraryFolderName(folders, "a")).toBe("New folder 2");
    expect(uniqueLibraryFolderName(folders, "b")).toBe("New folder");
  });
});

describe("libraryFileIcon", () => {
  it("follows the bytes, not the folder", () => {
    expect(libraryFileIcon(item("a"))).toBe("image");
    expect(
      libraryFileIcon(
        item("b", { artifact_type: "table.csv@1", content_type: "text/csv" }),
      ),
    ).toBe("table");
    expect(
      libraryFileIcon(
        item("c", {
          artifact_type: "scalar.text@1",
          content_type: "text/plain",
        }),
      ),
    ).toBe("text");
    expect(
      libraryFileIcon(
        item("d", {
          artifact_type: "model.weights@1",
          content_type: "application/octet-stream",
        }),
      ),
    ).toBe("model");
    expect(
      libraryFileIcon(
        item("e", {
          artifact_type: "file.blob@1",
          content_type: "application/octet-stream",
        }),
      ),
    ).toBe("other");
  });
});

describe("libraryFolderPath", () => {
  const folders = [
    folder("field", "Fieldwork", null),
    folder("sep", "September", "field"),
  ];

  it("names the route to a folder from the root", () => {
    expect(libraryFolderPath(folders, "sep")).toEqual([
      "Fieldwork",
      "September",
    ]);
    expect(libraryFolderPath(folders, null)).toEqual([]);
  });
});

describe("the rows keep the Library's file naming", () => {
  it("prefers the filename an upload arrived with", () => {
    expect(
      libraryFileDisplayName(
        item("photo", { original_filename: "IMG_0042.png" }),
      ),
    ).toBe("IMG_0042.png");
    expect(
      libraryFileDisplayName(
        item("run", {
          name: "Scan result",
          source: "instance",
          call_path: [],
          original_filename: null,
        }),
      ),
    ).toBe("Scan result");
  });

  it("shows a renamed upload by its new name, once the type titles are known", () => {
    const titles = libraryTypeTitles([
      { key: { id: "file.png", schema_version: 1 }, title: "PNG image" },
    ]);
    const fresh = item("photo", {
      name: "PNG image",
      original_filename: "IMG_0042.png",
    });
    const renamed = item("photo", {
      name: "Harbour, east side",
      original_filename: "IMG_0042.png",
    });
    expect(libraryFileDisplayName(fresh, titles)).toBe("IMG_0042.png");
    expect(libraryFileDisplayName(renamed, titles)).toBe("Harbour, east side");
    // Without the catalog a rename cannot be told from the fallback.
    expect(libraryFileDisplayName(renamed)).toBe("IMG_0042.png");
    expect(libraryTypeTitles([])).toBeUndefined();
  });

  it("puts the size before where it came from", () => {
    expect(libraryFileSubtitle(item("photo", { byte_size: 2048 }))).toBe(
      "2\u00a0KiB · uploaded",
    );
    expect(
      libraryFileSubtitle(
        item("run", {
          source: "instance",
          call_path: [],
          byte_size: null,
          original_filename: null,
        }),
      ),
    ).toBe("saved from a node");
  });

  it("reads a saved artifact's birth record from its provenance", () => {
    const runItem: PlacedLibraryItem = {
      ...item("run", { source: "instance", original_filename: null }),
      provenance: {
        source: "instance",
        call_path: [],
        project_id: "p",
        project_title: "Field ops",
        graph_id: "g",
        graph_title: "Site survey",
        node_id: "n",
        node_title: "GeoTIFF scan",
        result_fingerprint: "fp-1",
        saved_at: "2026-01-01T00:00:00Z",
      },
    };
    // The row names the node the artifact came from. It does not name a revision
    // or a Run: the Run retired once the result was stored, and the artifact
    // outlives both.
    expect(libraryProvenanceLine(runItem)).toBe(
      "Field ops › Site survey › GeoTIFF scan",
    );
  });

  it("formats byte sizes the way the folder list reads", () => {
    expect(formatLibraryByteSize(512)).toBe("512\u00a0B");
    expect(formatLibraryByteSize(2048)).toBe("2\u00a0KiB");
    expect(formatLibraryByteSize(5_400_000)).toBe("5.1\u00a0MiB");
    expect(formatLibraryByteSize(null)).toBeNull();
  });
});

describe("file-type badges, renderable images, and category filtering", () => {
  it("resizes only the image formats the thumbnail route reads", () => {
    for (const contentType of [
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "image/bmp",
      "image/png; charset=binary",
    ]) {
      expect(
        isThumbnailableImage(item("a", { content_type: contentType })),
      ).toBe(true);
    }
    // A browser paints these, but the route does not resize them, so the row
    // keeps showing the stored bytes.
    for (const contentType of ["image/svg+xml", "image/avif", "image/tiff"]) {
      expect(
        isThumbnailableImage(item("a", { content_type: contentType })),
      ).toBe(false);
    }
  });

  it("distinguishes browser-renderable images from archival TIFF/JP2 scans", () => {
    expect(
      isBrowserRenderableImage(
        item("jpg", {
          content_type: "image/jpeg",
          original_filename: "folio.jpg",
        }),
      ),
    ).toBe(true);
    expect(
      isBrowserRenderableImage(
        item("tif", {
          content_type: "image/tiff",
          original_filename: "folio-01.tif",
        }),
      ),
    ).toBe(false);
  });

  it("derives crisp badge extensions, icons, and 2-line row metadata", () => {
    const tiff = item("scan", {
      artifact_type: "file.tiff@1",
      content_type: "image/tiff",
      byte_size: 54_525_952,
      original_filename: "cartulary-01.tiff",
    });
    expect(libraryFileBadge(tiff)).toEqual({
      kind: "image",
      ext: "TIF",
      typeLabel: "TIFF",
    });
    expect(libraryFileRowMeta(tiff)).toEqual(["TIFF", "52\u00a0MiB"]);

    const geo = item("map", {
      artifact_type: "geo.feature_collection@1",
      content_type: "application/geo+json",
      byte_size: 4096,
      original_filename: "parishes.geojson",
    });
    expect(libraryFileBadge(geo)).toEqual({
      kind: "map",
      ext: "GEO",
      typeLabel: "GeoJSON",
    });
    expect(libraryArtifactCategory(geo)).toBe("image");

    const csv = item("tbl", {
      artifact_type: "table.csv@1",
      content_type: "text/csv",
      byte_size: 1024,
      original_filename: "census.csv",
    });
    expect(libraryFileBadge(csv)).toEqual({
      kind: "table",
      ext: "CSV",
      typeLabel: "CSV",
    });
    expect(libraryArtifactCategory(csv)).toBe("table");

    const pdf = item("doc", {
      artifact_type: "file.pdf@1",
      content_type: "application/pdf",
      byte_size: 8192,
      original_filename: "charter.pdf",
    });
    expect(libraryFileBadge(pdf)).toEqual({
      kind: "text",
      ext: "PDF",
      typeLabel: "PDF",
    });
    expect(libraryArtifactCategory(pdf)).toBe("doc");
  });

  it("filters tree nodes by category while hiding folders with no matching files", () => {
    const folders = [
      folder("scans", "Scans", null),
      folder("tables", "Tables", null),
    ];
    const items = [
      item("img", {
        folder_id: "scans",
        content_type: "image/tiff",
        original_filename: "page-1.tif",
      }),
      item("csv", {
        folder_id: "tables",
        artifact_type: "table.csv@1",
        content_type: "text/csv",
        original_filename: "index.csv",
      }),
    ];

    const imagesOnly = buildLibraryTree({
      folders,
      items,
      category: "image",
    });
    expect(imagesOnly.map((node) => node.key)).toEqual(["folder:scans"]);
  });
});

it("shows TIFF window thumbnails without treating the JSON as image bytes", () => {
  const window = item("area", {
    artifact_type: "image.tiff_window",
    content_type: "application/json",
    original_filename: "area.json",
  });

  const badge = libraryFileBadge(window);

  expect(badge).toMatchObject({ kind: "image", typeLabel: "TIFF window" });
  expect(isBrowserRenderableImage(window)).toBe(false);
  expect(isThumbnailableImage(window)).toBe(true);
});
