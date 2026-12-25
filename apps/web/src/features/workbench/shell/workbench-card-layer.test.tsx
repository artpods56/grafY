// @vitest-environment jsdom

import { act } from "react";
import * as React from "react";
import { createNoteNode } from "../authoring/annotations";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

import type { ArtifactCardActivity } from "../artifacts/artifact-interactions";
import {
  authoredGraphDocument,
  emptyCanvasDocument,
  type AuthoredGraphDocument,
  type GraphCommand,
} from "../authoring/graph-document";
import { useCardLayer, useCardLayerCommands } from "./workbench-card-layer";

const EMPTY_DOCUMENT: AuthoredGraphDocument = authoredGraphDocument({
  name: "Project",
  document: emptyCanvasDocument(),
});

const BLOCKED_MESSAGE =
  "Editing is unavailable until this graph is synchronized.";

type Commands = ReturnType<typeof useCardLayerCommands>;

type Harness = {
  commands: Commands;
  notes: number;
  activities: Record<
    string,
    { activity: ArtifactCardActivity; revision: number }
  >;
  runError: string | null;
  applied: GraphCommand[];
};

async function mountHarness(options: { enabled?: boolean }) {
  const applied: GraphCommand[] = [];
  let harness: Harness | null = null;
  let canvas = EMPTY_DOCUMENT;

  function HarnessComponent() {
    const [state, setState] = React.useState({
      document: canvas,
      selectedCardIds: new Set<string>(),
      selectedNoteIds: new Set<string>(),
    });
    const stateRef = React.useRef(state);
    stateRef.current = state;
    const { cardLayer, cardLayerRef } = useCardLayer(state, stateRef);
    const [activities, setArtifactCardActivities] = React.useState<
      Record<string, { activity: ArtifactCardActivity; revision: number }>
    >({});
    const [runError, setRunError] = React.useState<string | null>(null);

    const localAuthoringEnabledRef = React.useRef(options.enabled ?? true);
    const localAuthoringBlockedMessageRef = React.useRef(BLOCKED_MESSAGE);
    const artifactCardActivityRevisionRef = React.useRef(0);
    const authoredDocumentRef = React.useRef(state.document);
    authoredDocumentRef.current = state.document;
    const applyAuthoringCommands = (commands: readonly GraphCommand[]) => {
      applied.push(...commands);
      setState((current) => {
        let next = current.document;
        for (const command of commands) {
          if (command.kind === "add_note") {
            next = { ...next, notes: [...next.notes, command.note] };
          }
          if (command.kind === "update_note") {
            next = {
              ...next,
              notes: next.notes.map((note) =>
                note.id === command.note_id
                  ? { ...note, ...command.update }
                  : note,
              ),
            };
          }
        }
        canvas = next;
        return { ...current, document: next };
      });
    };

    const commands = useCardLayerCommands({
      cardLayer,
      cardLayerRef,
      artifactCardActivityRevisionRef,
      applyAuthoringCommands,
      authoredDocumentRef,
      localAuthoringBlockedMessageRef,
      localAuthoringEnabledRef,
      setArtifactCardActivities,
      setSelectedCardIdSet: () => undefined,
      setSelectedNoteIdSet: () => undefined,
      setRunError,
    });

    harness = {
      commands,
      notes: cardLayer.notes.length,
      activities,
      runError,
      applied,
    };
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(
      React.createElement(
        React.StrictMode,
        null,
        React.createElement(HarnessComponent),
      ),
    );
  });
  return {
    get harness(): Harness {
      if (!harness) {
        throw new Error("harness did not render");
      }
      return harness;
    },
    unmount: () => root.unmount(),
  };
}

describe("useCardLayerCommands", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses a note edit and reports why while authoring is blocked", async () => {
    const view = await mountHarness({ enabled: false });

    await act(async () => {
      view.harness.commands.updateNoteText("note-1", "typed while blocked");
    });

    expect(view.harness.applied).toEqual([]);
    expect(view.harness.runError).toBe(BLOCKED_MESSAGE);
    view.unmount();
  });

  it("submits one card-layer edit under Strict Mode", async () => {
    const view = await mountHarness({});

    await act(async () => {
      const note = createNoteNode({ x: 0, y: 0 }, null, "note-1");
      view.harness.commands.commitCardLayer((current) => ({
        ...current,
        notes: [
          {
            ...note,
            data: { ...note.data, text: "Note", color: "#ffaa33" },
          },
        ],
      }));
      await Promise.resolve();
    });

    expect(view.harness.applied).toHaveLength(1);
    expect(view.harness.notes).toBe(1);
    view.unmount();
  });

  it("numbers each activity so a stale result cannot overwrite a newer one", async () => {
    const view = await mountHarness({});
    const activity = (title: string): ArtifactCardActivity => ({
      state: "working",
      title,
      message: "",
    });

    await act(async () => {
      view.harness.commands.updateArtifactCardActivity(
        "node-1",
        activity("one"),
      );
    });
    const first = view.harness.activities["node-1"];

    await act(async () => {
      view.harness.commands.updateArtifactCardActivity(
        "node-1",
        activity("two"),
      );
    });
    const second = view.harness.activities["node-1"];

    expect(first?.revision).toBe(1);
    expect(second?.revision).toBe(2);
    expect(second?.activity.title).toBe("two");

    await act(async () => {
      view.harness.commands.updateArtifactCardActivity("node-1", null);
    });
    expect(view.harness.activities["node-1"]).toBeUndefined();
    view.unmount();
  });
});
