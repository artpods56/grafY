import { unstable_serialize, type useSWRConfig } from "swr";

export type PreviewCache = Pick<
  ReturnType<typeof useSWRConfig>,
  "cache" | "mutate"
>;

type CacheKey = string | readonly unknown[];

export function cachedData<T>(
  { cache }: PreviewCache,
  key: CacheKey,
): T | undefined {
  return cache.get(unstable_serialize(key))?.data;
}

export function isCached(swr: PreviewCache, key: CacheKey): boolean {
  return cachedData(swr, key) !== undefined;
}

/**
 * Reads immutable content into the SWR cache under the key a renderer reads,
 * so the renderer mounts with it. What is cached already is not asked for.
 */
export async function warmCache<K extends CacheKey, T>(
  swr: PreviewCache,
  key: K,
  fetcher: (key: K, options: { readonly signal: AbortSignal }) => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  const cached = cachedData<T>(swr, key);
  if (cached !== undefined) return cached;
  const data = await fetcher(key, { signal });
  signal.throwIfAborted();
  await swr.mutate(key, data, { revalidate: false });
  return data;
}
