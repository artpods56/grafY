// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SWRConfig } from "swr";
import { deferred } from "../../../test/deferred";
import { PaneShell } from "../PaneShell";
import { TiffAreaEditor } from "./TiffAreaEditor";
import { parseVirtualRaster } from "../../virtual-raster";

const source = {
  artifact_id: "00000000-0000-4000-8000-000000000001",
  artifact_type: "file.tiff",
  schema_version: 1,
};
const artifact = {
  ...source,
  artifact_id: "raster",
  artifact_type: "image.virtual_raster",
};
const editor = {
  source: { kind: "artifact" as const, ref: artifact },
  page: 0,
  seed: null,
  apply: vi.fn(),
  cancel: vi.fn(),
};
const descriptor = parseVirtualRaster({
  source,
  steps: [{ transform_id: "image.median_denoise" }],
});
const info = {
  width: 4000,
  height: 3000,
  page_count: 1,
  frame: { col: 1000, row: 500, width: 800, height: 400 },
};
const retry = vi.fn(async () => undefined);
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
function render(loaded: boolean, error = false) {
  root.render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <PaneShell ariaLabel="Scan" headerLeading="Scan">
        <TiffAreaEditor
          workspaceId="ws"
          artifact={artifact}
          title="Scan"
          editor={editor}
          descriptor={loaded ? descriptor : undefined}
          descriptorError={error}
          retryDescriptor={retry}
        />
      </PaneShell>
    </SWRConfig>,
  );
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
const primary = () =>
  host.querySelector<HTMLButtonElement>('[aria-label^="Use "]')!;
it("keeps all chrome mounted from the descriptor through the first info response", async () => {
  const pending = deferred<Response>();
  vi.stubGlobal("fetch", (url: string) =>
    url.includes("/content")
      ? Promise.resolve(Response.json(descriptor))
      : pending.promise,
  );
  const slots = () =>
    ["sub-header", "tool-rail", "viewport-bar"].map((name) =>
      host.querySelector(`[data-pane-slot="${name}"]`),
    );

  await act(async () => render(false));
  const before = slots();

  expect(before.every(Boolean)).toBe(true);
  expect(primary().disabled).toBe(true);
  expect(host.querySelectorAll("input:disabled")).toHaveLength(4);
  expect(host.textContent).toContain("Page 1 of –");

  await act(async () => render(true));

  expect(primary().disabled).toBe(true);
  expect(host.querySelector("img")?.src).toContain(
    "/raster/thumbnail?edge=1024&page=0",
  );

  await act(async () => pending.resolve(Response.json(info)));

  slots().forEach((el, i) => expect(el).toBe(before[i]));
  expect(primary().disabled).toBe(false);
  expect(primary().getAttribute("aria-label")).toBe("Use whole map");
  expect(host.querySelector('[aria-label="Layer details"]')).not.toBeNull();
});
it("enables the editor when raster info arrives while Original is showing", async () => {
  const raster = deferred<Response>();
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/content")) return Response.json(descriptor);
    if (url.includes("/raster/image/info")) return raster.promise;
    return Response.json({ ...info, frame: null });
  });
  await act(async () => render(true));
  const original = host.querySelector<HTMLElement>('[role="radio"]')!;

  await act(async () => original.click());

  expect(original.getAttribute("aria-checked")).toBe("true");
  expect(primary().disabled).toBe(true);
  expect(host.querySelectorAll("input:disabled")).toHaveLength(4);

  await act(async () => raster.resolve(Response.json(info)));

  expect(original.getAttribute("aria-checked")).toBe("true");
  expect(primary().disabled).toBe(false);
  expect(primary().getAttribute("aria-label")).toBe("Use whole map");
  expect(
    host.querySelectorAll("input[inputmode=numeric]:enabled"),
  ).toHaveLength(4);
});
it("offers retry and cancel after descriptor failure", async () => {
  await act(async () => render(false, true));
  const button = (name: string) =>
    Array.from(host.querySelectorAll("button")).find(
      (el) => el.textContent === name,
    )!;

  await act(async () => button("Retry").click());
  act(() => button("Cancel").click());

  expect(retry).toHaveBeenCalledOnce();
  expect(editor.cancel).toHaveBeenCalledOnce();
  expect(primary().disabled).toBe(true);
});
it("commits field text locally, restores invalid text and isolates editor keys", async () => {
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(url.includes("/content") ? descriptor : info),
  );
  await act(async () => render(true));
  const left = host.querySelector("input")!;
  const set = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!;
  function type(text: string) {
    act(() => {
      set.call(left, text);
      left.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  function key(key: string) {
    act(() => {
      left.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  }

  type("1300");
  key("Enter");

  expect(left.value).toBe("1300");
  expect(editor.apply).not.toHaveBeenCalled();

  type("1111");
  key("Escape");

  expect(left.value).toBe("1300");
  expect(editor.cancel).not.toHaveBeenCalled();

  type("invalid");
  key("Enter");
  key("ArrowUp");
  act(() => primary().click());

  expect(editor.apply).toHaveBeenCalledExactlyOnceWith(
    { page: 0, col: 1301, row: 600, width: 400, height: 200 },
    false,
  );
});
