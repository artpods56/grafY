/** Keep the remaining visible time for standing and one-off notices. */
export interface NoticeSlot {
  readonly id: string;
  readonly revision: string;
  readonly duration: number;
  readonly visible: boolean;
}

type Countdown = { readonly revision: string } & (
  | { readonly state: "paused"; readonly remaining: number }
  | { readonly state: "running"; readonly deadline: number }
);

export type NoticeStack = ReadonlyMap<string, Countdown>;

export function reduceNoticeStack(
  previous: NoticeStack,
  { slots, now }: { slots: readonly NoticeSlot[]; now: number },
): NoticeStack {
  const next = new Map<string, Countdown>();
  for (const { id, revision, duration, visible } of slots) {
    const prior = previous.get(id);
    let remaining = duration;
    if (prior?.revision === revision) {
      remaining =
        prior.state === "running"
          ? Math.max(0, prior.deadline - now)
          : prior.remaining;
    }
    next.set(
      id,
      !visible
        ? { state: "paused", revision, remaining }
        : { state: "running", revision, deadline: now + remaining },
    );
  }
  return next;
}
