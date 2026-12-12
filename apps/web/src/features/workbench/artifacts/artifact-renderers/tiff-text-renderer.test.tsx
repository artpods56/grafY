// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { artifactInlineContentUrl, type ArtifactRef } from "@/lib/api";

import { createWorkflowNodeData } from "../../authoring/types";
import { PaneShell } from "../presentation/PaneShell";
import type { PaneLiveToolHost } from "../presentation/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";

import { TiffTextArtifact } from "./tiff-text-renderer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({
  callNodeTool: vi.fn(),
  fetchArtifactJsonPayload: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    callNodeTool: api.callNodeTool,
    fetchArtifactJsonPayload: api.fetchArtifactJsonPayload,
  };
});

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

const detector = {
  id: "step-detect",
  position: { x: 0, y: 0 },
  data: createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: "ocr.detect_text",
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
  return { container, liveTools, onEditingChange };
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

/** The page's tile pyramid. The viewer itself takes no part in a live call. */
function stubFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/image/info")) {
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
      return Response.json(heldPayload);
    }),
  );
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
      arguments: [{ to_port: "tiff", value: scanRef }],
      config_overrides: {
        scope: "Selected area",
        page: 0,
        col: 0,
        row: 0,
        width: 800,
        height: 600,
      },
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
