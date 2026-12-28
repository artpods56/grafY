import { expect, it } from "vitest";

import { runEffectSequence } from "@/lib/state/effect-reducer";
import { reduceCollectionDrag } from "./collection-drag";

it.each([
  { from: 0, index: 3, side: "above", to: 2 },
  { from: 0, index: 3, side: "below", to: 3 },
  { from: 3, index: 0, side: "above", to: 0 },
  { from: 3, index: 0, side: "below", to: 1 },
] as const)(
  "moves row $from $side row $index on drop",
  ({ from, index, side, to }) => {
    const target = { index, side };

    const result = runEffectSequence(reduceCollectionDrag, { kind: "idle" }, [
      { type: "start", id: "member", from },
      { type: "over", target },
      { type: "drop", target },
      { type: "end" },
    ]);

    expect(result.effects).toEqual([{ type: "move", to }]);
    expect(result.state).toEqual({ kind: "idle" });
  },
);

it.each([
  { index: 0, side: "below" },
  { index: 1, side: "above" },
  { index: 1, side: "below" },
  { index: 2, side: "above" },
] as const)("clears the marker for a no-op $side row $index", (target) => {
  const start = {
    kind: "dragging",
    id: "b",
    from: 1,
    target: { index: 2, side: "below" },
  } as const;

  const over = runEffectSequence(reduceCollectionDrag, start, [
    { type: "over", target },
  ]);

  expect(over.state).toEqual({ ...start, target: null });
  expect(over.effects).toEqual([]);

  const drop = runEffectSequence(reduceCollectionDrag, over.state, [
    { type: "drop", target },
  ]);

  expect(drop.state).toEqual({ kind: "idle" });
  expect(drop.effects).toEqual([]);
});
