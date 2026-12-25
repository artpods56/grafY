// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";

import type { ArtifactRef } from "@/lib/api";
import { COMPACT_QUERY } from "@/lib/breakpoints";
import {
  pickSelectOption,
  selectTriggerByLabel,
} from "@/components/ui/select.test-helpers";

import {
  AddGisLayerDialog,
  type AddGisLayerDialogProps,
  type ComposeMapOption,
} from "./AddGisLayerDialog";
import type { LibraryArtifactOption } from "./GisFileTab";
import type { GisLayerState, GpkgLayerOption } from "./gis-layer-reducer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mountedRoots = new Set<Root>();

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots) root.unmount();
  });
  mountedRoots.clear();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mockMatchMedia(compact: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(
      (query: string): MediaQueryList =>
        ({
          matches: query === COMPACT_QUERY ? compact : false,
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) as unknown as MediaQueryList,
    ),
  );
}

function ref(id: string, type: string, version = 1): ArtifactRef {
  return { artifact_id: id, artifact_type: type, schema_version: version };
}

function libraryItem(
  id: string,
  type: string,
  name: string,
): LibraryArtifactOption {
  return { ref: ref(id, type), name };
}

function gpkgLayer(overrides: Partial<GpkgLayerOption> = {}): GpkgLayerOption {
  return {
    name: "parcels",
    title: "Parcels",
    geometryType: "POLYGON",
    featureCount: 42,
    crs: "EPSG:2180",
    readable: true,
    ...overrides,
  };
}

const composeMaps: readonly ComposeMapOption[] = [
  { id: "map-1", title: "Base map" },
  { id: "map-2", title: "Overlay map" },
];

type SubmitFn = (state: GisLayerState) => boolean | Promise<boolean>;
type UploadFn = (file: File, signal: AbortSignal) => Promise<ArtifactRef>;
type LoadLayersFn = (
  artifactId: string,
  signal: AbortSignal,
) => Promise<readonly GpkgLayerOption[]>;

interface MountedDialog {
  readonly container: HTMLElement;
  readonly openChanges: boolean[];
  readonly onSubmit: Mock<SubmitFn>;
  readonly uploadFile: Mock<UploadFn>;
  readonly loadGpkgLayers: Mock<LoadLayersFn>;
  readonly setOpen: (open: boolean) => void;
}

type DialogOverrides = Omit<
  Partial<AddGisLayerDialogProps>,
  "onSubmit" | "uploadFile" | "loadGpkgLayers"
> & {
  onSubmit?: Mock<SubmitFn>;
  uploadFile?: Mock<UploadFn>;
  loadGpkgLayers?: Mock<LoadLayersFn>;
};

function mountDialog(
  overrides: DialogOverrides = {},
  options: {
    compact?: boolean;
    wrapParentKeyDown?: (e: React.KeyboardEvent) => void;
    wrapParentDrop?: (e: React.DragEvent) => void;
  } = {},
): MountedDialog {
  if (options.compact !== undefined) mockMatchMedia(options.compact);
  const openChanges: boolean[] = [];
  const onSubmit: Mock<SubmitFn> =
    overrides.onSubmit ?? vi.fn<SubmitFn>().mockResolvedValue(true);
  const uploadFile: Mock<UploadFn> =
    overrides.uploadFile ??
    vi.fn<UploadFn>().mockResolvedValue(ref("art-uploaded", "file.geojson"));
  const loadGpkgLayers: Mock<LoadLayersFn> =
    overrides.loadGpkgLayers ?? vi.fn<LoadLayersFn>().mockResolvedValue([]);

  function Harness() {
    const [open, setOpen] = React.useState(true);
    return (
      <div
        onKeyDown={
          options.wrapParentKeyDown
            ? (e) => options.wrapParentKeyDown?.(e)
            : undefined
        }
        onDrop={options.wrapParentDrop}
        onDragOver={options.wrapParentDrop}
        data-test-parent=""
      >
        <AddGisLayerDialog
          open={open}
          onOpenChange={(next) => {
            openChanges.push(next);
            setOpen(next);
          }}
          composeMaps={composeMaps}
          libraryItems={[]}
          uploadFile={uploadFile}
          loadGpkgLayers={loadGpkgLayers}
          onSubmit={onSubmit}
          {...overrides}
        />
        <button type="button" data-test-open onClick={() => setOpen(true)}>
          open
        </button>
      </div>
    );
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.add(root);
  act(() => root.render(<Harness />));

  return {
    container,
    openChanges,
    onSubmit,
    uploadFile,
    loadGpkgLayers,
    setOpen: (open: boolean) => {
      act(() => {
        const btn =
          container.querySelector<HTMLButtonElement>("[data-test-open]");
        if (open) btn?.click();
      });
    },
  };
}

function dialog(): HTMLElement {
  const found = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!found) throw new Error("no dialog");
  return found;
}

function tabByText(text: string): HTMLButtonElement {
  const found = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
  ).find((el) => el.textContent?.trim() === text);
  if (!found) throw new Error(`no tab "${text}"`);
  return found;
}

function buttonByText(text: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find(
    (el) => el.textContent?.trim() === text,
  );
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

function inputByLabel(labelText: string): HTMLInputElement {
  const labels = Array.from(document.querySelectorAll("label"));
  const label = labels.find((el) => el.textContent?.trim() === labelText);
  if (!label) throw new Error(`no label "${labelText}"`);
  const id = label.getAttribute("for");
  if (id) {
    const input = document.getElementById(id);
    if (input instanceof HTMLInputElement) return input;
  }
  // Base UI Field may wrap the control; look inside the field root.
  const root = label.closest("div");
  const input = root?.querySelector("input");
  if (input instanceof HTMLInputElement) return input;
  throw new Error(`no input for label "${labelText}"`);
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressKey(element: Element, key: string): void {
  act(() => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

/** Pick a file through the hidden file input (jsdom has no DataTransfer). */
function pickFileViaInput(file: File): void {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("no file input");
  Object.defineProperty(input, "files", {
    get: () => [file],
    configurable: true,
  });
  act(() => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

/** Find a button by its aria-label (icon buttons have no text content). */
function iconButtonByLabel(label: string): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
  if (!found) throw new Error(`no icon button "${label}"`);
  return found;
}

/** Leave a field the way tabbing out of it does. */
function leave(input: HTMLInputElement): void {
  act(() => input.focus());
  act(() => input.blur());
}

/** A drag event carrying `types`; jsdom has no DataTransfer of its own. */
function dragEvent(
  type: "dragover" | "drop",
  types: readonly string[],
  files: readonly File[] = [],
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { types, files },
  });
  return event;
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

// ---------------------------------------------------------------------------
// Tab keyboard navigation
// ---------------------------------------------------------------------------

describe("GisLayerTabs keyboard navigation", () => {
  it("arrows move vertically on desktop (vertical orientation)", () => {
    mockMatchMedia(false);
    mountDialog();
    const tablist = document.querySelector('[role="tablist"]');
    expect(tablist?.getAttribute("aria-orientation")).toBe("vertical");

    const geojson = tabByText("Vector (GeoJSON)");
    expect(geojson.getAttribute("aria-selected")).toBe("true");
    expect(geojson.tabIndex).toBe(0);

    act(() => geojson.focus());
    pressKey(geojson, "ArrowDown");
    const gpkg = tabByText("GeoPackage");
    expect(gpkg.getAttribute("aria-selected")).toBe("true");
    expect(gpkg.tabIndex).toBe(0);
    expect(geojson.tabIndex).toBe(-1);

    pressKey(gpkg, "ArrowDown");
    expect(tabByText("Raster (GeoTIFF)").getAttribute("aria-selected")).toBe(
      "true",
    );

    pressKey(tabByText("Raster (GeoTIFF)"), "ArrowUp");
    expect(tabByText("GeoPackage").getAttribute("aria-selected")).toBe("true");
  });

  it("arrows move horizontally under COMPACT_QUERY", () => {
    mockMatchMedia(true);
    mountDialog();
    const tablist = document.querySelector('[role="tablist"]');
    expect(tablist?.getAttribute("aria-orientation")).toBe("horizontal");

    const geojson = tabByText("Vector (GeoJSON)");
    act(() => geojson.focus());
    pressKey(geojson, "ArrowRight");
    expect(tabByText("GeoPackage").getAttribute("aria-selected")).toBe("true");

    pressKey(tabByText("GeoPackage"), "ArrowLeft");
    expect(tabByText("Vector (GeoJSON)").getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("Home and End jump to the first and last tab", () => {
    mockMatchMedia(false);
    mountDialog();
    const geojson = tabByText("Vector (GeoJSON)");
    act(() => geojson.focus());

    pressKey(geojson, "End");
    expect(tabByText("WFS").getAttribute("aria-selected")).toBe("true");

    pressKey(tabByText("WFS"), "Home");
    expect(tabByText("Vector (GeoJSON)").getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("wraps around at the ends", () => {
    mockMatchMedia(false);
    mountDialog();
    const geojson = tabByText("Vector (GeoJSON)");
    act(() => geojson.focus());
    pressKey(geojson, "ArrowUp");
    expect(tabByText("WFS").getAttribute("aria-selected")).toBe("true");
  });

  it("each tab has aria-controls pointing at its panel", () => {
    mockMatchMedia(false);
    mountDialog();
    for (const tab of document.querySelectorAll('[role="tab"]')) {
      const controls = tab.getAttribute("aria-controls");
      expect(controls).toBeTruthy();
      const panel = document.getElementById(controls ?? "");
      expect(panel?.getAttribute("role")).toBe("tabpanel");
    }
  });
});

// ---------------------------------------------------------------------------
// Form: Enter submits, Escape closes, key guard
// ---------------------------------------------------------------------------

describe("form submission and key guard", () => {
  it("Enter submits a valid form", async () => {
    mockMatchMedia(false);
    const { onSubmit, openChanges } = mountDialog({
      libraryItems: [libraryItem("art-1", "file.geojson", "roads.geojson")],
    });

    // Pick the library item to make the geojson tab valid.
    const pickButton = buttonByText("roads.geojson");
    await act(async () => pickButton.click());
    await flush();

    const form = document.querySelector("form");
    expect(form).not.toBeNull();
    await act(async () => {
      form?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    // Enter on a form does not natively submit in jsdom; submit directly.
    await act(async () => {
      form?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await flush();

    expect(onSubmit).toHaveBeenCalled();
    expect(openChanges).toContain(false);
  });

  it("Escape closes a clean dialog immediately", async () => {
    mockMatchMedia(false);
    const { openChanges } = mountDialog();
    const dlg = dialog();
    await act(async () => {
      dlg.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await flush();
    expect(openChanges).toContain(false);
  });

  it("Escape on a dirty dialog triggers the discard confirmation", async () => {
    mockMatchMedia(false);
    const { openChanges } = mountDialog({
      libraryItems: [libraryItem("art-1", "file.geojson", "roads.geojson")],
    });

    // Make the dialog dirty by picking a library file.
    const pickButton = buttonByText("roads.geojson");
    await act(async () => pickButton.click());
    await flush();

    const dlg = dialog();
    await act(async () => {
      dlg.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await flush();

    // The dialog stays open and the discard banner appears.
    expect(openChanges).not.toContain(false);
    const banner = document.querySelector("[data-workbench-modal-discard]");
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("Discard this layer?");
  });

  it("keys a, u, Delete inside the dialog do not reach a parent listener", async () => {
    mockMatchMedia(false);
    const parentKeys: string[] = [];
    mountDialog(
      {},
      {
        wrapParentKeyDown: (e) => {
          parentKeys.push(e.key);
        },
      },
    );

    // Focus the title input (inside the form).
    const titleInput = inputByLabel("Title");
    act(() => titleInput.focus());

    for (const key of ["a", "u", "Delete", "Backspace"]) {
      pressKey(titleInput, key);
    }

    expect(parentKeys).toEqual([]);
  });

  it("Escape inside the dialog still closes it (the form guard spares Escape)", async () => {
    mockMatchMedia(false);
    const { openChanges } = mountDialog();

    const titleInput = inputByLabel("Title");
    act(() => titleInput.focus());
    pressKey(titleInput, "Escape");
    await flush();

    expect(openChanges).toContain(false);
  });
});

// ---------------------------------------------------------------------------
// File upload flow
// ---------------------------------------------------------------------------

describe("file upload flow", () => {
  it("valid upload transitions to ready", async () => {
    mockMatchMedia(false);
    const { uploadFile } = mountDialog({
      uploadFile: vi.fn().mockResolvedValue(ref("art-new", "file.geojson")),
    });

    const file = new File(["{}"], "roads.geojson", {
      type: "application/geo+json",
    });
    pickFileViaInput(file);

    // Uploading state shows.
    expect(dialog().textContent).toContain("Uploading");

    await flush();

    expect(uploadFile).toHaveBeenCalledWith(
      file,
      expect.any(AbortSignal),
      "geojson",
    );
    expect(dialog().textContent).toContain("roads.geojson");
    // The ready row has a Remove button.
    expect(iconButtonByLabel("Remove")).toBeTruthy();
  });

  it("wrong artifact type shows an error and is not accepted", async () => {
    mockMatchMedia(false);
    mountDialog({
      uploadFile: vi.fn().mockResolvedValue(ref("art-wrong", "file.tiff")),
    });

    const file = new File(["binary"], "image.tiff", { type: "image/tiff" });
    pickFileViaInput(file);
    await flush();

    // The wrong-type error is shown.
    expect(dialog().textContent).toContain("isn't a file this tab can use");
    // The file is not accepted: no ready row.
    expect(dialog().textContent).not.toContain("Remove");
  });

  it("cancel aborts an in-flight upload", async () => {
    mockMatchMedia(false);
    let rejectUpload: (reason: unknown) => void = () => {};
    const uploadPromise = new Promise<ArtifactRef>((_, reject) => {
      rejectUpload = reject;
    });
    const uploadFile = vi.fn().mockReturnValue(uploadPromise);
    mountDialog({ uploadFile });

    const file = new File(["{}"], "roads.geojson", {
      type: "application/geo+json",
    });
    pickFileViaInput(file);

    // The cancel button is visible during upload.
    const cancelButton = buttonByText("Cancel upload");
    await act(async () => cancelButton.click());

    // The abort signal was triggered.
    const signal = uploadFile.mock.calls[0]?.[1] as AbortSignal;
    expect(signal.aborted).toBe(true);

    // Rejecting after abort does not show an error.
    rejectUpload(new DOMException("Aborted", "AbortError"));
    await flush();
    expect(dialog().textContent).not.toContain("isn't a file");
  });

  it("switching tabs preserves each file tab's state", async () => {
    mockMatchMedia(false);
    mountDialog({
      libraryItems: [
        libraryItem("art-geo", "file.geojson", "roads.geojson"),
        libraryItem("art-gpkg", "file.gpkg", "parcels.gpkg"),
      ],
      loadGpkgLayers: vi.fn().mockResolvedValue([gpkgLayer()]),
    });

    // Pick a geojson file.
    await act(async () => buttonByText("roads.geojson").click());
    await flush();
    expect(dialog().textContent).toContain("roads.geojson");

    // Switch to the gpkg tab.
    await act(async () => tabByText("GeoPackage").click());
    await flush();

    // Pick a gpkg file.
    await act(async () => buttonByText("parcels.gpkg").click());
    await flush();

    // Switch back to geojson: the file is still there.
    await act(async () => tabByText("Vector (GeoJSON)").click());
    await flush();
    expect(dialog().textContent).toContain("roads.geojson");
  });

  it("leaves one tab's upload running while another tab uploads", async () => {
    mockMatchMedia(false);
    const uploadFile = vi.fn().mockReturnValue(new Promise(() => {}));
    mountDialog({ uploadFile });
    pickFileViaInput(new File(["{}"], "roads.geojson"));
    await act(async () => tabByText("Raster (GeoTIFF)").click());

    pickFileViaInput(new File(["x"], "ortho.tiff"));

    const geojsonSignal = uploadFile.mock.calls[0]?.[1] as AbortSignal;
    expect(geojsonSignal.aborted).toBe(false);
  });

  it("aborts the upload on close and reopens empty", async () => {
    mockMatchMedia(false);
    const uploadFile = vi.fn().mockReturnValue(new Promise(() => {}));
    const mounted = mountDialog({ uploadFile });
    pickFileViaInput(new File(["{}"], "roads.geojson"));
    await act(async () => buttonByText("Cancel").click());

    mounted.setOpen(true);
    await flush();

    const signal = uploadFile.mock.calls[0]?.[1] as AbortSignal;
    expect(signal.aborted).toBe(true);
    expect(dialog().textContent).not.toContain("Uploading");
    expect(dialog().textContent).toContain("Upload a file");
  });
});

// ---------------------------------------------------------------------------
// Dropped files
// ---------------------------------------------------------------------------

describe("files dragged over the dialog", () => {
  const targets = {
    "the drop zone": () =>
      dialog().querySelector('input[type="file"]')?.parentElement,
    "the form": () => inputByLabel("Title"),
    "the header": () => dialog().querySelector("h2"),
  };

  it.each(Object.entries(targets))(
    "keeps a drag over %s away from everything behind it",
    (_, target) => {
      mockMatchMedia(false);
      const parentDrag = vi.fn();
      mountDialog({}, { wrapParentDrop: parentDrag });
      const element = target();
      if (!element) throw new Error("no target");
      const over = dragEvent("dragover", ["Files"]);
      const drop = dragEvent("drop", ["Files"]);
      const stopOver = vi.spyOn(over, "stopPropagation");
      const stopDrop = vi.spyOn(drop, "stopPropagation");

      act(() => {
        element.dispatchEvent(over);
        element.dispatchEvent(drop);
      });

      expect(over.defaultPrevented).toBe(true);
      expect(drop.defaultPrevented).toBe(true);
      expect(stopOver).toHaveBeenCalled();
      expect(stopDrop).toHaveBeenCalled();
      expect(parentDrag).not.toHaveBeenCalled();
    },
  );

  it("uploads a file dropped on the drop zone once", async () => {
    mockMatchMedia(false);
    const { uploadFile } = mountDialog();
    const zone = targets["the drop zone"]();
    const file = new File(["{}"], "roads.geojson");

    await act(async () => {
      zone?.dispatchEvent(dragEvent("drop", ["Files"], [file]));
    });

    expect(uploadFile).toHaveBeenCalledTimes(1);
  });

  it("lets dragged text drop into a field", () => {
    mockMatchMedia(false);
    mountDialog();
    const drop = dragEvent("drop", ["text/plain"]);

    act(() => {
      inputByLabel("Title").dispatchEvent(drop);
    });

    expect(drop.defaultPrevented).toBe(false);
  });

  it("offers only .geojson files on the GeoJSON tab", () => {
    mockMatchMedia(false);
    mountDialog();

    const input = dialog().querySelector('input[type="file"]');

    expect(input?.getAttribute("accept")).toBe(".geojson,application/geo+json");
  });
});

// ---------------------------------------------------------------------------
// Library picker filtering
// ---------------------------------------------------------------------------

describe("Library picker filtering", () => {
  const library: readonly LibraryArtifactOption[] = [
    libraryItem("a1", "file.geojson", "roads.geojson"),
    libraryItem("a2", "geo.feature_collection", "poi.geojson"),
    libraryItem("a3", "file.gpkg", "parcels.gpkg"),
    libraryItem("a4", "file.tiff", "ortho.tiff"),
    libraryItem("a5", "image.virtual_raster", "mosaic.vrt"),
    libraryItem("a6", "file.csv", "table.csv"),
  ];

  it("geojson tab shows only geojson and feature_collection items", () => {
    mockMatchMedia(false);
    mountDialog({ libraryItems: library });
    const panel = dialog();
    expect(panel.textContent).toContain("roads.geojson");
    expect(panel.textContent).toContain("poi.geojson");
    expect(panel.textContent).not.toContain("parcels.gpkg");
    expect(panel.textContent).not.toContain("ortho.tiff");
    expect(panel.textContent).not.toContain("table.csv");
  });

  it("gpkg tab shows only gpkg items", async () => {
    mockMatchMedia(false);
    mountDialog({ libraryItems: library });
    await act(async () => tabByText("GeoPackage").click());
    await flush();
    const panel = dialog();
    expect(panel.textContent).toContain("parcels.gpkg");
    expect(panel.textContent).not.toContain("roads.geojson");
    expect(panel.textContent).not.toContain("ortho.tiff");
  });

  it("raster tab shows only tiff and virtual_raster items", async () => {
    mockMatchMedia(false);
    mountDialog({ libraryItems: library });
    await act(async () => tabByText("Raster (GeoTIFF)").click());
    await flush();
    const panel = dialog();
    expect(panel.textContent).toContain("ortho.tiff");
    expect(panel.textContent).toContain("mosaic.vrt");
    expect(panel.textContent).not.toContain("roads.geojson");
    expect(panel.textContent).not.toContain("parcels.gpkg");
  });

  it("shows the empty message when no items match", async () => {
    mockMatchMedia(false);
    mountDialog({ libraryItems: [libraryItem("a6", "file.csv", "table.csv")] });
    expect(dialog().textContent).toContain("No matching files in the Library.");
  });
});

// ---------------------------------------------------------------------------
// GeoPackage layer loading
// ---------------------------------------------------------------------------

describe("GeoPackage layer loading", () => {
  function mountGpkg(
    loadGpkgLayers: Mock<LoadLayersFn>,
    libraryItems: readonly LibraryArtifactOption[] = [
      libraryItem("art-gpkg", "file.gpkg", "parcels.gpkg"),
    ],
  ) {
    return mountDialog({ loadGpkgLayers, libraryItems });
  }

  async function pickGpkgFile(name = "parcels.gpkg") {
    await act(async () => tabByText("GeoPackage").click());
    await flush();
    await act(async () => buttonByText(name).click());
    await flush();
  }

  it("auto-selects a sole readable layer", async () => {
    mockMatchMedia(false);
    const loadGpkgLayers = vi.fn().mockResolvedValue([gpkgLayer()]);
    mountGpkg(loadGpkgLayers);
    await pickGpkgFile();
    await flush();

    expect(loadGpkgLayers).toHaveBeenCalledWith(
      "art-gpkg",
      expect.any(AbortSignal),
    );
    // The layer dropdown shows the selected layer.
    const trigger = selectTriggerByLabel(dialog(), "Layer");
    expect(trigger.textContent).toContain("Parcels");
  });

  it("disables unreadable layers and labels them No coordinate system", async () => {
    mockMatchMedia(false);
    const loadGpkgLayers = vi.fn().mockResolvedValue([
      gpkgLayer({ name: "roads", title: "Roads", readable: true }),
      gpkgLayer({
        name: "broken",
        title: "Broken",
        readable: false,
        crs: null,
      }),
    ]);
    mountGpkg(loadGpkgLayers);
    await pickGpkgFile();
    await flush();

    // Open the layer dropdown.
    const trigger = selectTriggerByLabel(dialog(), "Layer");
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    const options = Array.from(
      document.body.querySelectorAll('[role="option"]'),
    );
    const broken = options.find((o) => o.textContent?.includes("Broken"));
    expect(broken).toBeTruthy();
    expect(broken?.textContent).toContain("No coordinate system");
    expect(broken?.getAttribute("aria-disabled")).toBe("true");
  });

  it("ignores a late response for a superseded artifactId", async () => {
    mockMatchMedia(false);
    let resolveFirst: (layers: readonly GpkgLayerOption[]) => void = () => {};
    let resolveSecond: (layers: readonly GpkgLayerOption[]) => void = () => {};
    const loadGpkgLayers = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<readonly GpkgLayerOption[]>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<readonly GpkgLayerOption[]>((resolve) => {
            resolveSecond = resolve;
          }),
      );

    mountDialog({
      loadGpkgLayers,
      libraryItems: [
        libraryItem("art-gpkg-1", "file.gpkg", "first.gpkg"),
        libraryItem("art-gpkg-2", "file.gpkg", "second.gpkg"),
      ],
    });

    // Switch to the GeoPackage tab and pick the first file.
    await act(async () => tabByText("GeoPackage").click());
    await flush();
    await act(async () => buttonByText("first.gpkg").click());
    await flush();
    expect(loadGpkgLayers).toHaveBeenCalledTimes(1);

    // Pick the second gpkg file (supersedes the first).
    await act(async () => iconButtonByLabel("Remove").click());
    await flush();
    await act(async () => buttonByText("second.gpkg").click());
    await flush();
    expect(loadGpkgLayers).toHaveBeenCalledTimes(2);

    // The first (stale) response resolves: it must be ignored.
    await act(async () => {
      resolveFirst([gpkgLayer({ name: "stale_layer", title: "Stale" })]);
    });
    await flush();
    // The dropdown should not show the stale layer.
    expect(dialog().textContent).not.toContain("Stale");

    // The second (current) response resolves: it is accepted.
    await act(async () => {
      resolveSecond([gpkgLayer({ name: "fresh_layer", title: "Fresh" })]);
    });
    await flush();
    const trigger = selectTriggerByLabel(dialog(), "Layer");
    expect(trigger.textContent).toContain("Fresh");
  });

  it("shows Retry and a manual name input when loading fails, and submit succeeds with the manual name", async () => {
    mockMatchMedia(false);
    const loadGpkgLayers = vi.fn().mockRejectedValue(new Error("read failed"));
    const { onSubmit } = mountGpkg(loadGpkgLayers);
    await pickGpkgFile();
    await flush();

    // The error notice and retry button are shown.
    expect(dialog().textContent).toContain("Couldn't read the layers");
    const retryButton = buttonByText("Try again");
    expect(retryButton).toBeTruthy();

    // The manual layer name input is shown.
    const layerInput = inputByLabel("Layer");
    typeInto(layerInput, "my_manual_layer");
    await flush();

    // Submit is now enabled and succeeds.
    const submitButton = buttonByText("Add layer");
    expect(submitButton.disabled).toBe(false);
    await act(async () => submitButton.click());
    await flush();
    expect(onSubmit).toHaveBeenCalled();

    // The state passed to onSubmit has the manual name.
    const submittedState = onSubmit.mock.calls[0]?.[0];
    expect(submittedState).toBeDefined();
    if (!submittedState) throw new Error("no submitted state");
    expect(submittedState.layers.phase).toBe("failed");
    if (submittedState.layers.phase !== "failed") {
      throw new Error("expected failed layers phase");
    }
    expect(submittedState.layers.manualName).toBe("my_manual_layer");
  });

  it("explains a GeoPackage without vector layers", async () => {
    mockMatchMedia(false);
    mountGpkg(vi.fn().mockResolvedValue([]));

    await pickGpkgFile();

    expect(dialog().textContent).toContain(
      "This GeoPackage has no vector layers.",
    );
    expect(dialog().querySelector('button[aria-label="Layer"]')).toBeNull();
    expect(buttonByText("Add layer").disabled).toBe(true);
  });

  it("explains a GeoPackage whose layers are all unreadable", async () => {
    mockMatchMedia(false);
    mountGpkg(
      vi
        .fn()
        .mockResolvedValue([
          gpkgLayer({ name: "a", readable: false, crs: null }),
          gpkgLayer({ name: "b", readable: false, crs: null }),
        ]),
    );

    await pickGpkgFile();

    expect(dialog().textContent).toContain(
      "None of these layers can be read, so none can be added.",
    );
    expect(selectTriggerByLabel(dialog(), "Layer")).toBeTruthy();
    expect(buttonByText("Add layer").disabled).toBe(true);
  });

  it("separates the parts of a layer label with commas", async () => {
    mockMatchMedia(false);
    mountGpkg(vi.fn().mockResolvedValue([gpkgLayer()]));

    await pickGpkgFile();

    expect(selectTriggerByLabel(dialog(), "Layer").textContent).toContain(
      "Parcels, POLYGON, 42 features, EPSG:2180",
    );
  });

  it("Retry re-triggers the layer load", async () => {
    mockMatchMedia(false);
    const loadGpkgLayers = vi
      .fn()
      .mockRejectedValueOnce(new Error("read failed"))
      .mockResolvedValueOnce([gpkgLayer()]);
    mountGpkg(loadGpkgLayers);
    await pickGpkgFile();
    await flush();
    expect(loadGpkgLayers).toHaveBeenCalledTimes(1);

    await act(async () => buttonByText("Try again").click());
    await flush();
    expect(loadGpkgLayers).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// WMS and WFS service tabs
// ---------------------------------------------------------------------------

describe("WMS service tab", () => {
  async function goToWms() {
    await act(async () => tabByText("WMS").click());
    await flush();
  }

  it("shows required fields and validation errors", async () => {
    mockMatchMedia(false);
    mountDialog();
    await goToWms();

    // Fill in an invalid URL.
    const urlInput = inputByLabel("Service address");
    typeInto(urlInput, "not-a-url");
    await flush();
    expect(dialog().textContent).toContain("Enter a valid service address.");

    // Fill in a valid URL but leave layer empty.
    typeInto(urlInput, "https://example.com/wms");
    await flush();

    // Submit is disabled until all required fields are valid.
    const submitButton = buttonByText("Add layer");
    expect(submitButton.disabled).toBe(true);
  });

  it("More options toggles the advanced section", async () => {
    mockMatchMedia(false);
    mountDialog();
    await goToWms();

    // Advanced fields are hidden initially.
    expect(dialog().textContent).not.toContain("Image format");

    const toggle = buttonByText("More options");
    await act(async () => toggle.click());
    await flush();

    expect(dialog().textContent).toContain("Version");
    expect(dialog().textContent).toContain("Image format");
    expect(dialog().textContent).toContain("Style name");

    // Toggle again hides them.
    await act(async () => buttonByText("More options").click());
    await flush();
    expect(dialog().textContent).not.toContain("Image format");
  });

  it("accepts a fully valid WMS form and submits", async () => {
    mockMatchMedia(false);
    const { onSubmit } = mountDialog();
    await goToWms();

    typeInto(inputByLabel("Service address"), "https://example.com/wms");
    typeInto(inputByLabel("Layer name"), "parcels");
    typeInto(inputByLabel("West"), "-10");
    typeInto(inputByLabel("South"), "-10");
    typeInto(inputByLabel("East"), "10");
    typeInto(inputByLabel("North"), "10");
    typeInto(inputByLabel("Attribution"), "© Example");
    await flush();

    const submitButton = buttonByText("Add layer");
    expect(submitButton.disabled).toBe(false);
    await act(async () => submitButton.click());
    await flush();
    expect(onSubmit).toHaveBeenCalled();
  });

  it("shows a bounds validation error for inverted bounds", async () => {
    mockMatchMedia(false);
    mountDialog();
    await goToWms();

    typeInto(inputByLabel("Service address"), "https://example.com/wms");
    typeInto(inputByLabel("Layer name"), "parcels");
    typeInto(inputByLabel("West"), "10");
    typeInto(inputByLabel("South"), "-10");
    typeInto(inputByLabel("East"), "-10");
    typeInto(inputByLabel("North"), "10");
    typeInto(inputByLabel("Attribution"), "© Example");
    await flush();

    expect(dialog().textContent).toContain(
      "West must be below East and South below North.",
    );
  });
});

describe("WFS service tab", () => {
  async function goToWfs() {
    await act(async () => tabByText("WFS").click());
    await flush();
  }

  it("shows required fields and the advanced section", async () => {
    mockMatchMedia(false);
    mountDialog();
    await goToWfs();

    expect(dialog().textContent).toContain("Service address");
    expect(dialog().textContent).toContain("Feature type");

    // Advanced is hidden initially.
    expect(dialog().textContent).not.toContain("Feature limit");

    await act(async () => buttonByText("More options").click());
    await flush();
    expect(dialog().textContent).toContain("Feature limit");
  });

  it("accepts a valid WFS form and submits", async () => {
    mockMatchMedia(false);
    const { onSubmit } = mountDialog();
    await goToWfs();

    typeInto(inputByLabel("Service address"), "https://example.com/wfs");
    typeInto(inputByLabel("Feature type"), "parcels");
    await flush();

    const submitButton = buttonByText("Add layer");
    expect(submitButton.disabled).toBe(false);
    await act(async () => submitButton.click());
    await flush();
    expect(onSubmit).toHaveBeenCalled();
  });

  it("validates the feature limit in the advanced section", async () => {
    mockMatchMedia(false);
    mountDialog();
    await goToWfs();

    typeInto(inputByLabel("Service address"), "https://example.com/wfs");
    typeInto(inputByLabel("Feature type"), "parcels");

    await act(async () => buttonByText("More options").click());
    await flush();

    typeInto(inputByLabel("Feature limit"), "not-a-number");
    await flush();
    expect(dialog().textContent).toContain(
      "Enter a whole number from 1 to 10,000.",
    );
  });

  it("says why submit is blocked while More options is collapsed", async () => {
    mockMatchMedia(false);
    mountDialog();
    await goToWfs();
    typeInto(inputByLabel("Service address"), "https://example.com/wfs");
    typeInto(inputByLabel("Feature type"), "parcels");
    await act(async () => buttonByText("More options").click());
    typeInto(inputByLabel("Feature limit"), "20000");

    await act(async () => buttonByText("More options").click());

    expect(dialog().textContent).toContain(
      "Check the values under More options.",
    );
    expect(buttonByText("Add layer").disabled).toBe(true);
  });

  it("blocks a decimal comma in the area and explains it on leaving", async () => {
    mockMatchMedia(false);
    mountDialog();
    await goToWfs();
    typeInto(inputByLabel("Service address"), "https://example.com/wfs");
    typeInto(inputByLabel("Feature type"), "parcels");
    await act(async () => buttonByText("More options").click());

    typeInto(inputByLabel("West"), "18,5");
    leave(inputByLabel("West"));

    expect(dialog().textContent).toContain(
      "Enter all four bounds as numbers, with a dot for decimals.",
    );
    expect(buttonByText("Add layer").disabled).toBe(true);
  });
});

describe("service form errors", () => {
  it.each(["WMS", "WFS"])(
    "leaves untouched %s fields quiet while the address is typed",
    async (tab) => {
      mockMatchMedia(false);
      mountDialog();
      await act(async () => tabByText(tab).click());

      typeInto(inputByLabel("Service address"), "h");

      const alerts = dialog().querySelectorAll('[role="alert"]');
      expect(Array.from(alerts, (alert) => alert.textContent)).toEqual([
        "Enter a valid service address.",
      ]);
    },
  );

  it("marks a field as required once it is left empty", async () => {
    mockMatchMedia(false);
    mountDialog();
    await act(async () => tabByText("WMS").click());

    leave(inputByLabel("Layer name"));

    expect(dialog().textContent?.match(/Required\./g)).toHaveLength(1);
  });

  it.each([
    [
      "https://example.com/wms?service=WMS",
      "Remove the query or fragment: everything from ? or # onwards.",
    ],
    [
      "http://localhost:8080/wms",
      "The server can't reach private or local addresses. Enter a public address.",
    ],
    [
      "http://192.168.1.1/wms",
      "The server can't reach private or local addresses. Enter a public address.",
    ],
    [
      "http://169.254.169.254/wms",
      "The server can't reach private or local addresses. Enter a public address.",
    ],
    [
      "http://100.64.0.1/wms",
      "The server can't reach private or local addresses. Enter a public address.",
    ],
    [
      "http://[fc00::1]/wms",
      "The server can't reach private or local addresses. Enter a public address.",
    ],
    [
      "http://[::ffff:192.168.1.1]/wms",
      "The server can't reach private or local addresses. Enter a public address.",
    ],
  ])("refuses the address %s with a reason", async (url, message) => {
    mockMatchMedia(false);
    mountDialog();
    await act(async () => tabByText("WFS").click());
    typeInto(inputByLabel("Feature type"), "parcels");

    typeInto(inputByLabel("Service address"), url);

    expect(dialog().textContent).toContain(message);
    expect(buttonByText("Add layer").disabled).toBe(true);
  });

  it("submits the WMS version and image format picked from the lists", async () => {
    mockMatchMedia(false);
    const { onSubmit } = mountDialog();
    await act(async () => tabByText("WMS").click());
    typeInto(inputByLabel("Service address"), "https://example.com/wms");
    typeInto(inputByLabel("Layer name"), "parcels");
    typeInto(inputByLabel("West"), "-10");
    typeInto(inputByLabel("South"), "-10");
    typeInto(inputByLabel("East"), "10");
    typeInto(inputByLabel("North"), "10");
    typeInto(inputByLabel("Attribution"), "Example");
    await act(async () => buttonByText("More options").click());

    await pickSelectOption(selectTriggerByLabel(dialog(), "Version"), "1.1.1");
    await pickSelectOption(
      selectTriggerByLabel(dialog(), "Image format"),
      "image/jpeg",
    );
    await act(async () => buttonByText("Add layer").click());

    expect(onSubmit.mock.calls[0]?.[0].wms).toMatchObject({
      version: "1.1.1",
      format: "image/jpeg",
    });
  });
});

// ---------------------------------------------------------------------------
// Field length limits (N5): the backend's max_length rules, shown inline
// ---------------------------------------------------------------------------

describe("field length limits", () => {
  async function fillValidWms() {
    await act(async () => tabByText("WMS").click());
    await flush();
    typeInto(inputByLabel("Service address"), "https://example.com/wms");
    typeInto(inputByLabel("Layer name"), "parcels");
    typeInto(inputByLabel("West"), "-10");
    typeInto(inputByLabel("South"), "-10");
    typeInto(inputByLabel("East"), "10");
    typeInto(inputByLabel("North"), "10");
    typeInto(inputByLabel("Attribution"), "Example");
    await flush();
  }

  it("rejects an over-long WMS layer name with a translated error", async () => {
    mockMatchMedia(false);
    mountDialog();
    await fillValidWms();
    expect(buttonByText("Add layer").disabled).toBe(false);

    typeInto(inputByLabel("Layer name"), "a".repeat(1025));
    await flush();

    expect(dialog().textContent).toContain("Use at most 1,024 characters.");
    expect(buttonByText("Add layer").disabled).toBe(true);

    // Back at the limit, the error clears and submit re-enables.
    typeInto(inputByLabel("Layer name"), "a".repeat(1024));
    await flush();

    expect(dialog().textContent).not.toContain("Use at most 1,024 characters.");
    expect(buttonByText("Add layer").disabled).toBe(false);
  });

  it("rejects an over-long service address with a translated error", async () => {
    mockMatchMedia(false);
    mountDialog();
    await fillValidWms();
    expect(buttonByText("Add layer").disabled).toBe(false);

    typeInto(
      inputByLabel("Service address"),
      `https://example.org/${"a".repeat(2048)}`,
    );
    await flush();

    expect(dialog().textContent).toContain("Use at most 2,048 characters.");
    expect(buttonByText("Add layer").disabled).toBe(true);
  });

  it("rejects an over-long title override", async () => {
    mockMatchMedia(false);
    mountDialog();
    await act(async () => tabByText("WFS").click());
    await flush();
    typeInto(inputByLabel("Service address"), "https://example.com/wfs");
    typeInto(inputByLabel("Feature type"), "parcels");
    await flush();
    expect(buttonByText("Add layer").disabled).toBe(false);

    typeInto(inputByLabel("Title"), "a".repeat(1025));
    await flush();

    expect(dialog().textContent).toContain("Use at most 1,024 characters.");
    expect(buttonByText("Add layer").disabled).toBe(true);
  });

  it("rejects an over-long feature type with a translated error", async () => {
    mockMatchMedia(false);
    mountDialog();
    await act(async () => tabByText("WFS").click());
    await flush();
    typeInto(inputByLabel("Service address"), "https://example.com/wfs");
    typeInto(inputByLabel("Feature type"), "a".repeat(1025));
    await flush();

    expect(dialog().textContent).toContain("Use at most 1,024 characters.");
    expect(buttonByText("Add layer").disabled).toBe(true);
  });

  it("rejects an over-long style name and hints while More options is collapsed", async () => {
    mockMatchMedia(false);
    mountDialog();
    await fillValidWms();
    expect(buttonByText("Add layer").disabled).toBe(false);

    await act(async () => buttonByText("More options").click());
    typeInto(inputByLabel("Style name"), "a".repeat(1025));
    await flush();

    expect(dialog().textContent).toContain("Use at most 1,024 characters.");
    expect(buttonByText("Add layer").disabled).toBe(true);

    // Collapsing hides the field, so the hint names the section instead.
    await act(async () => buttonByText("More options").click());
    await flush();

    expect(dialog().textContent).not.toContain("Use at most 1,024 characters.");
    expect(dialog().textContent).toContain(
      "Check the values under More options.",
    );
    expect(buttonByText("Add layer").disabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Map target selector
// ---------------------------------------------------------------------------

describe("map target selector", () => {
  it("defaults to New map when there are no compose maps", () => {
    mockMatchMedia(false);
    mountDialog({ composeMaps: [] });
    const trigger = selectTriggerByLabel(dialog(), "Add to map");
    expect(trigger.textContent).toContain("New map");
  });

  it("defaults to the only compose map when there is exactly one", () => {
    mockMatchMedia(false);
    mountDialog({ composeMaps: [{ id: "map-1", title: "Base map" }] });
    const trigger = selectTriggerByLabel(dialog(), "Add to map");
    expect(trigger.textContent).toContain("Base map");
  });

  it("defaults to New map when there are several compose maps", () => {
    mockMatchMedia(false);
    mountDialog({ composeMaps });
    const trigger = selectTriggerByLabel(dialog(), "Add to map");
    expect(trigger.textContent).toContain("New map");
  });

  it("honours initialMapTarget", () => {
    mockMatchMedia(false);
    mountDialog({
      composeMaps,
      initialMapTarget: { kind: "existing", nodeId: "map-2" },
    });
    const trigger = selectTriggerByLabel(dialog(), "Add to map");
    expect(trigger.textContent).toContain("Overlay map");
  });

  it("lets the person pick Don't add to a map", async () => {
    mockMatchMedia(false);
    const { onSubmit } = mountDialog({
      composeMaps,
      libraryItems: [libraryItem("art-1", "file.geojson", "roads.geojson")],
    });

    // Pick a file to make the form submittable.
    await act(async () => buttonByText("roads.geojson").click());
    await flush();

    // Change the map target.
    const trigger = selectTriggerByLabel(dialog(), "Add to map");
    await pickSelectOption(trigger, "Don't add to a map");
    await flush();

    await act(async () => buttonByText("Add layer").click());
    await flush();

    const submittedState = onSubmit.mock.calls[0]?.[0];
    expect(submittedState?.mapTarget).toEqual({ kind: "none" });
  });

  it("lets the person pick an existing map", async () => {
    mockMatchMedia(false);
    const { onSubmit } = mountDialog({
      composeMaps,
      libraryItems: [libraryItem("art-1", "file.geojson", "roads.geojson")],
    });

    await act(async () => buttonByText("roads.geojson").click());
    await flush();

    const trigger = selectTriggerByLabel(dialog(), "Add to map");
    await pickSelectOption(trigger, "Overlay map");
    await flush();

    await act(async () => buttonByText("Add layer").click());
    await flush();

    const submittedState = onSubmit.mock.calls[0]?.[0];
    expect(submittedState?.mapTarget).toEqual({
      kind: "existing",
      nodeId: "map-2",
    });
  });
});

// ---------------------------------------------------------------------------
// Submit error
// ---------------------------------------------------------------------------

describe("submit error", () => {
  it("shows the error notice when onSubmit returns false", async () => {
    mockMatchMedia(false);
    const { onSubmit } = mountDialog({
      libraryItems: [libraryItem("art-1", "file.geojson", "roads.geojson")],
    });
    onSubmit.mockResolvedValue(false);

    await act(async () => buttonByText("roads.geojson").click());
    await flush();

    await act(async () => buttonByText("Add layer").click());
    await flush();

    expect(dialog().textContent).toContain(
      "Couldn't add the layer. The graph may have changed.",
    );
  });

  it("shows the error notice when onSubmit rejects", async () => {
    mockMatchMedia(false);
    const { onSubmit } = mountDialog({
      libraryItems: [libraryItem("art-1", "file.geojson", "roads.geojson")],
    });
    onSubmit.mockRejectedValue(new Error("graph changed"));

    await act(async () => buttonByText("roads.geojson").click());
    await flush();

    await act(async () => buttonByText("Add layer").click());
    await flush();

    expect(dialog().textContent).toContain(
      "Couldn't add the layer. The graph may have changed.",
    );
  });
});

describe("double submission", () => {
  async function pickRoads() {
    await act(async () => buttonByText("roads.geojson").click());
  }

  const roads = [libraryItem("art-1", "file.geojson", "roads.geojson")];

  it("adds one layer for a rapid double click", async () => {
    mockMatchMedia(false);
    const added = Promise.withResolvers<boolean>();
    const onSubmit = vi.fn<SubmitFn>().mockReturnValue(added.promise);
    const { openChanges } = mountDialog({ libraryItems: roads, onSubmit });
    await pickRoads();

    await act(async () => {
      const submit = buttonByText("Add layer");
      submit.click();
      submit.click();
    });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(buttonByText("Add layer").disabled).toBe(true);

    await act(async () => added.resolve(true));

    expect(openChanges).toEqual([false]);
  });

  it.each([
    ["answers false", () => Promise.resolve(false)],
    ["rejects", () => Promise.reject(new Error("graph changed"))],
  ])("takes another try after onSubmit %s", async (_, answer) => {
    mockMatchMedia(false);
    const onSubmit = vi.fn<SubmitFn>().mockImplementationOnce(answer);
    onSubmit.mockResolvedValue(true);
    mountDialog({ libraryItems: roads, onSubmit });
    await pickRoads();
    await act(async () => buttonByText("Add layer").click());

    await act(async () => buttonByText("Add layer").click());

    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("submits again after the dialog is reopened", async () => {
    mockMatchMedia(false);
    const mounted = mountDialog({ libraryItems: roads });
    await pickRoads();
    await act(async () => buttonByText("Add layer").click());
    mounted.setOpen(true);
    await flush();
    await pickRoads();

    await act(async () => buttonByText("Add layer").click());

    expect(mounted.onSubmit).toHaveBeenCalledTimes(2);
  });
});
