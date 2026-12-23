// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig, type Cache } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as artifacts from "@/lib/api/artifacts";
import * as frames from "../../artifacts/geo-map/map-snapshot-store";
import type { CellExecutionAppendixOutput } from "../cell-contracts";
import { CellOutputPreview } from "./CellOutputPreview";

// jsdom never loads a picture: here every one is decoded at once.
vi.mock(
  "../../artifacts/preview-queue/load-picture",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../artifacts/preview-queue/load-picture")
    >()),
    loadPicture: vi.fn(async (url: string) => {
      if (url.includes("broken"))
        throw new Error("The picture could not load.");
      return new Image();
    }),
  }),
);

type Source = NonNullable<CellExecutionAppendixOutput["preview"]>;

function refs(ids: string[]) {
  return ids.map((artifact_id) => ({
    artifact_id,
    artifact_type: "scalar.text",
    schema_version: 1,
    content_hash: null,
  }));
}

function output(source: Partial<Source>): CellExecutionAppendixOutput {
  const values = source.refs ?? refs(["alpha"]);
  return {
    port: "words",
    label: "Words",
    count: values.length,
    kind: values.length === 1 ? "single" : "sequence",
    typeLabel: "Text",
    artifactIds: values.map((ref) => ref.artifact_id),
    preview: {
      workspaceId: "workspace",
      refs: values,
      kind: "text",
      thumbnails: [],
      ...source,
    },
  };
}

let host: HTMLDivElement;
let root: Root;
let cache: Cache;
let fetchContent: ReturnType<typeof vi.fn>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  cache = new Map();
  fetchContent = vi.fn(async (url: string) =>
    Response.json({
      value: url.includes("/beta/") ? "Beta result" : "Alpha result",
    }),
  );
  vi.stubGlobal("fetch", fetchContent);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(source: Partial<Source>, inline = false) {
  await React.act(async () => {
    root.render(
      <SWRConfig value={{ provider: () => cache }}>
        <CellOutputPreview
          output={output(source)}
          fallback="Summary"
          inline={inline}
        />
      </SWRConfig>,
    );
  });
}

describe("visible output samples", () => {
  it("only reads visible rows and reuses the bounded response for the same workspace and artifact", async () => {
    let visibility: (visible: boolean) => void = () => {
      throw new Error("Missing observer");
    };
    let disconnected = false;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(fn: (entries: { isIntersecting: boolean }[]) => void) {
          visibility = (isIntersecting) => fn([{ isIntersecting }]);
        }
        observe() {}
        disconnect() {
          disconnected = true;
        }
      },
    );
    await render({});
    expect(fetchContent).not.toHaveBeenCalled();
    await React.act(async () => visibility(true));
    expect(host.textContent).toBe("Alpha result");
    expect(fetchContent.mock.calls[0]?.[0]).toBe(
      artifacts.artifactInlineContentUrl("workspace", "alpha"),
    );
    await React.act(async () => visibility(false));
    await React.act(async () => visibility(true));
    await render({}, true);
    expect(host.textContent).toBe("Alpha result");
    expect(fetchContent).toHaveBeenCalledTimes(1);
    await render({ workspaceId: "another" }, true);
    expect(fetchContent).toHaveBeenCalledTimes(2);
    expect(disconnected).toBe(false);
    await React.act(async () => root.render(null));
    expect(disconnected).toBe(true);
  });

  it("leaves reading to the preview queue when the app has its own fetcher", async () => {
    const appFetcher = vi.fn(async () => null);

    await React.act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => cache, fetcher: appFetcher }}>
          <CellOutputPreview output={output({})} fallback="Summary" />
        </SWRConfig>,
      );
    });

    expect(host.textContent).toContain("Alpha result");
    expect(appFetcher).not.toHaveBeenCalled();
  });

  it("samples just the first two text collection members and only the first when inline", async () => {
    const source = { refs: refs(["alpha", "beta", "gamma", "delta"]) };
    await render(source);
    expect(
      host.querySelector('[data-output-preview="collection"]')?.textContent,
    ).toBe("Alpha resultBeta result");
    expect(fetchContent).toHaveBeenCalledTimes(2);
    await render(source, true);
    expect(host.textContent).toBe("Alpha result");
    expect(fetchContent).toHaveBeenCalledTimes(2);
  });

  it("uses a small table page and puts the arrow in the same middle grid cell for each pair", async () => {
    const getPage = vi
      .spyOn(artifacts, "getArtifactTablePage")
      .mockResolvedValue({
        total_rows: 1500,
        total_columns: 12,
        limit: 2,
        offset: 0,
        column_offset: 0,
        column_limit: 2,
        columns: ["old", "new"].map((id) => ({
          id,
          title: id,
          value_type: "text",
        })),
        rows: [
          ["A long name", "B"],
          ["C", "A longer name"],
        ].map(([left, right]) => ({
          old: { display: left!, truncated: false },
          new: { display: right!, truncated: false },
        })),
      });
    const source = { kind: "table", columnPair: ["old", "new"] } as const;
    await render(source);
    expect(getPage).toHaveBeenCalledWith(
      "workspace",
      "alpha",
      0,
      2,
      ["old", "new"],
      48,
      expect.any(AbortSignal),
    );
    const arrows = Array.from(host.querySelectorAll("[data-output-arrow]"));
    expect(arrows).toHaveLength(2);
    for (const arrow of arrows)
      expect(arrow.parentElement?.children[1]).toBe(arrow);
    await render(source, true);
    expect(host.textContent).toBe("A long name → B");
    expect(getPage).toHaveBeenCalledTimes(1);
    expect(fetchContent).not.toHaveBeenCalled();
  });

  it("keeps image previews static and replaces failed thumbnails with the human label", async () => {
    await render({ kind: "image", thumbnails: ["/thumbnail?id=alpha"] });
    const picture = host.querySelector("img");
    expect(picture?.getAttribute("src")).toBe("/thumbnail?id=alpha");
    await React.act(async () => {
      picture?.dispatchEvent(new Event("error"));
    });
    expect(host.textContent).toBe("Summary");
    expect(host.querySelector("img")).toBeNull();
    expect(fetchContent).not.toHaveBeenCalled();
  });

  it("requests only the shared frame for a visible map, never a renderer for a capsule", async () => {
    const request = vi
      .spyOn(frames, "requestMapFrame")
      .mockImplementation(() => () => {});
    const read = vi.spyOn(frames, "readMapFrame").mockReturnValue(undefined);
    await render({ kind: "map" }, true);
    expect(request).not.toHaveBeenCalled();
    await render({ kind: "map" });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace",
        artifactId: "alpha",
      }),
    );
    read.mockReturnValue("blob:test-frame");
    await render({ kind: "map" });
    expect(host.querySelector("img")?.getAttribute("src")).toBe(
      "blob:test-frame",
    );
    expect(fetchContent).not.toHaveBeenCalled();
  });

  it("falls back silently for inaccessible and binary artifacts", async () => {
    await render({ kind: "file" });
    expect(fetchContent).not.toHaveBeenCalled();
    fetchContent.mockResolvedValue(new Response(null, { status: 403 }));
    await render({ kind: "text" });
    expect(host.textContent).toBe("Summary");
    expect(host.querySelector("[data-output-preview=metadata]")).not.toBeNull();
    expect(fetchContent).toHaveBeenCalledTimes(1);
  });
});
