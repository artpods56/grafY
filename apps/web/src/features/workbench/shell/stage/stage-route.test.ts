import { describe, expect, it } from "vitest";

import { hrefWithParams } from "@/lib/url/history-param";

import { reduceStage } from "./stage-layout-reducer";
import {
  parseStageUrl,
  parseStageViewId,
  planStageUrlWrite,
  serializeStageUrl,
  stageUrlOpen,
} from "./stage-route";
import type { StageView } from "./stage-types";
import {
  presentationToStageView,
  type SavedPresentationView,
} from "./stage-views-adapter";

const ORIGIN = "http://grafy.invalid";
const START = `${ORIGIN}/workspaces/t/projects/p?graph=g1`;

function params(search: string): URLSearchParams {
  return new URLSearchParams(search);
}

function apply(href: string, view: StageView | null): string {
  return hrefWithParams(href, serializeStageUrl(view));
}

function parseApplied(
  href: string,
  resolve?: (id: string) => "card" | "node",
): StageView | null {
  return parseStageUrl(new URL(href, ORIGIN).searchParams, resolve);
}

function roundTrip(
  search: string,
  resolve?: (id: string) => "card" | "node",
): StageView | null {
  const first = parseStageUrl(params(search), resolve);
  return parseApplied(apply(START, first), resolve);
}

describe("parseStageUrl", () => {
  it("round-trips one pane and a default row of two through the history helper", () => {
    const single = parseStageUrl(params("pane=card:a"));
    expect(single).toMatchObject({
      id: "stage",
      activePaneId: "p0",
      maximizedPaneId: null,
      coordinator: null,
      root: { kind: "leaf", paneId: "p0" },
    });
    expect(single?.panes.p0?.source).toEqual({ kind: "card", cardId: "a" });
    expect(serializeStageUrl(single).pane).toBe("card:a");
    expect(serializeStageUrl(single).layout).toBeNull();
    expect(roundTrip("pane=card:a")).toEqual(single);

    const pair = parseStageUrl(params("pane=card:a,node:b"));
    expect(pair?.root).toMatchObject({
      kind: "split",
      id: "s0",
      axis: "row",
      ratio: 0.5,
      first: { kind: "leaf", paneId: "p0" },
      second: { kind: "leaf", paneId: "p1" },
    });
    expect(pair?.panes.p1?.source).toEqual({ kind: "node", nodeId: "b" });
    expect(serializeStageUrl(pair).layout).toBeNull();
    expect(roundTrip("pane=card:a,node:b")).toEqual(pair);

    const repeated = new URLSearchParams();
    repeated.append("pane", "card:a");
    repeated.append("pane", "node:b");
    expect(parseStageUrl(repeated)).toEqual(pair);
    expect(parseStageUrl(params(repeated.toString()))).toEqual(pair);
  });

  it("round-trips a column pair and nested rows and columns", () => {
    const column = parseStageUrl(params("pane=card:a,node:b&layout=c(0,1)"));
    expect(column?.root).toMatchObject({
      kind: "split",
      axis: "col",
      first: { kind: "leaf", paneId: "p0" },
      second: { kind: "leaf", paneId: "p1" },
    });
    expect(serializeStageUrl(column).layout).toBe("c(0,1)");
    expect(roundTrip("pane=card:a,node:b&layout=c(0,1)")).toEqual(column);
    expect(parseStageUrl(params("pane=card:a,node:b&layout=c(0, 1)"))).toEqual(
      column,
    );

    const swapped = parseStageUrl(params("pane=card:a,node:b&layout=r(1,0)"));
    expect(swapped?.root).toMatchObject({
      first: { kind: "leaf", paneId: "p1" },
      second: { kind: "leaf", paneId: "p0" },
    });
    expect(serializeStageUrl(swapped).layout).toBe("r(1,0)");
    expect(roundTrip("pane=card:a,node:b&layout=r(1,0)")).toEqual(swapped);

    const three = "pane=card:a,card:b,node:c&layout=c(0,r(1,2))";
    const nested = parseStageUrl(params(three));
    expect(nested?.root).toEqual({
      kind: "split",
      id: "s0",
      axis: "col",
      ratio: 0.5,
      first: { kind: "leaf", paneId: "p0" },
      second: {
        kind: "split",
        id: "s1",
        axis: "row",
        ratio: 0.5,
        first: { kind: "leaf", paneId: "p1" },
        second: { kind: "leaf", paneId: "p2" },
      },
    });
    expect(roundTrip(three)).toEqual(nested);

    const four =
      "pane=card:a,card:b,node:c,output:n:port&layout=r(0,c(1,r(2,3)))";
    const wide = parseStageUrl(params(four));
    expect(wide?.panes.p3?.source).toEqual({
      kind: "output",
      nodeId: "n",
      port: "port",
    });
    expect(serializeStageUrl(wide).layout).toBe("r(0,c(1,r(2,3)))");
    expect(roundTrip(four)).toEqual(wide);
    expect(parseStageUrl(params(four))).toEqual(parseStageUrl(params(four)));
  });

  it("keeps colons inside ids and reads an artifact, a queue, and a history id", () => {
    // The value Stage stores. URLSearchParams encodes it again on write and
    // returns this same string from get(), so %3A is still waiting to be a colon.
    const search = [
      "output:n%3A1:p%3A2:h%3A3",
      "card:a%2Cb",
      "artifact:art:scalar.text:2",
      "decision-queue:q%3A1",
    ].join(",");
    const query = new URLSearchParams();
    query.set("pane", search);
    const view = parseStageUrl(query);
    expect(view?.panes.p0?.source).toEqual({
      kind: "output",
      nodeId: "n:1",
      port: "p:2",
      historyId: "h:3",
    });
    expect(view?.panes.p1?.source).toEqual({ kind: "card", cardId: "a,b" });
    expect(view?.panes.p2?.source).toEqual({
      kind: "artifact",
      ref: {
        artifact_id: "art",
        artifact_type: "scalar.text",
        schema_version: 2,
      },
    });
    expect(view?.panes.p3?.source).toEqual({
      kind: "decision-queue",
      nodeId: "q:1",
    });
    expect(serializeStageUrl(view).pane).toBe(search);
    expect(parseApplied(apply(START, view))).toEqual(view);

    const five = parseStageUrl(
      params("pane=card:a,card:b,card:c,card:d,card:e"),
    );
    expect(Object.keys(five?.panes ?? {})).toEqual([
      "p0",
      "p1",
      "p2",
      "p3",
      "p4",
    ]);
  });

  it("brings a shared decision queue back as its own coordinator", () => {
    const queue = parseStageUrl(params("pane=decision-queue:q1,card:m1"));
    expect(queue?.coordinator).toEqual({
      kind: "decision-queue",
      nodeId: "q1",
    });
    // The layout is the URL's, so the map is still beside the queue.
    expect(queue?.root).toMatchObject({ axis: "row" });
    expect(roundTrip("pane=decision-queue:q1,card:m1")?.coordinator).toEqual({
      kind: "decision-queue",
      nodeId: "q1",
    });

    // A plain pane stays a plain view: nothing coordinates it.
    expect(parseStageUrl(params("pane=card:a"))?.coordinator).toBeNull();
    // Review owns its own coordinator, queue or not.
    const review = parseStageUrl(
      params("review=n&output=text&extra=decision-queue:q1"),
    );
    expect(review?.coordinator).toMatchObject({ kind: "sequence-review" });
  });

  it("round-trips a live-tool pane, colons in the node id included", () => {
    // `set` encodes the value again, so %3A survives until the pane token is
    // split on its own colons; the string constructor would decode it early.
    const query = new URLSearchParams();
    query.set("pane", "live-tool:t%3A1,card:m1");
    const pair = parseStageUrl(query);
    expect(pair?.panes.p0?.source).toEqual({
      kind: "live-tool",
      nodeId: "t:1",
    });
    // A live tool is not a coordinator: nothing drives the other panes.
    expect(pair?.coordinator).toBeNull();
    expect(serializeStageUrl(pair).pane).toBe("live-tool:t%3A1,card:m1");
    expect(parseApplied(apply(START, pair))).toEqual(pair);
  });

  it("drops a malformed live-tool token instead of half-parsing it", () => {
    const view = parseStageUrl(
      params("pane=live-tool:,live-tool:a:b,live-tool:t1,node:n"),
    );
    expect(view?.panes.p0?.source).toEqual({ kind: "live-tool", nodeId: "t1" });
    expect(view?.panes.p1?.source).toEqual({ kind: "node", nodeId: "n" });
    expect(view?.panes.p2).toBeUndefined();
    expect(serializeStageUrl(view).pane).toBe("live-tool:t1,node:n");
  });

  it("opens sequence review, pages, compare, history, and an extra pane", () => {
    const search =
      "review=n&output=text&item=3&compare=previous&history=h&extra=card:c";
    const view = parseStageUrl(params(search));
    expect(view?.coordinator).toEqual({
      kind: "sequence-review",
      nodeId: "n",
      port: "text",
      itemIndex: 2,
      compare: "previous",
      history: "h",
    });
    expect(view?.panes.p0?.source).toEqual({
      kind: "review-slot",
      role: "source",
    });
    expect(view?.panes.p1?.source).toEqual({
      kind: "review-slot",
      role: "output",
    });
    expect(view?.panes.p2?.source).toEqual({ kind: "card", cardId: "c" });
    expect(view?.root).toMatchObject({
      id: "s0",
      axis: "row",
      first: { id: "s1", axis: "row" },
      second: { kind: "leaf", paneId: "p2" },
    });
    expect(serializeStageUrl(view).pane).toBeNull();
    expect(serializeStageUrl(view).layout).toBeNull();
    expect(serializeStageUrl(view).extra).toBe("card:c");
    expect(serializeStageUrl(view).item).toBe("3");
    expect(roundTrip(search)).toEqual(view);

    const paged = parseStageUrl(params("review=n&output=text"));
    expect(paged?.coordinator).toMatchObject({ itemIndex: 0, compare: null });
    expect(roundTrip("review=n&output=text")).toEqual(paged);
    expect(
      parseStageUrl(params("review=n&output=text&item=0&compare=&history=")),
    ).toEqual(paged);

    const ignored = parseStageUrl(
      params("review=n&output=text&pane=card:ignored"),
    );
    expect(ignored?.panes.p2).toBeUndefined();
    expect(Object.keys(ignored?.panes ?? {})).toEqual(["p0", "p1"]);
  });

  it("reads a legacy focus link as cards or nodes, at most two", () => {
    const one = parseStageUrl(params("focus=a"));
    expect(one?.panes.p0?.source).toEqual({ kind: "card", cardId: "a" });
    expect(one?.root.kind).toBe("leaf");
    expect(roundTrip("focus=a")).toEqual(one);

    const classify = (id: string) => (id === "b" ? "node" : "card");
    const pair = parseStageUrl(params("focus= a ,,a, b ,c"), classify);
    expect(pair?.panes.p0?.source).toEqual({ kind: "card", cardId: "a" });
    expect(pair?.panes.p1?.source).toEqual({ kind: "node", nodeId: "b" });
    expect(pair?.root).toMatchObject({ axis: "row" });
    expect(roundTrip("focus= a ,,a, b ,c", classify)).toEqual(pair);
    expect(serializeStageUrl(pair).focus).toBeNull();
    expect(serializeStageUrl(pair).pane).toBe("card:a,node:b");
  });

  it("ignores empty and malformed params", () => {
    expect(parseStageUrl(null)).toBeNull();
    expect(parseStageUrl(params(""))).toBeNull();
    expect(parseStageUrl(params("pane="))).toBeNull();
    expect(parseStageUrl(params("focus="))).toBeNull();
    expect(parseStageUrl(params("layout=r(0,1)"))).toBeNull();
    expect(parseStageUrl(params("review=n"))).toBeNull();
    expect(parseStageUrl(params("output=text"))).toBeNull();
    expect(parseStageUrl(params("pane=nope"))).toBeNull();
    expect(parseStageUrl(params("pane=output:only"))).toBeNull();
    expect(parseStageUrl(params("pane=nope&focus=a"))).toBeNull();
    expect(parseStageUrl(params("review=n&focus=a"))?.panes.p0?.source).toEqual(
      { kind: "card", cardId: "a" },
    );

    const fallback = parseStageUrl(
      params("pane=bogus,card:a,card:b,card:c&layout=nope"),
    );
    expect(fallback).toEqual(
      parseStageUrl(params("pane=card:a,card:b,card:c&layout=r(0,r(1,2))")),
    );
    expect(parseStageUrl(params("pane=card:a,card:b&layout=r(0,0)"))).toEqual(
      parseStageUrl(params("pane=card:a,card:b")),
    );
  });

  it("clears Stage params and leaves the rest of the query", () => {
    const href = apply(
      `${START}&review=old&output=old&item=4&focus=a&pane=card:z&layout=r(0,1)&extra=card:e`,
      null,
    );
    expect(href).toBe("/workspaces/t/projects/p?graph=g1");
    expect(parseApplied(href)).toBeNull();

    const opened = apply(START, parseStageUrl(params("pane=node:n")));
    const url = new URL(opened, ORIGIN);
    expect(url.searchParams.get("graph")).toBe("g1");
    expect(url.searchParams.get("pane")).toBe("node:n");
    expect(parseApplied(opened)).toEqual(parseStageUrl(params("pane=node:n")));
  });
});

describe("serializeStageUrl with a chooser pane", () => {
  function split(view: StageView, paneId: string, axis: "row" | "col") {
    const state = reduceStage(
      { view, lastView: null },
      {
        kind: "split_pane",
        targetPaneId: paneId,
        axis,
        newSource: {
          kind: "chooser",
          originPaneId: paneId,
          originArtifactId: "artifact-1",
        },
        newPaneId: `chooser-${paneId}`,
        splitId: `split-${paneId}`,
      },
      () => {},
    );
    if (!state.view) throw new Error("split closed the stage");
    return state.view;
  }

  it("leaves the URL showing only the real panes", () => {
    const single = parseStageUrl(params("pane=card:a"));
    if (!single) throw new Error("no view");
    const withChooser = split(single, "p0", "row");
    expect(Object.keys(withChooser.panes)).toHaveLength(2);
    expect(serializeStageUrl(withChooser)).toEqual(serializeStageUrl(single));
    expect(apply(START, withChooser)).toBe(apply(START, single));
    expect(apply(START, withChooser)).not.toContain("chooser");

    const three = parseStageUrl(
      params("pane=card:a,node:b,card:c&layout=c(0,r(1,2))"),
    );
    if (!three) throw new Error("no view");
    // A chooser inside a nested split collapses its parent split away.
    const nested = split(three, "p1", "col");
    expect(serializeStageUrl(nested)).toEqual(serializeStageUrl(three));
    expect(parseApplied(apply(START, nested))).toEqual(three);
  });

  it("closes the URL when every pane left is a chooser", () => {
    const single = parseStageUrl(params("pane=card:a"));
    if (!single) throw new Error("no view");
    const lone: StageView = {
      ...single,
      panes: { p0: { id: "p0", source: { kind: "chooser" } } },
    };
    expect(serializeStageUrl(lone)).toEqual(serializeStageUrl(null));
  });

  it("drops a chooser from a review's extra panes", () => {
    const review = parseStageUrl(params("review=n1&output=out&extra=card:a"));
    if (!review) throw new Error("no view");
    const withChooser = split(review, "p2", "row");
    expect(serializeStageUrl(withChooser).extra).toBe("card:a");
  });
});

describe("planStageUrlWrite", () => {
  const pane = parseStageUrl(params("pane=card:a"));
  const review = parseStageUrl(params("review=n&output=text&item=2"));

  function absolute(pathOrHref: string): string {
    return new URL(pathOrHref, ORIGIN).href;
  }

  it("pushes to open, replaces to change, and goes back only over its own entry", () => {
    const open = planStageUrlWrite({
      href: START,
      next: pane,
      ownsEntry: false,
    });
    expect(open.kind).toBe("push");
    if (open.kind !== "push") return;
    expect(parseApplied(open.url)).toEqual(pane);

    const change = planStageUrlWrite({
      href: absolute(open.url),
      next: review,
      ownsEntry: true,
    });
    expect(change.kind).toBe("replace");
    if (change.kind !== "replace") return;
    expect(parseApplied(change.url)).toEqual(review);

    expect(
      planStageUrlWrite({
        href: absolute(change.url),
        next: null,
        ownsEntry: true,
      }).kind,
    ).toBe("back");
    const closed = planStageUrlWrite({
      href: absolute(change.url),
      next: null,
      ownsEntry: false,
    });
    expect(closed.kind).toBe("replace");
    if (closed.kind !== "replace") return;
    expect(new URL(closed.url, ORIGIN).searchParams.get("graph")).toBe("g1");
    expect(parseApplied(closed.url)).toBeNull();
  });

  it("does nothing when the entry already shows that view", () => {
    const open = planStageUrlWrite({
      href: START,
      next: pane,
      ownsEntry: false,
    });
    if (open.kind !== "push") throw new Error("expected a push");
    expect(
      planStageUrlWrite({
        href: absolute(open.url),
        next: pane,
        ownsEntry: true,
      }).kind,
    ).toBe("none");
    expect(
      planStageUrlWrite({ href: START, next: null, ownsEntry: false }).kind,
    ).toBe("none");
  });
});

describe("saved view links", () => {
  const SAVED: SavedPresentationView = {
    id: "view-places",
    title: "Places",
    root: {
      kind: "split",
      id: "s-a",
      axis: "col",
      ratio: 0.3,
      first: { kind: "leaf", pane_id: "pa" },
      second: { kind: "leaf", pane_id: "pb" },
    },
    panes: [
      { id: "pa", source: { kind: "card", card_id: "map" }, sync_mode: "off" },
      { id: "pb", source: { kind: "node", node_id: "n1" } },
    ],
    coordinator_kind: "none",
  };
  const resolve = (id: string) => (id === SAVED.id ? SAVED : null);

  it("reads a view id only when it carries the saved prefix", () => {
    expect(parseStageViewId(params("view=%20view-places%20"))).toBe(
      "view-places",
    );
    expect(parseStageViewId(params("view=places"))).toBeNull();
    expect(parseStageViewId(params(""))).toBeNull();
    expect(parseStageViewId(null)).toBeNull();
  });

  it("opens the saved view the resolver finds, before any other param", () => {
    expect(
      parseStageUrl(params("view=view-places&pane=card:z"), undefined, resolve),
    ).toEqual(presentationToStageView(SAVED).view);
  });

  it("opens nothing for a view the resolver cannot find, or with no resolver", () => {
    expect(
      parseStageUrl(params("view=view-gone&pane=card:z"), undefined, resolve),
    ).toBeNull();
    expect(parseStageUrl(params("view=view-places"))).toBeNull();
    // Unresolved, it still counts as an open Stage for history planning.
    expect(stageUrlOpen(params("view=view-places"))).toBe(true);
    expect(stageUrlOpen(params("graph=g1"))).toBe(false);
  });

  it("writes only the view id for a saved view, however it was edited", () => {
    const view = presentationToStageView(SAVED).view;
    const edited: StageView = { ...view, maximizedPaneId: "pb" };
    const href = apply(`${START}&pane=card:z&layout=r(0,1)`, edited);
    const url = new URL(href, ORIGIN);
    expect(url.searchParams.get("view")).toBe("view-places");
    expect(url.searchParams.get("pane")).toBeNull();
    expect(url.searchParams.get("layout")).toBeNull();
    expect(url.searchParams.get("graph")).toBe("g1");
  });

  it("clears the view param when Stage closes or opens an ad-hoc view", () => {
    const viewHref = `${START}&view=view-places`;
    expect(apply(viewHref, null)).toBe("/workspaces/t/projects/p?graph=g1");
    const adHoc = apply(viewHref, parseStageUrl(params("pane=card:a")));
    expect(new URL(adHoc, ORIGIN).searchParams.get("view")).toBeNull();
  });

  it("replaces, not pushes, when a saved view replaces an open Stage", () => {
    const view = presentationToStageView(SAVED).view;
    expect(
      planStageUrlWrite({
        href: `${START}&view=view-old`,
        next: view,
        ownsEntry: true,
      }).kind,
    ).toBe("replace");
    expect(
      planStageUrlWrite({
        href: `${START}&view=view-places`,
        next: null,
        ownsEntry: true,
      }).kind,
    ).toBe("back");
  });
});

describe("Data flow tiles and eight-pane views", () => {
  it("writes a Data flow tile as `flow` and reads it back", () => {
    const view = parseStageUrl(params("pane=card:a,flow"));
    expect(view?.panes.p1?.source).toEqual({ kind: "flow" });
    expect(serializeStageUrl(view).pane).toBe("card:a,flow");
    expect(roundTrip("pane=card:a,flow")).toEqual(view);
    // A flow token takes no fields.
    expect(parseStageUrl(params("pane=flow:x"))).toBeNull();
  });

  it("lays out eight panes as a grid and keeps all of them", () => {
    const panes = Array.from({ length: 9 }, (_, index) => `card:c${index}`);
    const view = parseStageUrl(params(`pane=${panes.join(",")}`));
    // A ninth pane in a link is dropped: the Stage holds eight.
    expect(Object.keys(view?.panes ?? {})).toHaveLength(8);
    expect(serializeStageUrl(view).layout).toBe(
      "c(r(c(0,1),c(2,3)),r(c(4,5),c(6,7)))",
    );
    expect(roundTrip(`pane=${panes.join(",")}`)).toEqual(view);

    const custom = `pane=${panes.slice(0, 8).join(",")}&layout=r(0,r(1,r(2,r(3,r(4,r(5,r(6,7)))))))`;
    expect(serializeStageUrl(parseStageUrl(params(custom))).layout).toBe(
      "r(0,r(1,r(2,r(3,r(4,r(5,r(6,7)))))))",
    );
  });

  it("stacks four panes in two rows when the link names no layout", () => {
    const view = parseStageUrl(params("pane=card:a,card:b,card:c,card:d"));
    expect(serializeStageUrl(view).layout).toBe("c(r(0,1),r(2,3))");
  });
});

it("remaps explicit targets to URL pane ids for direct and sibling calls", () => {
  for (const nodeId of [null, "same:node"]) {
    const source = {
      kind: "live-tool",
      graphId: "atlas",
      nodeId,
      paused: true,
      targetMapPaneIds: ["map"],
      queryNameColumn: "a,b",
      queryLatColumn: "y",
      queryLonColumn: "x",
      outputPort: "candidates",
    } as const;
    const view = reduceStage(
      { view: null, lastView: null },
      {
        kind: "open_pair",
        first: source,
        second: { kind: "card", cardId: "map" },
        paneIds: ["tool", "map"],
        splitId: "s",
        viewId: "v",
      },
      () => {},
    ).view;
    expect(parseApplied(apply(START, view))?.panes.p0?.source).toEqual({
      ...source,
      targetMapPaneIds: ["p1"],
    });
  }
});

describe("live-tool result columns in the URL", () => {
  // A token is the decoded value of `pane=`, as `serializeStageUrl` gives it.
  const parsed = (token: string) =>
    parseStageUrl(params(`pane=${encodeURIComponent(token)}`));
  const source = (token: string) => parsed(token)?.panes.p0?.source;
  const written = (token: string) => serializeStageUrl(parsed(token)).pane;
  const tuple = (values: readonly unknown[]) =>
    `live-tool:v2:${encodeURIComponent(JSON.stringify(values))}`;
  const eight = [null, "lookup", true, "name", null, null, null, null];

  it("still reads an 8-element link and writes it back unchanged", () => {
    expect(source(tuple(eight))).toEqual({
      kind: "live-tool",
      graphId: null,
      nodeId: "lookup",
      paused: true,
      queryNameColumn: "name",
      queryLonColumn: null,
      queryLatColumn: null,
      outputPort: null,
      targetMapPaneIds: null,
    });
    expect(written(tuple(eight))).toBe(tuple(eight));
  });

  it("round-trips the four columns, even with nothing else set", () => {
    const twelve = [
      ...[null, "lookup", false, null, null, null, null, null],
      ...["sgkp_id", "haslo", null, "szerokosc"],
    ];
    expect(source(tuple(twelve))).toMatchObject({
      nodeId: "lookup",
      outputIdColumn: "sgkp_id",
      outputLabelColumn: "haslo",
      outputLonColumn: null,
      outputLatColumn: "szerokosc",
    });
    expect(written(tuple(twelve))).toBe(tuple(twelve));
  });

  it("keeps the short form when nothing is set", () => {
    const unset = [null, "lookup", false, null, null, null, null, null];
    expect(written(tuple([...unset, null, null, null, null]))).toBe(
      "live-tool:lookup",
    );
  });

  it("refuses a tuple of another length or a column that is no name", () => {
    expect(source(tuple([...eight, "id"]))).toBeUndefined();
    expect(source(tuple([...eight, 1, null, null, null]))).toBeUndefined();
    expect(source(tuple([...eight, "", null, null, null]))).toBeUndefined();
  });
});
