import { describe, expect, it } from "vitest";

import {
  namedGraphHref,
  nextSharedViewStep,
  parseSharedView,
  savedProjectViewHref,
  sharedViewHref,
  type SharedView,
} from "./shared-view-link";

const PROJECT =
  "https://graphs.example/workspaces/team/projects/f2e0fcd7-fb54-4e67-b770-6a11f6f0ed08";

describe("shared view links", () => {
  it("shares only the named View, its owner definition and the requested mode", () => {
    const url = `${PROJECT}?at=0,0,1&graph=old&mode=use&pane=card&view=view-old&settings=keys#inspect`;
    const target = { graphId: "sheet & 2", viewId: "view-register/1" };
    const saved = `${PROJECT}?graph=sheet+%26+2&view=view-register%2F1`;
    expect(savedProjectViewHref(url, target, "use")).toBe(`${saved}&mode=use`);
    expect(savedProjectViewHref(url, target, "edit")).toBe(saved);
  });

  it("shares the saved boundary in its own definition and strips one-shot inspection state", () => {
    const href = namedGraphHref(
      `${PROJECT}?at=0,0,1&graph=old&mode=use&view=x&review=n#local`,
      "main",
      "frame & 2",
    );
    expect(href).toBe(`${PROJECT}?graph=main&namedGraph=frame+%26+2`);
    expect(parseSharedView(new URL(href).searchParams)).toEqual({
      graphId: "main",
      namedGraphId: "frame & 2",
      camera: null,
    });
    expect(sharedViewHref(href, "main", null)).toBe(`${PROJECT}?graph=main`);
    expect(parseSharedView(new URLSearchParams("namedGraph=invalid"))).toEqual({
      graphId: null,
      camera: null,
    });
  });

  it("round-trips a graph and camera through the address", () => {
    const href = sharedViewHref(PROJECT, "g-2", {
      x: 1240.4,
      y: -380.6,
      zoom: 0.83333,
    });
    expect(href).toBe(`${PROJECT}?graph=g-2&at=1240,-381,0.833`);
    expect(parseSharedView(new URL(href).searchParams)).toEqual({
      graphId: "g-2",
      camera: { x: 1240, y: -381, zoom: 0.833 },
    });
  });

  it("replaces an old camera and keeps unrelated query", () => {
    const href = sharedViewHref(
      `${PROJECT}?lab=1&graph=old&at=1,2,3#x`,
      "g-1",
      null,
    );
    expect(href).toBe(`${PROJECT}?lab=1&graph=g-1`);
  });

  it("ignores a camera it cannot read", () => {
    for (const at of ["1,2", "a,2,1", "1,2,0", "1,2,-1", "1,2,3,4", ""]) {
      const view = parseSharedView(new URLSearchParams({ at }));
      expect(view.camera).toBeNull();
    }
  });
});

describe("nextSharedViewStep", () => {
  const view: SharedView = {
    graphId: "g-2",
    camera: { x: 10, y: 20, zoom: 1 },
  };
  const canvas = {
    openGraphId: "g-1",
    projectGraphIds: ["g-1", "g-2"],
    loading: false,
  };

  it("has nothing to do without a link", () => {
    expect(nextSharedViewStep({ graphId: null, camera: null }, canvas)).toEqual(
      { kind: "done" },
    );
  });

  it("waits while a Graph loads or before one is open", () => {
    expect(nextSharedViewStep(view, { ...canvas, loading: true }).kind).toBe(
      "wait",
    );
    expect(
      nextSharedViewStep(view, { ...canvas, openGraphId: null }).kind,
    ).toBe("wait");
    expect(
      nextSharedViewStep(view, { ...canvas, projectGraphIds: null }).kind,
    ).toBe("wait");
  });

  it("opens the named Graph, then looks", () => {
    expect(nextSharedViewStep(view, canvas)).toEqual({
      kind: "open",
      graphId: "g-2",
    });
    expect(nextSharedViewStep(view, { ...canvas, openGraphId: "g-2" })).toEqual(
      { kind: "look", camera: view.camera },
    );
  });

  it("drops the camera of a Graph the Project no longer holds", () => {
    expect(
      nextSharedViewStep(view, { ...canvas, projectGraphIds: ["g-1"] }),
    ).toEqual({ kind: "done" });
  });

  it("looks on whatever Graph opens when the link names none", () => {
    expect(
      nextSharedViewStep({ graphId: null, camera: view.camera }, canvas),
    ).toEqual({ kind: "look", camera: view.camera });
  });
});
