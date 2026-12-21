import useSWR from "swr";
import { getImageInfo, imagePath } from "@/lib/api/images";

export function useImageInfo(
  workspaceId: string,
  artifactId: string | undefined,
  page: number,
) {
  return useSWR(
    artifactId
      ? (["image-info", imagePath(workspaceId, artifactId), page] as const)
      : null,
    ([, path, index]) => getImageInfo(path, index),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      revalidateIfStale: false,
      shouldRetryOnError: false,
    },
  );
}
