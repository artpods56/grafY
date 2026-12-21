import { useMemo } from "react";
import useSWR, { useSWRConfig } from "swr";
import type { SavedGraphOrigin } from "@/lib/api/contract";
import { artifactInlineContentUrl } from "@/lib/api/artifacts";
import { imagePath, getImageInfo } from "@/lib/api/images";
import type { WorkflowNode, WorkflowEdge } from "../../authoring/types";
import { fetchTiffWindow } from "../../artifacts/use-tiff-window";
import {
  readKey,
  tiffWindowInputs,
  type WindowRead,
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
  const { data } = useSWR<WindowSizes>(
    reads.length ? ["crop-sizes", workspaceId, reads] : null,
    async () => {
      const sizes = new Map<string, { width: number; height: number }>();
      async function read(item: WindowRead) {
        if (item.page !== undefined) {
          const { width, height } = await getImageInfo(
            imagePath(workspaceId, item.id),
            item.page,
          );
          sizes.set(readKey(item), { width, height });
          return;
        }
        const url = artifactInlineContentUrl(workspaceId, item.id);
        const descriptor =
          cache.get(url)?.data ??
          (await mutate(url, fetchTiffWindow(url), { revalidate: false }));
        if (descriptor) sizes.set(readKey(item), descriptor.window);
      }
      // Keep a mapped sequence from occupying every browser connection.
      for (let i = 0; i < reads.length; i += 6)
        await Promise.allSettled(reads.slice(i, i + 6).map(read));
      return sizes;
    },
    { keepPreviousData: false, revalidateOnFocus: false },
  );
  return useMemo(
    () =>
      data ?? new Map(reads.map((item) => [readKey(item), "loading" as const])),
    [data, reads],
  );
}
