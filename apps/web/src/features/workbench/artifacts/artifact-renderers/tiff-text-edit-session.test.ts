import { describe, expect, it, vi } from "vitest";

import {
  canUndo,
  tiffTextRegionsEditorReducer,
} from "../editors/tiff-text-regions/tiff-text-regions-editor-reducer";
import {
  newEditableRegion,
  parseTiffTextRegionsPayload,
  type TiffTextRegionsPayload,
} from "../editors/tiff-text-regions/types";

import { reduceTiffTextEditSession } from "./tiff-text-edit-session";

const BOX = [
  [10, 10],
  [60, 10],
  [60, 40],
  [10, 40],
] as const;

const FOUND = [
  [200, 30],
  [320, 30],
  [320, 90],
  [200, 90],
] as const;

const SOURCE = {
  artifact_id: "a0000000-0000-4000-8000-000000000001",
  artifact_type: "file.tiff",
  schema_version: 1,
};

const WINDOW = { page: 0, col: 0, row: 0, width: 800, height: 600 };

function payload(regions: unknown[]): TiffTextRegionsPayload {
  const result = parseTiffTextRegionsPayload({
    source: SOURCE,
    window: WINDOW,
    regions,
  });
  if (!result.ok) throw new Error(result.reason);
  return result.payload;
}

const URL = "/api/v1/workspaces/ws/artifacts/art-1/content";

describe("reduceTiffTextEditSession", () => {
  it("opens with the artifact's regions when nothing waits", () => {
    const next = reduceTiffTextEditSession(
      { kind: "inactive" },
      {
        type: "start",
        url: URL,
        payload: payload([{ polygon: BOX }]),
        readingField: "text",
      },
      vi.fn(),
    );
    if (next.kind !== "editing") throw new Error(`got ${next.kind}`);
    expect(next.editor.payload.regions).toHaveLength(1);
    expect(next.editor.isDirty).toBe(false);
  });

  it("folds a live tool's merge into the editor it opens with", () => {
    const next = reduceTiffTextEditSession(
      { kind: "inactive" },
      {
        type: "start",
        url: URL,
        payload: payload([{ polygon: BOX }]),
        readingField: "text",
        apply: [
          {
            type: "merge_regions",
            regions: [newEditableRegion(FOUND, "text")],
          },
        ],
      },
      vi.fn(),
    );
    if (next.kind !== "editing") throw new Error(`got ${next.kind}`);
    expect(next.editor.payload.regions).toHaveLength(2);
    expect(next.editor.isDirty).toBe(true);
    // One undo gives the whole page back, exactly as a hand-drawn region would.
    expect(canUndo(next.editor)).toBe(true);
    const undone = tiffTextRegionsEditorReducer(next.editor, { type: "undo" });
    expect(undone.payload.regions).toHaveLength(1);
  });

  it("leaves an editor that is already open alone", () => {
    const opened = reduceTiffTextEditSession(
      { kind: "inactive" },
      { type: "start", url: URL, payload: payload([]), readingField: "text" },
      vi.fn(),
    );
    const again = reduceTiffTextEditSession(
      opened,
      {
        type: "start",
        url: URL,
        payload: payload([]),
        readingField: "text",
        apply: [
          {
            type: "merge_regions",
            regions: [newEditableRegion(FOUND, "text")],
          },
        ],
      },
      vi.fn(),
    );
    expect(again).toBe(opened);
  });

  it("preserves the raster ref in the payload a save writes", () => {
    const RASTER = {
      artifact_id: "b0000000-0000-4000-8000-000000000002",
      artifact_type: "image.virtual_raster",
      schema_version: 1,
    };
    const parsed = parseTiffTextRegionsPayload({
      source: SOURCE,
      raster: RASTER,
      window: WINDOW,
      regions: [{ polygon: BOX }],
    });
    if (!parsed.ok) throw new Error(parsed.reason);
    const exec = vi.fn();
    const opened = reduceTiffTextEditSession(
      { kind: "inactive" },
      {
        type: "start",
        url: URL,
        payload: parsed.payload,
        readingField: "text",
      },
      exec,
    );
    const edited = reduceTiffTextEditSession(
      opened,
      {
        type: "edit",
        action: {
          type: "merge_regions",
          regions: [newEditableRegion(FOUND, "text")],
        },
      },
      exec,
    );
    const saving = reduceTiffTextEditSession(
      edited,
      {
        type: "save",
        workspaceId: "ws",
        artifact: {
          artifact_id: "art-1",
          artifact_type: "ocr.tiff_text_regions",
          schema_version: 1,
        },
      },
      exec,
    );
    if (saving.kind !== "saving") throw new Error(`got ${saving.kind}`);
    expect(exec).toHaveBeenCalledWith(saving.effect);
    // The derived artifact still says which preprocessed raster the regions
    // were detected on.
    expect(saving.effect.payload.raster).toEqual(RASTER);
    expect(saving.effect.payload.source).toEqual(SOURCE);
  });

  it("leaves the raster key absent in a save when the stored payload had none", () => {
    const exec = vi.fn();
    const opened = reduceTiffTextEditSession(
      { kind: "inactive" },
      {
        type: "start",
        url: URL,
        payload: payload([{ polygon: BOX }]),
        readingField: "text",
      },
      exec,
    );
    const edited = reduceTiffTextEditSession(
      opened,
      {
        type: "edit",
        action: {
          type: "merge_regions",
          regions: [newEditableRegion(FOUND, "text")],
        },
      },
      exec,
    );
    const saving = reduceTiffTextEditSession(
      edited,
      {
        type: "save",
        workspaceId: "ws",
        artifact: {
          artifact_id: "art-1",
          artifact_type: "ocr.tiff_text_regions",
          schema_version: 1,
        },
      },
      exec,
    );
    if (saving.kind !== "saving") throw new Error(`got ${saving.kind}`);
    expect("raster" in saving.effect.payload).toBe(false);
  });
});
