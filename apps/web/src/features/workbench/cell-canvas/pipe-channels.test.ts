import { describe, expect, it } from "vitest";

import { splitPipeChannels, type ChannelPipe } from "./pipe-channels";

function route(
  id: string,
  points: readonly [number, number][],
  sourceKey: string | undefined = "source:output",
): ChannelPipe {
  return {
    id,
    sourceKey,
    points: points.map(([x, y]) => ({ x, y })),
  };
}

describe("pipe channels", () => {
  it("extracts one common stem and leaves individually selectable tails", () => {
    const result = splitPipeChannels([
      route("upper", [
        [0, 0],
        [50, 0],
        [50, -30],
      ]),
      route("lower", [
        [0, 0],
        [50, 0],
        [50, 40],
      ]),
    ]);

    expect(result.channels).toEqual([
      {
        pipeIds: ["upper", "lower"],
        points: [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
        ],
      },
    ]);
    expect(result.branches).toEqual(
      new Map([
        [
          "upper",
          [
            { x: 50, y: 0 },
            { x: 50, y: -30 },
          ],
        ],
        [
          "lower",
          [
            { x: 50, y: 0 },
            { x: 50, y: 40 },
          ],
        ],
      ]),
    );
  });

  it("branches recursively when a subset keeps sharing a route", () => {
    const result = splitPipeChannels([
      route("top", [
        [0, 0],
        [40, 0],
        [40, -30],
      ]),
      route("middle", [
        [0, 0],
        [40, 0],
        [40, 50],
        [80, 50],
      ]),
      route("bottom", [
        [0, 0],
        [40, 0],
        [40, 50],
        [20, 50],
      ]),
    ]);

    expect(result.channels).toEqual([
      {
        pipeIds: ["top", "middle", "bottom"],
        points: [
          { x: 0, y: 0 },
          { x: 40, y: 0 },
        ],
      },
      {
        pipeIds: ["middle", "bottom"],
        points: [
          { x: 40, y: 0 },
          { x: 40, y: 50 },
        ],
      },
    ]);
    expect(result.branches.get("top")).toEqual([
      { x: 40, y: 0 },
      { x: 40, y: -30 },
    ]);
    expect(result.branches.get("middle")).toEqual([
      { x: 40, y: 50 },
      { x: 80, y: 50 },
    ]);
    expect(result.branches.get("bottom")).toEqual([
      { x: 40, y: 50 },
      { x: 20, y: 50 },
    ]);
  });

  it("splits when one route turns while another continues straight", () => {
    const result = splitPipeChannels([
      route("straight", [
        [0, 0],
        [100, 0],
      ]),
      route("turn", [
        [0, 0],
        [40, 0],
        [40, 50],
      ]),
    ]);

    expect(result.channels[0]).toEqual({
      pipeIds: ["straight", "turn"],
      points: [
        { x: 0, y: 0 },
        { x: 40, y: 0 },
      ],
    });
    expect(result.branches.get("straight")).toEqual([
      { x: 40, y: 0 },
      { x: 100, y: 0 },
    ]);
  });

  it("does not consume a pipe whose endpoint lies on the shared stretch", () => {
    const result = splitPipeChannels([
      route("ends", [
        [0, 0],
        [40, 0],
      ]),
      route("continues", [
        [0, 0],
        [40, 0],
        [40, 50],
      ]),
    ]);

    expect(result.channels).toEqual([]);
    expect(result.branches).toEqual(new Map());
  });

  it("does not join crossings, different starts, directions, or sources", () => {
    const result = splitPipeChannels([
      route("east", [
        [0, 0],
        [30, 0],
        [30, 30],
      ]),
      route("south", [
        [0, 0],
        [0, 30],
        [30, 30],
      ]),
      route("other-start", [
        [10, 0],
        [30, 0],
        [30, -30],
      ]),
      route(
        "other-source",
        [
          [0, 0],
          [30, 0],
          [30, -30],
        ],
        "other:output",
      ),
      {
        ...route("unkeyed", [
          [0, 0],
          [30, 0],
          [30, -30],
        ]),
        sourceKey: undefined,
      },
    ]);

    expect(result.channels).toEqual([]);
    expect(result.branches).toEqual(new Map());
  });

  it("skips non-orthogonal paths and leaves its inputs unchanged", () => {
    const pipes = [
      route("north", [
        [0, 0],
        [10, 10],
        [20, 20],
        [20, 0],
      ]),
      route("south", [
        [0, 0],
        [20, 20],
        [40, 20],
      ]),
    ];
    const before = structuredClone(pipes);

    const result = splitPipeChannels(pipes);

    expect(result.channels).toEqual([]);
    expect(result.branches).toEqual(new Map());
    expect(pipes).toEqual(before);
  });
});
