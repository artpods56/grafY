import { useMemo } from "react";
import useSWR, { useSWRConfig } from "swr";
import type { SavedGraphOrigin } from "@/lib/api/contract";
import { artifactInlineContentUrl } from "@/lib/api/artifacts";
import { imagePath, getImageInfo } from "@/lib/api/images";
import type { WorkflowNode, WorkflowEdge } from "../../authoring/types";
import { fetchVirtualRaster } from "../../artifacts/virtual-raster";
import {
  readKey,
  effectiveSize,
  tiffWindowInputs,
  type WindowRead,
  type WindowSize,
  type WindowSizes,
} from "../../execution/tiff-window-inputs";

/** Only read materialized inputs used by Single crop. Unknown sizes remain a runtime check. */
export function useTiffWindowSizes(
  workspaceId: string,
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  origins: readonly SavedGraphOrigin[],
) {
  const { cache, mutate } = useSWRConfig();
  const reads = useMemo(() => {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const unique = new Map<string, WindowRead>();
    for (const node of nodes)
      for (const item of tiffWindowInputs(node, byId, edges, origins))
        if ("id" in item) unique.set(readKey(item), item);
    return [...unique.values()];
  }, [edges, nodes, origins]);
  const { data, mutate: retry } = useSWR<WindowSizes>(
    reads.length ? ["crop-sizes", workspaceId, reads] : null,
    async () => {
      const sizes = new Map<string, WindowSize>();
      async function read(item: WindowRead): Promise<WindowSize | undefined> {
        if (item.virtual) {
          const url = artifactInlineContentUrl(workspaceId, item.id);
          const descriptor =
            cache.get(url)?.data ??
            (await mutate(url, fetchVirtualRaster(url), { revalidate: false }));
          if (!descriptor) return undefined;
          if (descriptor.window)
            return effectiveSize(descriptor.window, item.splits);
        }
        if (item.page === undefined) return "deferred";
        const { width, height } = await getImageInfo(
          imagePath(workspaceId, item.id),
          item.page,
        );
        if (
          !Number.isSafeInteger(width) ||
          !Number.isSafeInteger(height) ||
          width < 1 ||
          height < 1
        )
          return undefined;
        return effectiveSize({ width, height }, item.splits);
      }
      // Keep a mapped sequence from occupying every browser connection.
      for (let i = 0; i < reads.length; i += 6) {
        const batch = reads.slice(i, i + 6);
        const results = await Promise.allSettled(batch.map(read));
        batch.forEach((item, index) => {
          const result = results[index];
          sizes.set(
            readKey(item),
            result?.status === "fulfilled" && result.value
              ? result.value
              : "failed",
          );
        });
      }
      return sizes;
    },
    // Each read builds a new Map. SWR’s default comparison misses changed entries.
    { keepPreviousData: false, revalidateOnFocus: false, compare: Object.is },
  );
  const windowSizes = useMemo(
    () =>
      data ?? new Map(reads.map((item) => [readKey(item), "loading" as const])),
    [data, reads],
  );
  return { windowSizes, retry };
}
