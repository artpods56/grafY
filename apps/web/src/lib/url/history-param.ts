/**
 * One URL query parameter owned by one writer, through the native History API
 * (which Next keeps in step with `useSearchParams`). The shell's `focus`,
 * `review` and `settings` params all follow the same rules, generalised from
 * `use-card-focus.ts`:
 *
 * - Opening (the param was absent) pushes one history entry, so Back closes it.
 * - Changing the value while open replaces that entry.
 * - Closing goes back over the entry this writer pushed. When the page was
 *   loaded with the param already set (a shared link), or Back/Forward has moved
 *   over the entry since, there is no entry of ours to pop, so closing replaces.
 * - Every write starts from the current `location.href`, so params, path and
 *   hash it does not own pass through untouched.
 * - Back is asynchronous: until its `popstate` arrives, `location` still shows
 *   the entry being left. A write made in that gap (close, then open another
 *   value in the same handler) is held and made once Back lands, so it is not
 *   written onto the entry that Back is about to leave.
 *
 * `planHistoryParamWrite` is the pure decision; `createHistoryParamWriter` runs
 * it against `window` and remembers whether the top entry is its own.
 */

/** Params to set alongside a write: a string sets one, `null` removes it. */
export type HistoryParamUpdate = Readonly<Record<string, string | null>>;

export type HistoryParamWrite =
  | { readonly kind: "push"; readonly url: string }
  | { readonly kind: "replace"; readonly url: string }
  | { readonly kind: "back" }
  | { readonly kind: "none" };

/**
 * What a writer did: a planned write, or `deferred` when its own Back is still
 * in flight and the write is held until it lands.
 */
export type HistoryParamWriteResult =
  HistoryParamWrite | { readonly kind: "deferred" };

/** Whether `param` is present with a non-empty value in `href`. */
export function hasHistoryParam(href: string, param: string): boolean {
  return Boolean(new URL(href).searchParams.get(param));
}

/**
 * The same-origin URL (path, query and hash) of `href` with `update` applied.
 * Params not named in `update` keep their values and order.
 */
export function hrefWithParams(
  href: string,
  update: HistoryParamUpdate,
): string {
  const url = new URL(href);
  for (const [name, value] of Object.entries(update)) {
    if (value === null) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
  }
  const query = url.searchParams.toString();
  return `${url.pathname}${query ? `?${query}` : ""}${url.hash}`;
}

function relativeHref(href: string): string {
  const url = new URL(href);
  return `${url.pathname}${url.search}${url.hash}`;
}

export type HistoryParamWriteInput = {
  /** The current `location.href`. */
  readonly href: string;
  /** The param this writer owns. */
  readonly param: string;
  /** Its next value; `null` closes it. */
  readonly value: string | null;
  /** Companion params written in the same entry (`output`, `item`), or removed. */
  readonly also?: HistoryParamUpdate;
  /** Whether the current entry is one this writer pushed. */
  readonly ownsEntry: boolean;
  /**
   * Open by replacing the current entry instead of pushing one: Review opened
   * over the focus view takes the focus entry's place (§2.3 rule 2), so Back
   * lands on the plain canvas and never reopens focus.
   */
  readonly openByReplace?: boolean;
};

/** Which history call a write makes. Pure. */
export function planHistoryParamWrite({
  href,
  param,
  value,
  also = {},
  ownsEntry,
  openByReplace = false,
}: HistoryParamWriteInput): HistoryParamWrite {
  const wasOpen = hasHistoryParam(href, param);
  const opening = value !== null && value !== "";
  // The owned param first, so a new entry reads `?review=…&output=…&item=…`.
  const url = hrefWithParams(href, {
    [param]: opening ? value : null,
    ...also,
  });

  if (opening && !wasOpen && !openByReplace) return { kind: "push", url };
  if (!opening && wasOpen && ownsEntry) return { kind: "back" };
  if (url === relativeHref(href)) return { kind: "none" };
  return { kind: "replace", url };
}

/** The slice of `window` a writer uses, so a test can hand it a fake. */
export type HistoryParamEnvironment = {
  readonly location: { readonly href: string };
  readonly history: Pick<History, "pushState" | "replaceState" | "back">;
  addEventListener(type: "popstate", listener: () => void): void;
  removeEventListener(type: "popstate", listener: () => void): void;
};

/** How an opening write takes its entry. */
export type HistoryParamWriteOptions = {
  /**
   * Open by replacing the current entry, which another writer pushed (focus).
   * `adopt` says whether that entry was pushed in this session: then it
   * becomes this writer's, and closing goes back over it; otherwise closing
   * replaces, as for a page loaded with the param.
   */
  readonly replace?: { readonly adopt: boolean };
};

export type HistoryParamWriter = {
  /** Opens, changes or closes the param (`null`), and returns the call it made. */
  write(
    value: string | null,
    also?: HistoryParamUpdate,
    options?: HistoryParamWriteOptions,
  ): HistoryParamWriteResult;
  /** Whether the current history entry is one this writer pushed. */
  ownsEntry(): boolean;
  /** Stops listening for Back and Forward. */
  dispose(): void;
};

/**
 * A writer for one param. Create it once per owner (in an effect, with
 * `window`), and dispose it when the owner unmounts.
 */
export function createHistoryParamWriter(
  param: string,
  environment: HistoryParamEnvironment = window,
): HistoryParamWriter {
  let owned = false;
  let backPending = false;
  let held: {
    value: string | null;
    also?: HistoryParamUpdate;
    options?: HistoryParamWriteOptions;
  } | null = null;

  // Back or Forward moved over our entry: it is no longer ours to pop. When it
  // is the Back this writer started, make the write held behind it.
  const onPopState = () => {
    owned = false;
    if (!backPending) return;
    backPending = false;
    const next = held;
    held = null;
    if (next) write(next.value, next.also, next.options);
  };
  environment.addEventListener("popstate", onPopState);

  function write(
    value: string | null,
    also?: HistoryParamUpdate,
    options?: HistoryParamWriteOptions,
  ): HistoryParamWriteResult {
    if (backPending) {
      held = { value, also, options };
      return { kind: "deferred" };
    }
    const wasOpen = hasHistoryParam(environment.location.href, param);
    const plan = planHistoryParamWrite({
      href: environment.location.href,
      param,
      value,
      also,
      ownsEntry: owned,
      openByReplace: options?.replace !== undefined,
    });
    switch (plan.kind) {
      case "push":
        environment.history.pushState(null, "", plan.url);
        owned = true;
        break;
      case "back":
        owned = false;
        backPending = true;
        environment.history.back();
        break;
      case "replace":
        environment.history.replaceState(null, "", plan.url);
        // Changing the value keeps the entry ours; closing by replace leaves
        // no entry of ours on top. Opening by replace takes the entry over
        // when the writer that pushed it says it may.
        if (value === null || value === "") owned = false;
        else if (!wasOpen && options?.replace) owned = options.replace.adopt;
        break;
      case "none":
        break;
    }
    return plan;
  }

  return {
    write,
    ownsEntry: () => owned,
    dispose() {
      environment.removeEventListener("popstate", onPopState);
    },
  };
}
