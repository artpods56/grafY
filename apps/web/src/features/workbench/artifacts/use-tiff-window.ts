import useSWR from "swr";
import { artifactInlineContentUrl } from "@/lib/api/artifacts";
import { decodeTiffWindow } from "./tiff-window";

export async function fetchTiffWindow(url: string) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error("Could not load TIFF window.");
  const descriptor = decodeTiffWindow(await response.json());
  if (!descriptor) throw new Error("Invalid TIFF window.");
  return descriptor;
}

export function useTiffWindow(workspaceId: string, id?: string) {
  return useSWR(
    id ? artifactInlineContentUrl(workspaceId, id) : null,
    fetchTiffWindow,
    {
      keepPreviousData: false,
      revalidateIfStale: false,
      revalidateOnFocus: false,
    },
  );
}
