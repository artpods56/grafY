/**
 * A word diff for Compare (§7.6), pure and dependency-free: Myers' O(ND)
 * shortest edit script over word and whitespace tokens. Insertions are what
 * the newer text added, deletions what it dropped.
 */

export type DiffKind = "same" | "insert" | "delete";

export interface DiffSegment {
  readonly kind: DiffKind;
  readonly text: string;
}

/**
 * Past this many edits the texts share too little to be worth aligning: the
 * diff gives up and shows the old text dropped and the new one added.
 */
export const MAX_DIFF_EDITS = 2000;

/** Words and the whitespace between them, in order; joined they are `text`. */
export function wordTokens(text: string): string[] {
  return text.match(/\s+|[^\s]+/g) ?? [];
}

interface Op {
  readonly kind: DiffKind;
  readonly token: string;
}

/** The shortest edit script from `a` to `b`, token by token. */
export function diffTokens(
  a: readonly string[],
  b: readonly string[],
  maxEdits = MAX_DIFF_EDITS,
): Op[] {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, maxEdits);
  const offset = n + m + 1;
  const v = new Int32Array(2 * offset + 1);
  // trace[d] holds v[k] for k in -d..d once round d is done.
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
          ? v[offset + k + 1]!
          : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    trace.push(v.slice(offset - d, offset + d + 1));
  }
  if (found < 0) {
    return [
      ...a.map((token) => ({ kind: "delete" as const, token })),
      ...b.map((token) => ({ kind: "insert" as const, token })),
    ];
  }

  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d -= 1) {
    const previous = trace[d - 1]!;
    const at = (k: number) => previous[k + d - 1]!;
    const k = x - y;
    const prevK =
      k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ kind: "same", token: a[x - 1]! });
      x -= 1;
      y -= 1;
    }
    if (prevK === k + 1) {
      ops.push({ kind: "insert", token: b[prevY]! });
    } else {
      ops.push({ kind: "delete", token: a[prevX]! });
    }
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    ops.push({ kind: "same", token: a[x - 1]! });
    x -= 1;
    y -= 1;
  }
  return ops.reverse();
}

/**
 * The word diff from `earlier` to `now`, as runs of kept, dropped and added
 * text. Within a changed run the dropped words come before the added ones,
 * and a lone space between two changes joins them, so "a b c" → "a x y c"
 * reads as one change, not three.
 */
export function wordDiff(earlier: string, now: string): DiffSegment[] {
  const ops = diffTokens(wordTokens(earlier), wordTokens(now));
  // Group changes between kept words; whitespace kept between changes joins.
  const segments: DiffSegment[] = [];
  let removed = "";
  let added = "";
  const flush = () => {
    if (removed) segments.push({ kind: "delete", text: removed });
    if (added) segments.push({ kind: "insert", text: added });
    removed = "";
    added = "";
  };
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index]!;
    if (op.kind === "delete") {
      removed += op.token;
      continue;
    }
    if (op.kind === "insert") {
      added += op.token;
      continue;
    }
    const inChange = removed !== "" || added !== "";
    const next = ops[index + 1];
    if (inChange && /^\s+$/.test(op.token) && next && next.kind !== "same") {
      removed += op.token;
      added += op.token;
      continue;
    }
    flush();
    const last = segments.at(-1);
    if (last?.kind === "same") {
      segments[segments.length - 1] = {
        kind: "same",
        text: last.text + op.token,
      };
    } else {
      segments.push({ kind: "same", text: op.token });
    }
  }
  flush();
  return segments;
}

/** Whether the diff found any change at all. */
export function hasChanges(segments: readonly DiffSegment[]): boolean {
  return segments.some((segment) => segment.kind !== "same");
}
