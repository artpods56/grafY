// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { CellArtifactCard } from "../../cell-canvas/cards/CellArtifactCard";
import { VirtualRasterCard } from "../VirtualRasterCard";
import { TIFF_ENTRY } from "../presentation/entries/tiff-entry";
import { PaneShell } from "../presentation/PaneShell";
import { nodeSpecFixture, artifactPortFixture } from "../../test-fixtures";
import { canvasOf } from "../presentation/live-tool-fixtures";
import { createWorkflowNodeData } from "../../authoring/types";
import { callNodeTool } from "@/lib/api/runs";
import type { NodeRegistry } from "@/lib/api/contract";
vi.mock("@/lib/api/runs", async (original) => ({
  ...(await original<typeof import("@/lib/api/runs")>()),
  callNodeTool: vi.fn(),
}));
const artifact = {
  artifact_id: "area",
  artifact_type: "image.virtual_raster",
  schema_version: 1,
};
const source = {
  artifact_id: "00000000-0000-4000-8000-000000000001",
  artifact_type: "file.tiff",
  schema_version: 1,
};

const windowRect = { page: 2, col: 81, row: 22, width: 1200, height: 30 };
const descriptor = {
  source,
  steps: [{ transform_id: "image.median_denoise" }],
  window: windowRect,
};
const info = {
  extent: { col: 0, row: 0, width: 2400, height: 1800 },
  frame: windowRect,
  width: 2400,
  height: 1800,
  page_count: 3,
  tile_size: 256,
  min_level: 0,
  max_level: 10,
  tile_format: "png",
};
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/area/content")) return Response.json(descriptor);
      if (url.includes("/content"))
        return Response.json({
          source,
          steps: [{ transform_id: "image.median_denoise" }],
        });
      return Response.json(info);
    }),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it("keeps a stored result static until explicit activation, then returns to the locator", async () => {
  const card = {
    id: "card",
    kind: "artifact" as const,
    title: "TIFF window",
    subtitle: "Window",
    col: 0,
    row: 0,
    widthCells: 10,
    heightCells: 8,
    ports: [],
  };
  const surface = {
    kind: "artifact" as const,
    previewKind: "tiff" as const,
    artifactTypeId: artifact.artifact_type,
    typeLabel: "TIFF window",
    workspaceId: "ws",
    artifact,
  };
  const cache = new Map();
  const render = (mode: "settled" | "selected", producerWorking = false) =>
    act(async () =>
      root.render(
        <SWRConfig value={{ provider: () => cache }}>
          <CellArtifactCard
            card={card}
            surface={{ ...surface, producerLinked: true, producerWorking }}
            selected={mode === "selected"}
            dragging={false}
            previewMode={mode}
            connectedPortIds={new Set()}
          />
        </SWRConfig>,
      ),
    );
  await render("settled");

  expect(host.querySelector("img")?.src).toContain("/area/thumbnail");
  const locator = host.querySelector("[data-area-locator]");
  expect(locator?.getAttribute("aria-hidden")).toBe("true");
  expect(locator?.hasAttribute("title")).toBe(false);
  expect(host.querySelector("[data-tiff-viewport]")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);

  await render("selected");

  expect(host.querySelector("img")?.src).toContain("/area/thumbnail");
  expect(host.textContent).toContain("1,200 × 30 px, page 3");
  expect(host.querySelector("[data-tiff-viewport]")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);

  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Pan and zoom"]')!
      .click(),
  );

  expect(
    host.querySelector("[data-tiff-viewport]")?.getAttribute("data-page"),
  ).toBe("2");
  expect(host.textContent).toContain("Fit area");
  expect(host.querySelector("[data-area-locator]")).toBeNull();
  expect(host.querySelector('[aria-label="Edit detection area"]')).toBeNull();

  await render("selected", true);
  expect(host.querySelector("[data-plate-shine]")).not.toBeNull();
  expect(host.textContent).toContain("Fit area");
  expect(
    host.querySelector("[data-tiff-viewport]")?.getAttribute("data-page"),
  ).toBe("2");

  await render("settled");

  expect(host.querySelector("[data-cell-interactive-viewport]")).toBeNull();
  expect(host.textContent).toContain("1,200 × 30 px, page 3");
});
it("opens a read-only Stage page and passes the stored window even when Original is visible", async () => {
  const Pane = TIFF_ENTRY.PaneRenderer;
  const data = createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: "ocr.detect_tiff_text",
      operator_version: 2,
      inputs: [
        artifactPortFixture({
          name: "window",
          direction: "input",
          artifact_type: { id: "image.virtual_raster", schema_version: 1 },
        }),
      ],
    }),
  );
  const nodes = [{ id: "detect", position: { x: 0, y: 0 }, data }];
  const liveTools = {
    projectId: "project",
    canvas: canvasOf(nodes),
    canStartRun: true,
    registry: {
      artifact_conversions: [],
      nodes: [],
    } as unknown as NodeRegistry,
    nodes,
    edges: [],
    onOpenArtifactBeside: vi.fn(),
  };
  vi.mocked(callNodeTool).mockReturnValue(new Promise(() => {}));

  await act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <PaneShell ariaLabel="Area" headerLeading="Area">
          <Pane
            workspaceId="ws"
            artifact={artifact}
            title="Area"
            previewKind="tiff"
            canEdit={false}
            editing={false}
            liveTools={liveTools}
          />
        </PaneShell>
      </SWRConfig>,
    ),
  );

  expect(host.textContent).toContain("Fit page");
  expect(host.textContent).toContain("36,000 pixels");
  expect(host.querySelector('[aria-label="Edit detection area"]')).toBeNull();
  expect(host.querySelector("img")?.src).toContain(artifact.artifact_id);

  await act(async () =>
    host.querySelector<HTMLElement>('[role="radio"]')!.click(),
  );
  await act(async () =>
    host.querySelector<HTMLElement>("[data-live-tool-node]")!.click(),
  );

  expect(host.querySelector("img")?.src).toContain(
    "/area/thumbnail?edge=1024&page=0",
  );
  expect(vi.mocked(callNodeTool).mock.calls[0]?.[3]).toEqual({
    arguments: [{ to_port: "window", value: artifact, conversion_path: [] }],
    call_path: [],
    outputs: [],
  });
});

it.each([
  ["full", info.extent],
  ["disjoint", null],
] as const)("omits the locator for a %s frame", async (kind, frame) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(url.includes("/content") ? descriptor : { ...info, frame }),
    ),
  );

  await act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <VirtualRasterCard
          workspaceId="ws"
          artifact={artifact}
          title="Area"
          live={false}
          selected={false}
        />
      </SWRConfig>,
    ),
  );

  expect(host.querySelector("[data-area-locator]")).toBeNull();
  expect(host.textContent?.includes("Nothing visible in this area")).toBe(
    kind === "disjoint",
  );
});

function setupThumbnailSwap() {
  const pending = Promise.withResolvers<void>();
  const onImageLoad = vi.fn();
  const cache = new Map();
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode = () => pending.promise;
    },
  );
  const render = (id: string, workspaceId = "ws") =>
    act(async () =>
      root.render(
        <SWRConfig value={{ provider: () => cache }}>
          <VirtualRasterCard
            workspaceId={workspaceId}
            artifact={{ ...artifact, artifact_id: id }}
            title="Area"
            live={false}
            selected={false}
            thumbnailUrl={`/${id}.png`}
            onImageLoad={onImageLoad}
          />
        </SWRConfig>,
      ),
    );
  return { render, pending, onImageLoad };
}

it("keeps the mounted thumbnail until the replacement decodes, then reports its size", async () => {
  const { render, pending, onImageLoad } = setupThumbnailSwap();
  await render("old");
  const img = host.querySelector("img")!;
  await act(async () => {
    img.dispatchEvent(new Event("load"));
  });

  await render("area");

  expect(host.querySelector("img")).toBe(img);
  expect(img.getAttribute("src")).toBe("/old.png");
  expect(host.querySelector("[data-area-locator]")).toBeNull();

  await act(async () => pending.resolve());

  expect(host.querySelector("img")).toBe(img);
  expect(img.getAttribute("src")).toBe("/area.png");
  expect(
    host.querySelector("[data-area-locator] image")?.getAttribute("href"),
  ).toContain("/area/");

  Object.defineProperties(img, {
    naturalWidth: { value: 512 },
    naturalHeight: { value: 128 },
  });
  await act(async () => {
    img.dispatchEvent(new Event("load"));
  });

  expect(onImageLoad).toHaveBeenCalledWith("/area.png", {
    width: 512,
    height: 128,
  });
});

it("drops the previous workspace's thumbnail even with a decode in flight", async () => {
  const { render, pending } = setupThumbnailSwap();
  await render("old");
  await render("pending");

  await render("other", "other-workspace");

  expect(host.querySelector("img")?.getAttribute("src")).toBe("/other.png");

  await act(async () => pending.resolve());

  expect(host.querySelector("img")?.getAttribute("src")).toBe("/other.png");
});

it("tries the requested URL directly if preloading fails", async () => {
  const { render, pending } = setupThumbnailSwap();
  await render("old");
  await render("area");

  await act(async () => pending.reject(new Error("decode failed")));

  expect(host.querySelector("img")?.getAttribute("src")).toBe("/area.png");
});
