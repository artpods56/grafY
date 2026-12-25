import { describe, expect, it } from "vitest";

import {
  classifySelection,
  commandReason,
  commandStates,
  selectionLayout,
  type CommandContext,
} from "./command-state";
import { cardFacts, testContext } from "./command-test-context";
import { selectedCardFacts } from "./useWorkbenchCommands";

function layoutOf(ctx: CommandContext) {
  return selectionLayout(ctx, commandStates(ctx));
}

describe("classifySelection", () => {
  it("sorts what is held into one §6.3 row", () => {
    expect(classifySelection([], 0).kind).toBe("none");
    expect(classifySelection([], 1).kind).toBe("pipe");
    expect(classifySelection([cardFacts()], 0).kind).toBe("step");
    expect(classifySelection([cardFacts({ kind: "engine" })], 0).kind).toBe(
      "engine",
    );
    expect(classifySelection([cardFacts({ kind: "other" })], 0).kind).toBe(
      "note",
    );
    expect(classifySelection([cardFacts(), cardFacts()], 0)).toMatchObject({
      kind: "many",
      cardCount: 2,
      stepCount: 2,
    });
    expect(classifySelection([cardFacts()], 1).kind).toBe("many");
  });
});

describe("selectionLayout (§6.3)", () => {
  it.each(["graph.input", "graph.output"])(
    "hides Duplicate for %s alone or in a mixed selection",
    (operatorId) => {
      const boundary = selectedCardFacts(
        undefined,
        { kind: "operator", operatorId },
        false,
      );
      for (const selected of [[boundary], [cardFacts(), boundary]]) {
        const states = commandStates(testContext(selected));
        expect(states["canvas.duplicate"].visible).toBe(false);
        expect(states["canvas.delete"].enabled).toBe(true);
      }
    },
  );

  it("one step: Run · Open large · Connect, the rest under ⋯", () => {
    const ctx = testContext([cardFacts()], {
      settings: {
        canCopy: true,
        canPaste: false,
        pasteTitle: "Nothing copied.",
      },
    });
    const { primary, more } = layoutOf(ctx);
    expect(primary).toEqual([
      "run.selected",
      "canvas.openLarge",
      "canvas.connect",
    ]);
    expect(more).toEqual([
      "canvas.addNextStep",
      "step.copySettings",
      "step.pasteSettings",
      "canvas.duplicate",
      "canvas.comment",
      "canvas.delete",
    ]);
    const states = commandStates(ctx);
    expect(states["run.selected"].label).toBe("Run");
    expect(commandReason(states["step.pasteSettings"])).toBe("Nothing copied.");
  });

  it("one step that needs an engine: Pick an engine takes Review's place", () => {
    const { primary, more } = layoutOf(
      testContext([cardFacts({ needsEngine: true })]),
    );
    expect(primary).toEqual([
      "run.selected",
      "canvas.openLarge",
      "step.pickEngine",
      "canvas.connect",
    ]);
    expect(more).not.toContain("step.pickEngine");
  });

  it("one call step offers Open called graph", () => {
    const { more } = layoutOf(
      testContext([cardFacts()], { selectedIsCall: true }),
    );
    expect(more[0]).toBe("graph.openCall");
  });

  it("one engine: Connect · Open large · Delete, Duplicate under ⋯", () => {
    const { primary, more } = layoutOf(
      testContext([cardFacts({ kind: "engine" })]),
    );
    expect(primary).toEqual([
      "canvas.connect",
      "canvas.openLarge",
      "canvas.delete",
    ]);
    expect(more).toEqual(["canvas.duplicate", "canvas.comment"]);
  });

  it("one file card: Use in a step · Add next step · Open large; Download, Save to Library, Duplicate, Delete", () => {
    const { primary, more } = layoutOf(
      testContext([cardFacts({ kind: "file", downloadable: true })]),
    );
    expect(primary).toEqual([
      "files.useInStep",
      "canvas.addNextStep",
      "canvas.openLarge",
    ]);
    expect(more).toEqual([
      "output.download",
      "output.saveToLibrary",
      "canvas.duplicate",
      "canvas.comment",
      "canvas.delete",
    ]);
  });

  it("one list card: Use in a step · Add next step · Open large · Ungroup", () => {
    const { primary, more } = layoutOf(
      testContext([cardFacts({ kind: "list" })]),
    );
    expect(primary).toEqual([
      "files.useInStep",
      "canvas.addNextStep",
      "canvas.openLarge",
      "canvas.ungroup",
    ]);
    expect(more).toEqual([
      "canvas.duplicate",
      "canvas.comment",
      "canvas.delete",
    ]);
  });

  it("one output card: Open large · Download; Save to Library and Delete under ⋯", () => {
    const ctx = testContext([
      cardFacts({ kind: "output", downloadable: true, inLibrary: true }),
    ]);
    const { primary, more } = layoutOf(ctx);
    expect(primary).toEqual(["canvas.openLarge", "output.download"]);
    expect(more).toEqual([
      "output.saveToLibrary",
      "canvas.comment",
      "canvas.delete",
    ]);
    expect(commandReason(commandStates(ctx)["output.saveToLibrary"])).toBe(
      "Already in the Library.",
    );
  });

  it("a note or shape: Duplicate · Delete", () => {
    const { primary, more } = layoutOf(
      testContext([
        cardFacts({ kind: "note", hasPorts: false, hasOutput: false }),
      ]),
    );
    expect(primary).toEqual(["canvas.duplicate", "canvas.delete"]);
    expect(more).toEqual([]);
  });

  it("one pipe: Edit connection · Remove connection", () => {
    const { primary } = layoutOf(testContext([], { pipeCount: 1 }));
    expect(primary).toEqual([
      "canvas.editConnection",
      "canvas.removeConnection",
    ]);
  });

  it("two or more: Run {n} steps · Group into a list · Tidy up · Delete", () => {
    const ctx = testContext([cardFacts(), cardFacts()], {
      group: { disabled: false },
    });
    const { primary, more } = layoutOf(ctx);
    expect(primary).toEqual([
      "run.selected",
      "canvas.group",
      "canvas.tidyUp",
      "canvas.delete",
    ]);
    expect(more).toEqual(["canvas.duplicate", "canvas.comment", "canvas.show"]);
    expect(commandStates(ctx)["run.selected"].label).toBe("Run 2 steps");
  });

  it("two cards with no steps drop Run and, without a group, Group", () => {
    const { primary } = layoutOf(
      testContext([cardFacts({ kind: "note" }), cardFacts({ kind: "file" })]),
    );
    expect(primary).toEqual(["canvas.tidyUp", "canvas.delete"]);
  });
});

describe("commandStates", () => {
  it("a read-only Graph disables every edit and says why", () => {
    const states = commandStates(
      testContext([cardFacts()], { authoring: false }),
    );
    expect(states["canvas.addStep"]).toMatchObject({
      visible: true,
      enabled: false,
      reasonKey: "canvas.reason.readOnly",
    });
    expect(states["canvas.delete"].enabled).toBe(false);
    expect(states["canvas.duplicate"].enabled).toBe(false);
    expect(states["canvas.connect"].enabled).toBe(false);
    expect(states["canvas.comment"].enabled).toBe(false);
    // Looking around still works.
    expect(states["canvas.openLarge"].enabled).toBe(true);
    expect(states["canvas.fit"].enabled).toBe(true);
  });

  it("uses the same graph name for Run on every command surface", () => {
    const { run } = testContext();
    const scoped = commandStates(
      testContext([], { run: { ...run, graphLabel: "Run Register" } }),
    );
    expect(scoped["run.outOfDate"].label).toBe("Run Register");
    expect(commandStates(testContext())["run.outOfDate"].label).toBeUndefined();
  });

  it("Add step waits for the catalog", () => {
    const states = commandStates(testContext([], { registryReady: false }));
    expect(commandReason(states["canvas.addStep"])).toBe(
      "Wait until the steps have loaded.",
    );
  });

  it("Add map layer waits for the catalog and for edit rights", () => {
    const loading = testContext([], { registryReady: false });
    const reading = testContext([], { authoring: false });

    const whileLoading = commandStates(loading)["canvas.addGisLayer"];
    const whileReading = commandStates(reading)["canvas.addGisLayer"];

    expect(commandReason(whileLoading)).toBe(
      "Wait until the steps have loaded.",
    );
    expect(whileReading).toMatchObject({ visible: true, enabled: false });
  });

  it("hides Add map layer without the map layer steps", () => {
    const context = testContext([cardFacts()], {
      canAddGisLayer: false,
      selectedIsComposeMap: true,
    });

    const states = commandStates(context);
    const layout = selectionLayout(context, states);

    expect(states["canvas.addGisLayer"].visible).toBe(false);
    expect(layout.more).not.toContain("canvas.addGisLayer");
  });

  it.each([true, false])(
    "offers Add map layer on a held step only when it is a Compose map (%s)",
    (selectedIsComposeMap) => {
      const context = testContext([cardFacts()], { selectedIsComposeMap });

      const layout = layoutOf(context);

      expect(layout.more.includes("canvas.addGisLayer")).toBe(
        selectedIsComposeMap,
      );
    },
  );

  const startCommands = [
    "run.selected",
    "run.outOfDate",
    "run.retryFailed",
    "runs.runAgain",
  ] as const;

  it("offers independent Runs alongside Stop for the current user’s Run", () => {
    const ctx = testContext([cardFacts()], { running: true });

    const states = commandStates({
      ...ctx,
      run: { ...ctx.run, ownRunActive: true, retryFailed: true },
    });

    for (const id of [...startCommands, "run.stop"] as const) {
      expect(states[id]).toMatchObject({ visible: true, enabled: true });
    }
  });

  it("requires permission to start another Run and ownership to stop one", () => {
    const ctx = testContext([cardFacts()], { running: true });

    const states = commandStates({
      ...ctx,
      run: { ...ctx.run, canStart: false, retryFailed: true },
    });

    for (const id of [...startCommands, "run.stop"] as const) {
      expect(states[id].visible).toBe(false);
    }
  });

  it.each(["run.disabled.saving", "run.disabled.draft"] as const)(
    "keeps the save guard during a Run (%s)",
    (reasonKey) => {
      const ctx = testContext([cardFacts()], {
        running: true,
        runSelectedDisabled: true,
      });

      const states = commandStates({
        ...ctx,
        run: {
          ...ctx.run,
          ownRunActive: true,
          retryFailed: true,
          outOfDate: false,
          reasonKey,
        },
      });

      for (const id of startCommands) {
        expect(states[id]).toMatchObject({ enabled: false, reasonKey });
      }
      expect(states["run.stop"].enabled).toBe(true);
    },
  );

  it("still requires runnable, out-of-date or failed steps for each scope", () => {
    const ctx = testContext([cardFacts()], {
      running: true,
      runSelectedDisabled: true,
    });

    const states = commandStates({
      ...ctx,
      run: { ...ctx.run, ownRunActive: true, outOfDate: false },
    });

    expect(states["run.selected"].reasonKey).toBe("canvas.reason.notRunnable");
    expect(states["run.outOfDate"].reasonKey).toBe("run.button.upToDate");
    expect(states["run.retryFailed"].visible).toBe(false);
  });

  it.each([true, false])(
    "uses authoring rights for connection commands during a Run (%s)",
    (authoring) => {
      const ctx = testContext([], { running: true, pipeCount: 1, authoring });

      const states = commandStates(ctx);

      expect(states["canvas.editConnection"].enabled).toBe(authoring);
      expect(states["canvas.removeConnection"].enabled).toBe(authoring);
    },
  );

  it.each([true, false])(
    "uses authoring rights for edits and Tidy up during a Run (%s)",
    (authoring) => {
      const ctx = testContext([cardFacts(), cardFacts()], {
        running: true,
        authoring,
      });

      const states = commandStates(ctx);

      expect(states["canvas.tidyUp"].enabled).toBe(authoring);
      expect(states["canvas.addStep"].enabled).toBe(authoring);
      expect(states["canvas.delete"].enabled).toBe(authoring);
      expect(states["canvas.duplicate"].enabled).toBe(authoring);
    },
  );

  it("Tidy up on an empty canvas says to add cards", () => {
    const states = commandStates(
      testContext([], { cardCount: 0, canCleanUpCanvas: false }),
    );
    expect(commandReason(states["canvas.tidyUp"])).toBe(
      "Add cards to the canvas first.",
    );
  });

  it("developer controls show only for Operators and dev builds", () => {
    const plain = commandStates(testContext([], { canvasLab: true }));
    expect(plain["dev.layoutSettings"].visible).toBe(false);
    expect(plain["dev.canvasLab"].visible).toBe(false);
    const dev = commandStates(
      testContext([], { devTools: true, canvasLab: true }),
    );
    expect(dev["dev.layoutSettings"].visible).toBe(true);
    expect(dev["dev.canvasLab"].visible).toBe(true);
  });

  it("Back names the caller inside a call", () => {
    const states = commandStates(testContext([], { callerName: "Main" }));
    expect(states["graph.back"]).toMatchObject({
      visible: true,
      label: "Back to Main",
    });
  });

  it("offers Review on a step with a reviewable output, and nothing that edits the canvas while Review is open (R14)", () => {
    const step = [cardFacts()];
    expect(commandStates(testContext(step))["canvas.review"].visible).toBe(
      false,
    );
    expect(
      commandStates(
        testContext(step, { review: { open: false, selection: true } }),
      )["canvas.review"].visible,
    ).toBe(true);

    const open = commandStates(
      testContext(step, { review: { open: true, selection: true } }),
    );
    for (const id of [
      "canvas.delete",
      "canvas.openLarge",
      "canvas.addStep",
      "canvas.selectAll",
      "canvas.review",
      "canvas.fit",
    ] as const) {
      expect(open[id].visible).toBe(false);
    }
    expect(open["run.outOfDate"].visible).toBe(true);
    expect(open["mode.review"].enabled).toBe(true);
    expect(open["review.next"].visible).toBe(true);
    expect(open["panel.steps"].visible).toBe(true);
    expect(open["review.check"].visible).toBe(true);
  });

  it("⌘↵ runs in Review, but not while a correction is being edited", () => {
    const step = [cardFacts()];
    const editing = commandStates(
      testContext(step, {
        review: { open: true, selection: false, editing: true },
      }),
    );
    expect(editing["run.outOfDate"].visible).toBe(false);
    expect(editing["review.saveNext"].visible).toBe(true);
  });

  it("hides project.save on a saved Project", () => {
    const savedProject = testContext();

    const state = commandStates(savedProject)["project.save"];

    expect(state.visible).toBe(false);
  });

  it.each([true, false])(
    "shows project.save on a draft, enabled as a save by hand is (%s)",
    (canManualSaveDraft) => {
      const draft = testContext([], {
        projectSaved: false,
        canManualSaveDraft,
      });

      const state = commandStates(draft)["project.save"];

      expect(state.visible).toBe(true);
      expect(state.enabled).toBe(canManualSaveDraft);
    },
  );
});

it.each(["step", "output"] as const)(
  "puts the area action first only for an editable %s",
  (kind) => {
    const selection = [cardFacts({ kind })];
    const ctx = testContext(selection, {
      editArea: { label: "Draw area", run: () => {} },
    });

    const layout = layoutOf(ctx);

    expect(layout.primary[0]).toBe("step.editArea");
    expect(commandStates(ctx)["step.editArea"].label).toBe("Draw area");
    expect(commandStates(testContext(selection))["step.editArea"].visible).toBe(
      false,
    );
  },
);
