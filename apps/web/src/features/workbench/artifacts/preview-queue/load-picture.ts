const MAX_PICTURES = 512;
const loaded = new Set<string>();

/** Remember successful URLs without keeping every decoded image alive. */
export function isPictureCached(url: string): boolean {
  return loaded.has(url);
}

/**
 * Loads and decodes a picture, so the `<img>` that shows it paints at once.
 * Aborting drops the request.
 */
export function loadPicture(
  url: string,
  signal: AbortSignal,
): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const picture = new Image();
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      picture.onload = null;
      picture.onerror = null;
    };
    const onAbort = () => {
      cleanup();
      picture.src = "";
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort);
    picture.onload = async () => {
      // A loaded image can still paint if the browser declines to decode early.
      if (picture.decode) await picture.decode().catch(() => {});
      if (signal.aborted) return;
      cleanup();
      loaded.add(url);
      if (loaded.size > MAX_PICTURES)
        loaded.delete(loaded.values().next().value!);
      resolve(picture);
    };
    picture.onerror = () => {
      cleanup();
      reject(new Error("The picture could not load."));
    };
    picture.src = url;
  });
}

export function pictureKey(url: string): string {
  return `picture:${url}`;
}
