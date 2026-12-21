// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { artifactInlineContentUrl } from "@/lib/api/artifacts";
import { type ArtifactRef } from "@/lib/api";

import { createWorkflowNodeData } from "../../authoring/types";
import {
  TIFF_ENTRY,
  TIFF_TEXT_ENTRY,
} from "../presentation/entries/tiff-entry";
import { RecognitionHistoryScope } from "../recognition-history";
import { PaneShell } from "../presentation/PaneShell";
import type { PaneLiveToolHost } from "../presentation/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";

import { TiffTextArtifact } from "./tiff-text-renderer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({
  callNodeTool: vi.fn(),
  getInstanceHistory: vi.fn(),
  fetchArtifactJsonPayload: vi.fn(),
}));

vi.mock("@/lib/api/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/runs")>()),
  callNodeTool: api.callNodeTool,
  getInstanceHistory: api.getInstanceHistory,
}));
vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  fetchArtifactJsonPayload: api.fetchArtifactJsonPayload,
}));

const WORKSPACE = "ws";

const scanRef: ArtifactRef = {
  artifact_id: "tiff-1",
  artifact_type: "file.tiff",
  schema_version: 1,
};

const regionsRef: ArtifactRef = {
  artifact_id: "regions-1",
  artifact_type: "ocr.tiff_text_regions",
  schema_version: 1,
};

const foundRef: ArtifactRef = {
  artifact_id: "found-1",
  artifact_type: "ocr.tiff_text_regions",
  schema_version: 1,
};

const WINDOW = { page: 0, col: 0, row: 0, width: 800, height: 600 };

const BOX = [
  [10, 10],
  [60, 10],
  [60, 40],
  [10, 40],
];

const OTHER = [
  [200, 30],
  [320, 30],
  [320, 90],
  [200, 90],
];

/** The page as the pane holds it: one region the person has already corrected. */
const heldPayload = {
  source: {
    artifact_id: scanRef.artifact_id,
    artifact_type: scanRef.artifact_type,
    schema_version: scanRef.schema_version,
  },
  window: WINDOW,
  regions: [{ polygon: BOX, text: "Mahilow", score: 0.9 }],
};

/** What the live call stored: the region above, and one it newly found. */
const foundPayload = {
  ...heldPayload,
  regions: [
    { polygon: BOX, text: "Mahilow", score: 0.9 },
    { polygon: OTHER, text: null, score: null },
  ],
};

/** The preprocessed raster a `Preprocess image` step produced for the scan. */
const rasterRef: ArtifactRef = {
  artifact_id: "raster-1",
  artifact_type: "image.virtual_raster",
  schema_version: 1,
};

/** A second regions artifact, so SWR's cache does not serve the first one's payload. */
const rasterRegionsRef: ArtifactRef = {
  artifact_id: "regions-raster",
  artifact_type: "ocr.tiff_text_regions",
  schema_version: 1,
};

/** The stored regions, detected on the preprocessed raster. */
const rasterPayload = { ...heldPayload, raster: rasterRef };

function mountRaster(props: PaneProps = {}) {
  return mount({
    url: artifactInlineContentUrl(WORKSPACE, rasterRegionsRef.artifact_id),
    artifactRef: rasterRegionsRef,
    ...props,
  });
}

const detector = {
  id: "step-detect",
  position: { x: 0, y: 0 },
  data: createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: "ocr.detect_tiff_text",
      operator_version: 2,
      title: "Detect text",
      inputs: [
        artifactPortFixture({
          name: "window",
          direction: "input",
          required: true,
          artifact_type: { id: "image.virtual_raster", schema_version: 1 },
        }),
      ],
      outputs: [
        artifactPortFixture({
          name: "regions",
          direction: "output",
          required: false,
          artifact_type: { id: "ocr.tiff_text_regions", schema_version: 1 },
        }),
      ],
    }),
  ),
};

/** `ocr.detect_tiff_text@1` as the backend declares it now: file.tiff primary, virtual raster also accepted. */
const detectorEither = {
  id: "step-detect",
  position: { x: 0, y: 0 },
  data: createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: "ocr.detect_tiff_text",
      title: "Detect text",
      config_schema: {
        type: "object",
        properties: {
          scope: {
            type: "string",
            enum: ["Selected area", "Whole TIFF page"],
          },
          page: { type: "integer" },
          col: { type: "integer" },
          row: { type: "integer" },
          width: { type: "integer" },
          height: { type: "integer" },
        },
      },
      inputs: [
        artifactPortFixture({
          name: "tiff",
          direction: "input",
          required: true,
          artifact_type: { id: "file.tiff", schema_version: 1 },
          also_accepts: [{ id: "image.virtual_raster", schema_version: 1 }],
        }),
      ],
      outputs: [
        artifactPortFixture({
          name: "regions",
          direction: "output",
          required: false,
          artifact_type: { id: "ocr.tiff_text_regions", schema_version: 1 },
        }),
      ],
    }),
  ),
};

const catalog = {
  areas: [],
  artifact_conversions: [],
  artifact_types: [],
  nodes: [],
  packs: [],
  plugins: [],
  tasks: [],
};

function hostOf(overrides: Partial<PaneLiveToolHost> = {}): PaneLiveToolHost {
  return {
    projectId: "project",
    graphId: "graph",
    nodes: [detector],
    edges: [],
    registry: catalog,
    canStartRun: true,
    onOpenArtifactBeside: vi.fn(),
    ...overrides,
  };
}

const roots: ReturnType<typeof createRoot>[] = [];

type PaneProps = Partial<React.ComponentProps<typeof TiffTextArtifact>>;

function mount(props: PaneProps = {}) {
  const liveTools = hostOf();
  const onEditingChange = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => {
    root.render(
      <PaneShell ariaLabel="Text regions" headerLeading={<span>Regions</span>}>
        <TiffTextArtifact
          url={artifactInlineContentUrl(WORKSPACE, regionsRef.artifact_id)}
          workspaceId={WORKSPACE}
          artifactRef={regionsRef}
          canEdit
          editing={false}
          onEditingChange={onEditingChange}
          onSaveArtifact={vi.fn()}
          liveTools={liveTools}
          {...props}
        />
      </PaneShell>,
    );
  });
  return { container, liveTools, onEditingChange, root };
}

async function flush(): Promise<void> {
  return React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }) as unknown as Promise<void>;
}

async function settle(ready: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (ready()) return;
    await flush();
  }
  throw new Error("the TIFF pane never settled");
}

async function click(root: ParentNode, name: string): Promise<void> {
  // The bar's actions carry words; its dismiss is an icon with only a label.
  const button = [...root.querySelectorAll("button")].find(
    (element) =>
      element.textContent?.trim() === name ||
      element.getAttribute("aria-label") === name,
  );
  if (!button) throw new Error(`no control named ${name}`);
  await React.act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/**
 * One run of the offered detector. The only matching step, so the pane's
 * header carries it as a button named after the step, not a menu.
 */
async function runDetector(container: ParentNode): Promise<void> {
  await settle(() => Boolean(container.querySelector("[data-live-tool-menu]")));
  const item = container.querySelector<HTMLElement>(
    "[data-live-tool-node='step-detect']",
  );
  if (!item) throw new Error("the detector was not offered");
  expect(item.hasAttribute("aria-haspopup")).toBe(false);
  await React.act(async () => {
    item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/**
 * The page's tile pyramid. The viewer itself takes no part in a live call.
 * Returns the `/image/info` URLs asked for, so a test can tell which scan's
 * tiles the pane is drawing.
 */
function stubFetch(payload: unknown = heldPayload): string[] {
  const infoUrls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/image/info")) {
        infoUrls.push(url);
        return Response.json({
          width: WINDOW.width,
          height: WINDOW.height,
          page_count: 1,
          tile_size: 256,
          min_level: 0,
          max_level: 2,
          tile_format: "png",
        });
      }
      if (
        url === artifactInlineContentUrl(WORKSPACE, rasterRef.artifact_id) ||
        url === artifactInlineContentUrl(WORKSPACE, "raster-new")
      ) {
        return Response.json({
          source: scanRef,
          steps: [{ transform_id: "image.grayscale" }],
          masks: [],
        });
      }
      return Response.json(payload);
    }),
  );
  return infoUrls;
}

function bar(container: ParentNode): Element | null {
  return container.querySelector("[data-live-tool-bar='preview']");
}

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("TiffTextArtifact live tools", () => {
  it("runs a Graph step on the window the regions were detected in", async () => {
    stubFetch();
    api.fetchArtifactJsonPayload.mockResolvedValue(foundPayload);
    api.callNodeTool.mockResolvedValue({
      fingerprint: "fp-1",
      outputs: { regions: foundRef },
    });
    const { container, liveTools } = mount();
    await runDetector(container);

    const [workspace, project, graph, nodeId, body] =
      api.callNodeTool.mock.calls[0] ?? [];
    expect([workspace, project, graph, nodeId]).toEqual([
      WORKSPACE,
      "project",
      "graph",
      "step-detect",
    ]);
    expect(body).toMatchObject({
      arguments: [
        {
          to_port: "window",
          inline: {
            artifact_type: "image.virtual_raster",
            schema_version: 1,
            payload: {
              source: scanRef,
              steps: [],
              masks: [],
              window: { page: 0, col: 0, row: 0, width: 800, height: 600 },
            },
          },
        },
      ],
      config_overrides: {},
    });

    await settle(() => Boolean(bar(container)));
    expect(bar(container)?.textContent).toContain("Detected 2 regions");

    await click(container, "Open beside");
    expect(liveTools.onOpenArtifactBeside).toHaveBeenCalledExactlyOnceWith(
      foundRef,
      "Detect text",
    );
    expect(container.querySelector("[data-live-tool-bar]")).toBeNull();
  });

  it("opens the region editor before it merges what it found", async () => {
    stubFetch();
    api.fetchArtifactJsonPayload.mockResolvedValue(foundPayload);
    api.callNodeTool.mockResolvedValue({
      fingerprint: "fp-1",
      outputs: { regions: foundRef },
    });
    const { container, liveTools, onEditingChange } = mount();
    await runDetector(container);
    await settle(() => Boolean(bar(container)));

    await click(container, "Add to draft");
    // The page was being read, not edited: taking the regions opens the editor,
    // and the preview has done its job.
    expect(onEditingChange).toHaveBeenCalledWith(true);
    expect(container.querySelector("[data-live-tool-bar]")).toBeNull();
    expect(liveTools.onOpenArtifactBeside).not.toHaveBeenCalled();
  });

  it("leaves the page alone when the person dismisses the preview", async () => {
    stubFetch();
    api.fetchArtifactJsonPayload.mockResolvedValue(foundPayload);
    api.callNodeTool.mockResolvedValue({
      fingerprint: "fp-1",
      outputs: { regions: foundRef },
    });
    const { container, onEditingChange } = mount();
    await runDetector(container);
    await settle(() => Boolean(bar(container)));

    await click(container, "Dismiss result");
    expect(container.querySelector("[data-live-tool-bar]")).toBeNull();
    expect(onEditingChange).not.toHaveBeenCalled();
  });

  it("offers no runner where no Graph step takes a TIFF", async () => {
    stubFetch();
    const { container } = mount({ liveTools: hostOf({ nodes: [] }) });
    await flush();
    await flush();
    expect(container.querySelector("[data-live-tool-menu]")).toBeNull();
    expect(container.querySelector("[data-live-tool-bar]")).toBeNull();
    expect(api.callNodeTool).not.toHaveBeenCalled();
  });
});

describe("TiffTextArtifact preprocessed raster", () => {
  function scanSourceRadios(container: ParentNode): HTMLElement[] {
    const group = container.querySelector('[aria-label="Scan source"]');
    if (!group) throw new Error("the scan source toggle is not shown");
    return [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
  }

  it("draws the preprocessed raster by default and flips the tiles to the original scan in place", async () => {
    const infoUrls = stubFetch(rasterPayload);
    const { container } = mountRaster();
    await settle(() =>
      infoUrls.some((url) => url.includes("/artifacts/raster-1/image/info")),
    );

    const radios = scanSourceRadios(container);
    expect(radios.map((radio) => radio.textContent)).toEqual([
      "Original",
      "Layers",
    ]);
    expect(radios[1]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[0]?.getAttribute("aria-checked")).toBe("false");
    const viewportBefore = container.querySelector("[data-tiff-viewport]");
    expect(viewportBefore).not.toBeNull();

    await React.act(async () => {
      radios[0]?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle(() =>
      infoUrls.some((url) => url.includes("/artifacts/tiff-1/image/info")),
    );

    // The page was swapped in place, not remounted: the same viewport element
    // is still in the tree, so the camera the person left is restored onto it.
    expect(container.querySelector("[data-tiff-viewport]")).toBe(
      viewportBefore,
    );
    const radiosAfter = scanSourceRadios(container);
    expect(radiosAfter[0]?.getAttribute("aria-checked")).toBe("true");
    expect(radiosAfter[1]?.getAttribute("aria-checked")).toBe("false");
  });

  it("runs a live tool on the virtual raster the regions were detected on", async () => {
    stubFetch(rasterPayload);
    api.fetchArtifactJsonPayload.mockResolvedValue(foundPayload);
    api.callNodeTool.mockResolvedValue({
      fingerprint: "fp-1",
      outputs: { regions: foundRef },
    });
    const { container } = mountRaster({
      liveTools: hostOf({ nodes: [detectorEither] }),
    });
    await settle(() => !!container.querySelector('[aria-label="Scan source"]'));
    await React.act(async () => scanSourceRadios(container)[0]?.click());

    await runDetector(container);

    const body = api.callNodeTool.mock.calls[0]?.[4];
    expect(body).toMatchObject({
      arguments: [{ to_port: "tiff", value: rasterRef }],
      config_overrides: {
        scope: "Selected area",
        page: 0,
        col: 0,
        row: 0,
        width: 800,
        height: 600,
      },
    });
  });

  it("hides the scan source toggle when the payload carries no raster", async () => {
    const infoUrls = stubFetch();
    const { container } = mount();
    // Settle on the pane's viewport bar, which appears once the page's info
    // has been read, and then assert the toggle is not offered.
    await settle(
      () =>
        infoUrls.some((url) => url.includes("/artifacts/tiff-1/image/info")) &&
        container.querySelector('[data-pane-slot="viewport-bar"]') !== null,
    );
    expect(container.querySelector('[aria-label="Scan source"]')).toBeNull();
  });

  it("flips a linked card fed by a virtual raster back to the real original TIFF", async () => {
    const infoUrls = stubFetch(rasterPayload);
    const { container } = mountRaster({
      linkedWindow: {
        artifactId: rasterRef.artifact_id,
        artifactType: rasterRef.artifact_type,
        schemaVersion: rasterRef.schema_version,
        selection: {
          window: WINDOW,
          wholePage: false,
          onChange: vi.fn(),
        },
      },
    });
    await settle(() =>
      infoUrls.some((url) => url.includes("/artifacts/raster-1/image/info")),
    );

    const viewportBefore = container.querySelector("[data-tiff-viewport]");
    expect(viewportBefore).not.toBeNull();

    const radios = scanSourceRadios(container);
    expect(radios[1]?.getAttribute("aria-checked")).toBe("true");

    await React.act(async () => {
      radios[0]?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle(() =>
      infoUrls.some((url) => url.includes("/artifacts/tiff-1/image/info")),
    );

    // Clicking Original on a linked card must load the underlying `file.tiff`
    // (`tiff-1`), not stay stuck on `linkedWindow.artifactId` (`raster-1`),
    // while still keeping the viewport mounted in place.
    expect(container.querySelector("[data-tiff-viewport]")).toBe(
      viewportBefore,
    );
    expect(scanSourceRadios(container)[0]?.getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("remounts the viewer and resets the toggle when switching to a different source TIFF", async () => {
    const secondSourceRef: ArtifactRef = {
      artifact_id: "tiff-2",
      artifact_type: "file.tiff",
      schema_version: 1,
    };
    const secondRasterRef: ArtifactRef = {
      artifact_id: "raster-2",
      artifact_type: "image.virtual_raster",
      schema_version: 1,
    };
    const secondRegionsRef: ArtifactRef = {
      artifact_id: "regions-raster-2",
      artifact_type: "ocr.tiff_text_regions",
      schema_version: 1,
    };
    const secondPayload = {
      source: secondSourceRef,
      raster: secondRasterRef,
      window: WINDOW,
      regions: [{ polygon: OTHER, text: "Orsha", score: 0.9 }],
    };

    const infoUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/image/info")) {
          infoUrls.push(url);
          return Response.json({
            width: WINDOW.width,
            height: WINDOW.height,
            page_count: 1,
            tile_size: 256,
            min_level: 0,
            max_level: 2,
            tile_format: "png",
          });
        }
        if (
          url ===
            artifactInlineContentUrl(WORKSPACE, secondRasterRef.artifact_id) ||
          url === artifactInlineContentUrl(WORKSPACE, rasterRef.artifact_id)
        ) {
          return Response.json({
            source: url.includes("raster-2") ? secondSourceRef : scanRef,
            steps: [{ transform_id: "image.grayscale" }],
            masks: [],
          });
        }
        if (url.includes(secondRegionsRef.artifact_id)) {
          return Response.json(secondPayload);
        }
        return Response.json(rasterPayload);
      }),
    );

    const { container, root, liveTools, onEditingChange } = mountRaster();
    await settle(() =>
      infoUrls.some((url) => url.includes("/artifacts/raster-1/image/info")),
    );

    // Flip to Original on the first sheet.
    const radiosBefore = scanSourceRadios(container);
    await React.act(async () => {
      radiosBefore[0]?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle(() =>
      infoUrls.some((url) => url.includes("/artifacts/tiff-1/image/info")),
    );
    const viewportSheet1 = container.querySelector("[data-tiff-viewport]");
    expect(viewportSheet1).not.toBeNull();

    // Now display a different artifact from a different source TIFF in the same host.
    React.act(() => {
      root.render(
        <PaneShell
          ariaLabel="Text regions"
          headerLeading={<span>Regions</span>}
        >
          <TiffTextArtifact
            url={artifactInlineContentUrl(
              WORKSPACE,
              secondRegionsRef.artifact_id,
            )}
            workspaceId={WORKSPACE}
            artifactRef={secondRegionsRef}
            canEdit
            editing={false}
            onEditingChange={onEditingChange}
            onSaveArtifact={vi.fn()}
            liveTools={liveTools}
          />
        </PaneShell>,
      );
    });
    await settle(() =>
      infoUrls.some((url) => url.includes("/artifacts/raster-2/image/info")),
    );

    // Switching to another source TIFF remounts `TiffPage` (fresh viewport)
    // and resets the toggle back to Layers.
    expect(container.querySelector("[data-tiff-viewport]")).not.toBe(
      viewportSheet1,
    );
    const radiosSheet2 = scanSourceRadios(container);
    expect(radiosSheet2[1]?.getAttribute("aria-checked")).toBe("true");
    expect(radiosSheet2[0]?.getAttribute("aria-checked")).toBe("false");
  });

  it.each([scanRef, { ...rasterRef, artifact_id: "raster-new" }])(
    "detaches regions when the detector switches from a raster to $artifact_id on the same TIFF",
    async (input) => {
      const infoUrls = stubFetch(rasterPayload);
      const linkedWindow = (ref: ArtifactRef) => ({
        artifactId: ref.artifact_id,
        artifactType: ref.artifact_type,
        selection: { window: WINDOW, onChange: vi.fn() },
      });
      const { container, root } = mountRaster({
        linkedWindow: linkedWindow(rasterRef),
      });
      await settle(
        () => !!container.querySelector('[aria-label="Scan source"]'),
      );
      expect(container.querySelector("img")?.hidden).toBe(true);
      const before = infoUrls.length;

      await React.act(async () =>
        root.render(
          <PaneShell ariaLabel="Text regions" headerLeading="Regions">
            <TiffTextArtifact
              workspaceId={WORKSPACE}
              url={artifactInlineContentUrl(
                WORKSPACE,
                rasterRegionsRef.artifact_id,
              )}
              artifactRef={rasterRegionsRef}
              linkedWindow={linkedWindow(input)}
            />
          </PaneShell>,
        ),
      );

      expect(infoUrls.slice(before)).toEqual([
        expect.stringContaining(
          "/artifacts/" + input.artifact_id + "/image/info",
        ),
      ]);
      expect(container.querySelector("img")?.hidden).toBe(false);
    },
  );

  it("hides the toggle and shows the newly wired scan when a linked card is rewired", async () => {
    const infoUrls = stubFetch(rasterPayload);
    const { container } = mountRaster({
      linkedWindow: {
        artifactId: "tiff-other",
        artifactType: "file.tiff",
        schemaVersion: 1,
        selection: {
          window: WINDOW,
          wholePage: false,
          onChange: vi.fn(),
        },
      },
    });
    await settle(
      () =>
        infoUrls.some((url) =>
          url.includes("/artifacts/tiff-other/image/info"),
        ) &&
        container.querySelector('[data-pane-slot="viewport-bar"]') !== null,
    );
    expect(container.querySelector('[aria-label="Scan source"]')).toBeNull();
  });
});

describe("Stage scan details", () => {
  it("cancels the previous page's detector and waits for the browsed page's dimensions", async () => {
    const nextPage = Promise.withResolvers<Response>();
    const info = {
      width: 800,
      height: 600,
      page_count: 2,
      tile_size: 256,
      min_level: 0,
      max_level: 2,
      tile_format: "png",
    };
    vi.stubGlobal("fetch", async (url: string) =>
      url.includes("/image/info?page=1")
        ? nextPage.promise
        : Response.json(info),
    );
    api.callNodeTool
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValue({ fingerprint: "next", outputs: {} });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    const Pane = TIFF_ENTRY.PaneRenderer;
    await React.act(async () =>
      root.render(
        <PaneShell ariaLabel="Scan" headerLeading="Scan">
          <Pane
            workspaceId={WORKSPACE}
            artifact={scanRef}
            title="Scan"
            previewKind="tiff"
            canEdit={false}
            editing={false}
            liveTools={hostOf()}
          />
        </PaneShell>,
      ),
    );
    await runDetector(container);
    const signal = api.callNodeTool.mock.calls[0]?.[5] as AbortSignal;
    expect(signal.aborted).toBe(false);

    await click(container, "Next page");

    expect(
      container
        .querySelector("[data-tiff-viewport]")
        ?.getAttribute("data-page"),
    ).toBe("1");
    expect(signal.aborted).toBe(true);
    expect(container.querySelector("[data-live-tool-menu]")).toBeNull();

    await React.act(async () =>
      nextPage.resolve(Response.json({ ...info, width: 420, height: 320 })),
    );
    await runDetector(container);

    expect(api.callNodeTool.mock.calls[1]?.[4]).toMatchObject({
      arguments: [
        {
          to_port: "window",
          inline: {
            artifact_type: "image.virtual_raster",
            schema_version: 1,
            payload: {
              source: scanRef,
              steps: [],
              masks: [],
              window: { page: 1, col: 0, row: 0, width: 420, height: 320 },
            },
          },
        },
      ],
      config_overrides: {},
    });
  });

  it("keeps live calls on the standalone raster while viewing the original", async () => {
    const infoUrls = stubFetch();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    const Pane = TIFF_ENTRY.PaneRenderer;
    api.callNodeTool.mockResolvedValue({ fingerprint: "fp", outputs: {} });
    await React.act(async () =>
      root.render(
        <PaneShell ariaLabel="Raster" headerLeading="Raster">
          <Pane
            workspaceId={WORKSPACE}
            artifact={rasterRef}
            title="Raster"
            previewKind="tiff"
            canEdit={false}
            editing={false}
            liveTools={hostOf({ nodes: [detectorEither] })}
          />
        </PaneShell>,
      ),
    );
    await settle(() => !!container.querySelector('[aria-label="Scan source"]'));
    await React.act(async () =>
      container.querySelector<HTMLElement>('[role="radio"]')!.click(),
    );
    await settle(() =>
      infoUrls.some((url) => url.includes("/artifacts/tiff-1/image/info")),
    );

    await runDetector(container);

    expect(api.callNodeTool.mock.calls[0]?.[4]).toMatchObject({
      arguments: [{ to_port: "tiff", value: rasterRef }],
    });
  });

  it.each([true, false])(
    "separates the background from the recorded recognition input with access = %s",
    async (allowed) => {
      stubFetch(rasterPayload);
      const artifact = {
        artifact_id: "recognition",
        artifact_type: "ocr.tiff_recognized_text",
        schema_version: 1,
      };
      const scope = {
        workspaceId: WORKSPACE,
        projectId: "project",
        graphId: "graph",
        callPath: [],
      };
      const origin = { nodeId: "reader", port: "text", fingerprint: "fp" };
      api.getInstanceHistory.mockResolvedValue({
        entries: [
          {
            run_id: "run",
            current: true,
            fingerprint: "fp",
            outputs: { text: artifact },
            settings: { config: { crop_source: "Original TIFF" } },
          },
        ],
      });
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      roots.push(root);
      const Pane = TIFF_TEXT_ENTRY.PaneRenderer;
      await React.act(async () =>
        root.render(
          <RecognitionHistoryScope.Provider value={allowed ? scope : null}>
            <PaneShell ariaLabel="Results" headerLeading="Results">
              <Pane
                workspaceId={WORKSPACE}
                artifact={artifact}
                title="Readings"
                previewKind="tiff-text"
                canEdit={false}
                editing={false}
                resultOrigin={origin}
              />
            </PaneShell>
          </RecognitionHistoryScope.Provider>,
        ),
      );
      await settle(
        () => !!container.querySelector('[aria-label="Scan source"]'),
      );
      expect(api.getInstanceHistory).not.toHaveBeenCalled();

      await click(container, "Layer details");

      const details = document.querySelector('[role="dialog"]');
      expect(details?.textContent).toContain("BackgroundLayers");
      expect(details?.textContent).toContain(
        allowed ? "RecognitionOriginal TIFF" : "RecognitionUnknown",
      );
      expect(api.getInstanceHistory).toHaveBeenCalledTimes(allowed ? 1 : 0);
    },
  );
});
