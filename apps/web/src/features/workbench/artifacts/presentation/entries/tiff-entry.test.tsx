// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NodeRegistry } from "@/lib/api/contract";
import { callNodeTool } from "@/lib/api/runs";
import { TiffWindowContext } from "../../../authoring/tiff-window-context";
import { createWorkflowNodeData } from "../../../authoring/types";
import { nodeSpecFixture, artifactPortFixture } from "../../../test-fixtures";
import { canvasOf } from "../live-tool-fixtures";
import type { TiffArtifactView } from "../../TiffArtifactView";
import { PaneShell } from "../PaneShell";
import { TIFF_ENTRY } from "./tiff-entry";

vi.mock("@/lib/api/runs", async (original) => ({
  ...(await original<typeof import("@/lib/api/runs")>()),
  callNodeTool: vi.fn(),
}));
let view: ComponentProps<typeof TiffArtifactView>;
vi.mock("../../TiffArtifactView", () => ({
  TiffArtifactView: (props: typeof view) => {
    view = props;
    const draft = props.areaSession?.draft;
    return draft?.phase === "ready" && draft.window && !draft.drag
      ? props.areaSession?.strip
      : null;
  },
}));
const artifact = {
  artifact_id: "scan",
  artifact_type: "file.tiff",
  schema_version: 1,
};
const info = {
  width: 4000,
  height: 3000,
  page_count: 1,
  has_alpha: false,
  georeferenced: false,
  tile_size: 256,
  min_level: 0,
  max_level: 12,
  tile_format: "png",
} as const;
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const keep = vi.fn();
const crop = () =>
  host.querySelector<HTMLButtonElement>(
    '[aria-label="Run a step on part of this page"]',
  );
function mount(compatible: boolean, canStartRun = true) {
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
  const nodes = compatible
    ? [{ id: "detect", position: { x: 0, y: 0 }, data }]
    : [];
  const liveTools = {
    projectId: "project",
    canvas: canvasOf(nodes),
    canStartRun,
    registry: {
      artifact_conversions: [],
      nodes: [],
    } as unknown as NodeRegistry,
    nodes,
    edges: [],
    onOpenArtifactBeside: vi.fn(),
  };
  act(() =>
    root.render(
      <TiffWindowContext.Provider
        value={{ edit: new Map(), editor: null, keep }}
      >
        <PaneShell ariaLabel="Scan" headerLeading="Scan">
          <Pane
            workspaceId="ws"
            artifact={artifact}
            title="Scan"
            previewKind="tiff"
            canEdit
            editing={false}
            liveTools={liveTools}
          />
        </PaneShell>
      </TiffWindowContext.Provider>,
    ),
  );
  act(() => view.onInfo?.(info, 0));
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(callNodeTool).mockReturnValue(new Promise(() => {}));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
const button = (name: string) =>
  Array.from(host.querySelectorAll("button")).find(
    (el) => el.textContent === name,
  )!;
it("has no trial tool or selection without a compatible step", () => {
  mount(false);

  const tool = crop();

  expect(tool).toBeNull();
  expect(view.area).toBeUndefined();
  expect(view.areaSession).toBeUndefined();
});
it("offers an explicit trial and keeps the selected rectangle once", () => {
  mount(true);
  act(() => crop()!.click());

  act(() =>
    view.areaSession!.dispatch({ type: "nudge", dx: 1, dy: 0, resize: false }),
  );

  expect(button("Detect text here").disabled).toBe(false);
  expect(host.querySelector("[data-live-tool-menu]")).toBeNull();

  act(() => button("Keep as Select area").click());

  expect(keep).toHaveBeenCalledExactlyOnceWith(
    { ref: artifact, cardId: undefined, producer: undefined },
    { page: 0, col: 1000, row: 750, width: 2000, height: 1500 },
    false,
  );
  expect(callNodeTool).not.toHaveBeenCalled();
});
it("keeps a running call through drag and clears the trial explicitly", () => {
  mount(true);
  act(() => crop()!.click());
  const dispatch = view.areaSession!.dispatch;
  act(() => dispatch({ type: "nudge", dx: 1, dy: 0, resize: false }));
  act(() => button("Detect text here").click());

  act(() => {
    dispatch({
      type: "press",
      hit: "inside",
      pointerId: 1,
      at: { x: 1200, y: 900 },
    });
    dispatch({ type: "drag", pointerId: 1, at: { x: 1300, y: 1000 } });
  });
  act(() => dispatch({ type: "interrupt" }));

  expect(host.textContent).toContain("Detecting text");
  expect(callNodeTool).toHaveBeenCalledOnce();

  act(() =>
    host.querySelector<HTMLButtonElement>('[aria-label="Clear area"]')!.click(),
  );

  expect(view.areaSession).toBeUndefined();
  expect(host.querySelector("[data-live-tool-menu]")).not.toBeNull();
});
it("explains missing permission beside a disabled verb", () => {
  mount(true, false);
  act(() => crop()!.click());

  act(() =>
    view.areaSession!.dispatch({ type: "nudge", dx: 1, dy: 0, resize: false }),
  );

  expect(button("Detect text here").disabled).toBe(true);
  expect(host.textContent).toContain("need permission");
});
