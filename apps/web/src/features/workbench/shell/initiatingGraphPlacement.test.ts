import { describe, expect, it } from "vitest";

import {
  advanceDraftSession,
  canvasPlacementTarget,
  mayPlaceOnInitiatingCanvas,
  type CanvasPlacementTarget,
} from "./initiatingGraphPlacement";

const draft: CanvasPlacementTarget = { kind: "draft", sessionId: "1" };
const laterDraft: CanvasPlacementTarget = { kind: "draft", sessionId: "2" };
const projectA: CanvasPlacementTarget = {
  kind: "saved",
  projectId: "project-a",
};
const projectB: CanvasPlacementTarget = {
  kind: "saved",
  projectId: "project-b",
};

describe("mayPlaceOnInitiatingCanvas", () => {
  it("places on the unsaved draft when authoring is on and the draft is unchanged", () => {
    expect(
      canvasPlacementTarget({
        projectId: null,
        draftSessionId: "1",
      }),
    ).toEqual(draft);
    expect(
      mayPlaceOnInitiatingCanvas({
        authoringEnabled: true,
        active: draft,
        initiating: draft,
      }),
    ).toBe(true);
  });

  it("refuses while authoring is paused", () => {
    expect(
      mayPlaceOnInitiatingCanvas({
        authoringEnabled: false,
        active: draft,
        initiating: draft,
      }),
    ).toBe(false);
    expect(
      mayPlaceOnInitiatingCanvas({
        authoringEnabled: false,
        active: projectA,
        initiating: projectA,
      }),
    ).toBe(false);
  });

  it("refuses a late card from one Project onto another's canvas", () => {
    expect(
      mayPlaceOnInitiatingCanvas({
        authoringEnabled: true,
        active: projectB,
        initiating: projectA,
      }),
    ).toBe(false);
  });

  it("refuses when the draft is left for a saved Project, or the reverse", () => {
    expect(
      mayPlaceOnInitiatingCanvas({
        authoringEnabled: true,
        active: projectA,
        initiating: draft,
      }),
    ).toBe(false);
    expect(
      mayPlaceOnInitiatingCanvas({
        authoringEnabled: true,
        active: draft,
        initiating: projectA,
      }),
    ).toBe(false);
  });

  it("places on the same saved Project canvas", () => {
    expect(
      mayPlaceOnInitiatingCanvas({
        authoringEnabled: true,
        active: projectA,
        initiating: projectA,
      }),
    ).toBe(true);
  });

  it("refuses a card started on an earlier visit to the draft", () => {
    expect(advanceDraftSession("project-a", null, 1)).toBe(2);
    expect(advanceDraftSession(null, null, 1)).toBe(1);
    expect(
      mayPlaceOnInitiatingCanvas({
        authoringEnabled: true,
        active: laterDraft,
        initiating: draft,
      }),
    ).toBe(false);
  });

  it("does not treat a saved Project as the draft", () => {
    expect(
      canvasPlacementTarget({
        projectId: "project-a",
        draftSessionId: "1",
      }),
    ).toEqual(projectA);
    expect(
      mayPlaceOnInitiatingCanvas({
        authoringEnabled: true,
        active: null,
        initiating: projectA,
      }),
    ).toBe(false);
  });
});

describe("a draft that has been saved", () => {
  const adopted = canvasPlacementTarget({
    projectId: "project-a",
    draftSessionId: "1",
    createdFromDraftProjectId: "project-a",
  });

  it("takes what the draft started", () => {
    const placed = mayPlaceOnInitiatingCanvas({
      authoringEnabled: true,
      active: adopted,
      initiating: draft,
    });

    expect(placed).toBe(true);
  });

  it("takes what was started on the saved Project itself", () => {
    const placed = mayPlaceOnInitiatingCanvas({
      authoringEnabled: true,
      active: adopted,
      initiating: projectA,
    });

    expect(placed).toBe(true);
  });

  it("refuses what a later draft started", () => {
    const placed = mayPlaceOnInitiatingCanvas({
      authoringEnabled: true,
      active: adopted,
      initiating: laterDraft,
    });

    expect(placed).toBe(false);
  });

  it("is not adopted by another Project", () => {
    const other = canvasPlacementTarget({
      projectId: "project-b",
      draftSessionId: "1",
      createdFromDraftProjectId: "project-a",
    });

    expect(other).toEqual(projectB);
  });

  it("does not let a saved Project's request land on a new draft", () => {
    const placed = mayPlaceOnInitiatingCanvas({
      authoringEnabled: true,
      active: draft,
      initiating: adopted,
    });

    expect(placed).toBe(false);
  });
});
