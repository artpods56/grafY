// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig, type Cache } from "swr";
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AreaStepSurface } from "../cell-contracts";
import { AreaStepPreview } from "./AreaStepPreview";

const ref = {
  artifact_id: "scan",
  artifact_type: "file.tiff",
  schema_version: 1,
};
const producer = { producerId: "gray", producerTitle: "Grayscale" };
const window = { page: 0, col: 200, row: 100, width: 9600, height: 7200 };
const area: AreaStepSurface = {
  input: { kind: "scan", ref },
  workspaceId: "ws",
  window,
  page: 0,
  bandCells: 12,
  boundFields: [],
};
const frame = { col: 0, row: 0, width: 12000, height: 8000 };
const decode = vi.fn<() => Promise<void>>();
const open = vi.fn(),
  run = vi.fn();
let host: HTMLElement, root: Root, cache: Cache;
let info: typeof frame & { frame: typeof frame | null };
let status: number;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
  cache = new Map();
  info = { ...frame, frame };
  status = 200;
  decode.mockResolvedValue(undefined);
  vi.stubGlobal(
    "Image",
    class {
      decode = decode;
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.includes("/content")
          ? { source: ref, window: { ...window, page: 2 } }
          : info,
        { status },
      ),
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function render(
  patch: Partial<AreaStepSurface> = {},
  editable = true,
  offscreen = false,
) {
  const model = { ...area, ...patch };
  await act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => cache }}>
        <AreaStepPreview
          area={model}
          width={300}
          offscreen={offscreen}
          edit={
            editable
              ? { label: model.window ? "Edit area" : "Draw area", open }
              : undefined
          }
          onRun={run}
          stopCardDrag={(e) => e.stopPropagation()}
        />
      </SWRConfig>,
    ),
  );
}
it.each([
  [{ kind: "none" }, "No scan", "Connect a scan or a map to select part of it"],
  [{ kind: "several" }, "Several scans", "One area applies to all of them"],
] as const)("shows %s without an action", async (input, title, detail) => {
  await render({ input });

  expect(host.textContent).toContain(title + detail);
  expect(host.querySelector("button,img,svg")).toBeNull();
});
it("offers the upstream run even without edit rights", async () => {
  await render({ input: { kind: "not-run", ...producer } }, false);

  host.querySelector("button")!.click();

  expect(host.textContent).toContain(
    "Scan not readyRun Grayscale to see itRun Grayscale",
  );
  expect(run).toHaveBeenCalledWith("gray");
});
it("shows settings before the picture decodes", async () => {
  const pending = Promise.withResolvers<void>();
  decode.mockReturnValueOnce(pending.promise);

  await render();

  expect(host.textContent).toContain("9,600 × 7,200 pxPage 1Edit area");
  expect(host.querySelector("img")).toBeNull();
  await act(async () => pending.resolve());
});
it("shows the whole scan without fetching metadata or drawing an outline", async () => {
  await render({ window: null });

  expect(host.textContent).toContain(
    "No area yetNext steps get the whole scanDraw area",
  );
  expect(host.querySelector("img")).not.toBeNull();
  expect(host.querySelector("svg")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
it("aligns the rectangle with the input frame and opens on double click", async () => {
  await render();

  host
    .querySelector("img")!
    .parentElement!.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true }),
    );

  expect(host.querySelector("svg")?.getAttribute("viewBox")).toBe(
    "0 0 12000 8000",
  );
  expect(open).toHaveBeenCalledOnce();
});
it("updates the rectangle immediately after save and marks a tiny selection", async () => {
  await render();
  const next = { ...window, width: 1, height: 1 };

  await render({ window: next });

  expect(host.querySelector("circle")).not.toBeNull();
  expect(host.querySelector("rect")?.getAttribute("width")).toBe("1");
  expect(decode).toHaveBeenCalledOnce();
});
it("retains the picture while a replacement decodes", async () => {
  await render();
  const pending = Promise.withResolvers<void>();
  decode.mockReturnValueOnce(pending.promise);

  await render({
    input: { kind: "scan", ref: { ...ref, artifact_id: "next" } },
  });

  expect(host.querySelector("img")?.src).toContain("/scan/");
  await act(async () => pending.resolve());
  expect(host.querySelector("img")?.src).toContain("/next/");
});
it("updates a stale scan from its producer while keeping the outline", async () => {
  await render({ input: { kind: "scan", ref, outOfDate: producer } });

  host.querySelector("button")!.click();

  expect(host.textContent).toContain(
    "Scan is out of dateUpdate it to edit the areaUpdate scan",
  );
  expect(host.querySelector("rect")).not.toBeNull();
  expect(run).toHaveBeenCalledWith("gray");
});
it.each([
  [{ ...frame, width: 6000, frame }, "Area extends past the scan"],
  [{ ...frame, frame: { ...frame, width: 100 } }, "Area is outside the map"],
] as const)("shows the invalid geometry for %s", async (data, title) => {
  info = data;

  await render();

  expect(host.textContent).toContain(title);
  expect(host.querySelector("rect")?.getAttribute("stroke-dasharray")).toBe(
    "6 4",
  );
  expect(host.querySelector("button")?.textContent).toBe("Draw again");
});
it("allows partial mask overlap", async () => {
  info.frame = { ...frame, width: 250 };

  await render();

  expect(host.querySelector("button")?.textContent).toBe("Edit area");
});
it("restarts at page one after a missing-page thumbnail", async () => {
  status = 404;
  decode.mockRejectedValueOnce(Error("missing"));
  await render({ page: 3, window: null });

  host.querySelector("button")!.click();

  expect(host.textContent).toContain(
    "Page 4 is not in this scanDraw the area again",
  );
  expect(open).toHaveBeenCalledWith(0);
});
it("gives connected fields precedence over a stale picture", async () => {
  await render({
    input: { kind: "scan", ref, outOfDate: producer },
    boundFields: ["Left", "Top"],
  });

  expect(host.textContent).toContain(
    "Set by a connectionLeft and Top come from a connection",
  );
  expect(host.querySelector("button,svg")).toBeNull();
});
it("keeps the outline read-only", async () => {
  await render({}, false);

  expect(host.querySelector("rect")).not.toBeNull();
  expect(host.querySelector("button")).toBeNull();
});
it("can retry a failed picture without losing Edit area", async () => {
  decode.mockRejectedValueOnce(Error("picture"));
  await render();

  await act(async () => host.querySelector("button")!.click());

  expect(host.querySelector("img")).not.toBeNull();
  expect(host.textContent).toContain("Edit area");
});
it("keeps the scan when metadata fails", async () => {
  status = 503;

  await render();

  expect(host.textContent).toContain("Could not read the scan size");
  expect(host.textContent).toContain("Retry");
  expect(host.querySelector("img")).not.toBeNull();
  expect(host.querySelector("svg")).toBeNull();
});
it("reports an unavailable tiler", async () => {
  status = 501;
  decode.mockRejectedValueOnce(Error("offline"));

  await render();

  expect(host.textContent).toContain("Image service unavailable");
});
it("waits for the parent window before requesting its physical and logical pages", async () => {
  info.frame = window;

  await render({
    page: 3,
    window: { ...window, page: 3 },
    input: {
      kind: "scan",
      ref: { ...ref, artifact_type: "image.virtual_raster" },
    },
  });

  expect(host.querySelector("img")?.src).not.toContain("page=3");
  expect(host.querySelector("button")?.textContent).toBe("Edit area");
  expect(host.textContent).toContain("Page 3");
  expect(vi.mocked(fetch).mock.calls.map((call) => String(call[0]))).toEqual([
    expect.stringContaining("/content"),
    expect.stringContaining("info?page=2"),
  ]);
});
it("loads nothing offscreen", async () => {
  await render(
    {
      input: {
        kind: "scan",
        ref: { ...ref, artifact_type: "image.virtual_raster" },
      },
    },
    true,
    true,
  );

  expect(fetch).not.toHaveBeenCalled();
  expect(decode).not.toHaveBeenCalled();
});
