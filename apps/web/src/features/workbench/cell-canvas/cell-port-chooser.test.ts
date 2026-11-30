// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
  findWireTarget,
  type CellConnectionEnds,
} from "./cell-canvas-interaction-reducer";
import {
  cellPortKey,
  portAnchorCenter,
  type CellCardModel,
  type CellPort,
} from "./cell-model";
import { portChooserSources } from "./cell-port-chooser";

function port(
  id: string,
  direction: CellPort["direction"],
  rowOffset = 1,
): CellPort {
  return {
    id,
    name: id,
    direction,
    rowOffset,
    artifactTypeId: "scalar.text@1",
    shape: "one",
  };
}

function card(
  id: string,
  col: number,
  ports: CellPort[],
  row = 0,
): CellCardModel {
  return {
    id,
    title: id.toUpperCase(),
    subtitle: "",
    kind: "operator",
    col,
    row,
    widthCells: 10,
    heightCells: 8,
    ports,
  };
}

const source = card("src", 0, [port("in", "input"), port("text", "output")]);
const near = card("near", 14, [port("prompt", "input"), port("out", "output")]);
// Far off any screen: only the chooser reaches it without a long drag.
const far = card(
  "far",
  400,
  [port("doc", "input"), port("note", "input", 2)],
  300,
);
const cards = [far, source, near];

describe("portChooserSources", () => {
  it("lists each port with the opposite-direction ports on other cards, nearest card first", () => {
    const sources = portChooserSources(
      source,
      cards,
      {},
      undefined,
      new Map(),
      [],
    );

    expect(sources.map((entry) => entry.port.id)).toEqual(["in", "text"]);
    const output = sources[1]!;
    expect(output.targetCount).toBe(3);
    expect(output.cards.map((entry) => entry.card.id)).toEqual(["near", "far"]);
    expect(output.cards[1]!.targets.map((target) => target.ends)).toEqual([
      {
        sourceCardId: "src",
        sourcePortId: "text",
        targetCardId: "far",
        targetPortId: "doc",
      },
      {
        sourceCardId: "src",
        sourcePortId: "text",
        targetCardId: "far",
        targetPortId: "note",
      },
    ]);
    // An input is fed: the chosen card is the pipe's target.
    expect(sources[0]!.cards[0]!.targets[0]!.ends).toEqual({
      sourceCardId: "near",
      sourcePortId: "out",
      targetCardId: "src",
      targetPortId: "in",
    });
  });

  it("offers only what the drag's own validity check accepts", () => {
    const canConnect = (ends: CellConnectionEnds) =>
      ends.targetPortId !== "doc";
    const output = portChooserSources(
      source,
      cards,
      {},
      canConnect,
      new Map(),
      [],
    )[1]!;

    expect(output.targetCount).toBe(2);
    expect(
      output.cards.flatMap((entry) => entry.targets.map((t) => t.port.id)),
    ).toEqual(["prompt", "note"]);

    // The drag refuses the same port when the cursor sits right on it.
    const doc = far.ports[0]!;
    expect(
      findWireTarget(
        "src",
        source.ports[1]!,
        portAnchorCenter(far, doc, false),
        cards,
        {},
        false,
        canConnect,
      ),
    ).toBeNull();
    expect(
      findWireTarget(
        "src",
        source.ports[1]!,
        portAnchorCenter(far, doc, false),
        cards,
        {},
        false,
        undefined,
      )?.port.id,
    ).toBe("doc");
  });

  it("marks ports that already carry a pipe", () => {
    const connected = new Map([
      ["near", new Set([cellPortKey("input", "prompt")])],
    ]);
    const output = portChooserSources(
      source,
      cards,
      {},
      undefined,
      connected,
      [],
    )[1]!;

    expect(output.connected).toBe(false);
    expect(output.cards[0]!.targets[0]!.connected).toBe(true);
    expect(output.cards[0]!.targets[0]!.piped).toBe(false);
  });

  it("marks the pipe that is already laid, and only that one", () => {
    const output = portChooserSources(source, cards, {}, undefined, new Map(), [
      {
        id: "p1",
        sourceCardId: "src",
        sourcePortId: "text",
        targetCardId: "far",
        targetPortId: "note",
      },
    ])[1]!;

    const far = output.cards[1]!.targets;
    expect(far.map((target) => [target.port.id, target.piped])).toEqual([
      ["doc", false],
      ["note", true],
    ]);
  });
});
