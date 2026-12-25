// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../test/renderHook";
import type { AutosaveHold, SaveOutcome } from "./graph-autosave-reducer";
import {
  useGraphAutosave,
  type GraphAutosaveOptions,
} from "./useGraphAutosave";

vi.mock("@/lib/report-client-error", () => ({ reportClientError: vi.fn() }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function advance(ms: number) {
  await React.act(async () => vi.advanceTimersByTimeAsync(ms));
}

const NO_HOLDS: ReadonlySet<AutosaveHold> = new Set();
const PERSISTENCE: ReadonlySet<AutosaveHold> = new Set(["persistence"]);

function saves(outcome: SaveOutcome = "saved") {
  return vi.fn<() => Promise<SaveOutcome>>().mockResolvedValue(outcome);
}

function options(
  overrides: Partial<GraphAutosaveOptions> = {},
): GraphAutosaveOptions {
  return {
    scope: "draft:0",
    dirty: true,
    fingerprint: "a",
    holds: NO_HOLDS,
    save: saves(),
    ...overrides,
  };
}

it("saves the latest edit once after editing pauses", async () => {
  const firstSave = saves();
  const latestSave = saves();
  const props = options({ save: firstSave });
  const hook = await renderHook(useGraphAutosave, props);
  await advance(750);
  await hook.rerender({ ...props, fingerprint: "b", save: latestSave });
  await advance(750);
  expect(latestSave).not.toHaveBeenCalled();
  await advance(250);
  expect(firstSave).not.toHaveBeenCalled();
  expect(latestSave).toHaveBeenCalledTimes(1);
  await advance(5000);
  expect(latestSave).toHaveBeenCalledTimes(1);
});

it("waits while another operation owns the draft", async () => {
  const save = saves();
  const props = options({ holds: PERSISTENCE, save });
  const hook = await renderHook(useGraphAutosave, props);
  await advance(1000);
  expect(save).not.toHaveBeenCalled();
  await hook.rerender({ ...props, holds: NO_HOLDS });
  await advance(1000);
  expect(save).toHaveBeenCalledTimes(1);
});

it("does not retry an unchanged failed save until the draft changes", async () => {
  const save = saves("failed");
  const props = options({ save });
  const hook = await renderHook(useGraphAutosave, props);
  await advance(1000);
  await hook.rerender({ ...props, holds: PERSISTENCE });
  await hook.rerender(props);
  await advance(5000);
  expect(save).toHaveBeenCalledTimes(1);
  expect(hook.result.current.status).toBe("failed");
  await hook.rerender({ ...props, fingerprint: "b" });
  await advance(1000);
  expect(save).toHaveBeenCalledTimes(2);
});

it("cancels a pending save when the draft becomes clean", async () => {
  const save = saves();
  const props = options({ save });
  const hook = await renderHook(useGraphAutosave, props);
  await hook.rerender({ ...props, dirty: false });
  await advance(1000);
  expect(save).not.toHaveBeenCalled();
});

describe("a save that goes wrong", () => {
  it.each([
    ["rejects", () => Promise.reject(new Error("Connection lost"))],
    [
      "throws",
      (): Promise<SaveOutcome> => {
        throw new Error("Connection lost");
      },
    ],
  ])("is a failed save when save %s", async (_case, implementation) => {
    const save = vi.fn(implementation);
    const hook = await renderHook(useGraphAutosave, options({ save }));

    await advance(1000);

    expect(save).toHaveBeenCalledTimes(1);
    expect(hook.result.current.status).toBe("failed");
  });
});

describe("saving by hand", () => {
  it("saves once, at once, during the countdown", async () => {
    const save = saves();
    const hook = await renderHook(useGraphAutosave, options({ save }));

    await React.act(async () => hook.result.current.triggerManualSave());
    const calledAtOnce = save.mock.calls.length;
    await advance(5000);

    expect(calledAtOnce).toBe(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("calls the save of the commit that carried the blurred field", async () => {
    const staleSave = saves();
    const committedSave = saves();
    // Holds the draft the way a text field would until it is blurred.
    const hook = await renderHook((_props: null) => {
      const [name, setName] = React.useState("");
      const autosave = useGraphAutosave({
        scope: "draft:0",
        dirty: name !== "",
        fingerprint: name,
        holds: NO_HOLDS,
        save: name === "" ? staleSave : committedSave,
      });
      return { autosave, setName };
    }, null);

    await React.act(async () => {
      hook.result.current.setName("Renamed");
      hook.result.current.autosave.triggerManualSave();
    });

    expect(committedSave).toHaveBeenCalledTimes(1);
    expect(staleSave).not.toHaveBeenCalled();
    await advance(5000);
    expect(committedSave).toHaveBeenCalledTimes(1);
  });

  it("reports saving until the save settles", async () => {
    let finish!: (outcome: SaveOutcome) => void;
    const save = vi.fn(
      () => new Promise<SaveOutcome>((resolve) => (finish = resolve)),
    );
    const hook = await renderHook(useGraphAutosave, options({ save }));

    await React.act(async () => hook.result.current.triggerManualSave());
    const whileSaving = hook.result.current.status;
    await React.act(async () => finish("saved"));

    expect(whileSaving).toBe("saving");
    expect(hook.result.current.status).toBe("idle");
  });
});

it("does not save a cancelled draft until it is edited", async () => {
  const save = saves();
  const props = options({ save });
  const hook = await renderHook(useGraphAutosave, props);

  await React.act(async () => hook.result.current.cancelPending());
  await advance(5000);
  const callsWhileCancelled = save.mock.calls.length;
  await hook.rerender({ ...props, fingerprint: "b" });
  await advance(1000);

  expect(callsWhileCancelled).toBe(0);
  expect(save).toHaveBeenCalledTimes(1);
});

it("keeps counting down under Strict Mode's repeated effects", async () => {
  const save = saves();
  const container = document.createElement("div");
  const root = createRoot(container);
  function Probe() {
    useGraphAutosave(options({ save, holds: NO_HOLDS }));
    return null;
  }

  await React.act(async () =>
    root.render(
      React.createElement(React.StrictMode, null, React.createElement(Probe)),
    ),
  );
  await advance(1000);
  await React.act(async () => root.unmount());

  expect(save).toHaveBeenCalledTimes(1);
});

describe("unmounting", () => {
  it("drops the countdown", async () => {
    const save = saves();
    const hook = await renderHook(useGraphAutosave, options({ save }));

    await hook.unmount();
    await advance(5000);

    expect(save).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops the result of a save still in flight", async () => {
    let finish!: (outcome: SaveOutcome) => void;
    const save = vi.fn(
      () => new Promise<SaveOutcome>((resolve) => (finish = resolve)),
    );
    const props = options({ save });
    const hook = await renderHook(useGraphAutosave, props);
    await advance(1000);
    await hook.rerender({ ...props, fingerprint: "b" });

    await hook.unmount();
    await React.act(async () => finish("saved"));
    await advance(5000);

    expect(save).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("imperative holds", () => {
  async function renderCounted(save = saves()) {
    let renders = 0;
    const hook = await renderHook((props: GraphAutosaveOptions) => {
      renders += 1;
      return useGraphAutosave(props);
    }, options({ save }));
    return { hook, save, renders: () => renders };
  }

  it("pause the countdown without rendering the host", async () => {
    const { hook, save, renders } = await renderCounted();
    const setHold = hook.result.current.setHold;
    const rendersBefore = renders();

    await React.act(async () => setHold("gesture", "drag", true));
    await advance(5000);
    const callsWhileHeld = save.mock.calls.length;
    await React.act(async () => setHold("gesture", "drag", false));
    const rendersAfter = renders();

    expect(callsWhileHeld).toBe(0);
    expect(rendersAfter).toBe(rendersBefore);
    expect(hook.result.current.status).toBe("idle");
    expect(hook.result.current.setHold).toBe(setHold);
    await advance(1000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("stay until the last holder of a kind lets go", async () => {
    const { hook, save } = await renderCounted();
    const { setHold } = hook.result.current;
    await React.act(async () => {
      setHold("upload", "first", true);
      setHold("upload", "second", true);
    });

    await React.act(async () => setHold("upload", "first", false));
    await advance(5000);
    const callsWithOneHeld = save.mock.calls.length;
    await React.act(async () => setHold("upload", "second", false));
    await advance(1000);

    expect(callsWithOneHeld).toBe(0);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("add to the declared holds", async () => {
    const save = saves();
    const props = options({ save, holds: PERSISTENCE });
    const hook = await renderHook(useGraphAutosave, props);
    await React.act(async () => {
      hook.result.current.setHold("textDraft", "name", true);
    });

    await hook.rerender({ ...props, holds: NO_HOLDS });
    await advance(5000);

    expect(save).not.toHaveBeenCalled();
  });
});

describe("a save by hand during a hold", () => {
  it.each(["gesture", "upload"] as const)(
    "runs as soon as the %s is over",
    async (kind) => {
      const save = saves();
      const hook = await renderHook(useGraphAutosave, options({ save }));
      await React.act(async () => hook.result.current.setHold(kind, "a", true));

      await React.act(async () => hook.result.current.triggerManualSave());
      await advance(5000);
      const callsWhileHeld = save.mock.calls.length;
      await React.act(async () =>
        hook.result.current.setHold(kind, "a", false),
      );
      const callsOnRelease = save.mock.calls.length;
      await advance(5000);

      expect(callsWhileHeld).toBe(0);
      expect(callsOnRelease).toBe(1);
      expect(save).toHaveBeenCalledTimes(1);
    },
  );

  it("calls the save of the commit that released the hold", async () => {
    const staleSave = saves();
    const committedSave = saves();
    // A drop adds its cards and releases the upload in one go.
    const hook = await renderHook((_props: null) => {
      const [cards, setCards] = React.useState(0);
      const autosave = useGraphAutosave({
        scope: "draft:0",
        dirty: true,
        fingerprint: `${cards}`,
        holds: NO_HOLDS,
        save: cards === 0 ? staleSave : committedSave,
      });
      return { autosave, setCards };
    }, null);
    await React.act(async () => {
      hook.result.current.autosave.setHold("upload", "a", true);
      hook.result.current.autosave.triggerManualSave();
    });

    await React.act(async () => {
      hook.result.current.setCards(1);
      hook.result.current.autosave.setHold("upload", "a", false);
    });
    await advance(5000);

    expect(staleSave).not.toHaveBeenCalled();
    expect(committedSave).toHaveBeenCalledTimes(1);
  });
});

describe("canManualSave", () => {
  it("follows the hard holds and ignores pointer and typing holds", async () => {
    const props = options();
    const hook = await renderHook(useGraphAutosave, props);
    const whenDirty = hook.result.current.canManualSave;

    await React.act(async () => {
      hook.result.current.setHold("gesture", "drag", true);
      hook.result.current.setHold("upload", "file", true);
      hook.result.current.setHold("textDraft", "name", true);
    });
    const whileBusy = hook.result.current.canManualSave;
    await hook.rerender({ ...props, holds: PERSISTENCE });
    const whilePersisting = hook.result.current.canManualSave;
    await hook.rerender({ ...props, dirty: false });
    const whenClean = hook.result.current.canManualSave;

    expect(whenDirty).toBe(true);
    expect(whileBusy).toBe(true);
    expect(whilePersisting).toBe(false);
    expect(whenClean).toBe(false);
  });

  it("is false while a save is in flight", async () => {
    let finish!: (outcome: SaveOutcome) => void;
    const save = vi.fn(
      () => new Promise<SaveOutcome>((resolve) => (finish = resolve)),
    );
    const hook = await renderHook(useGraphAutosave, options({ save }));

    await React.act(async () => hook.result.current.triggerManualSave());
    const whileSaving = hook.result.current.canManualSave;
    await React.act(async () => finish("failed"));

    expect(whileSaving).toBe(false);
    expect(hook.result.current.canManualSave).toBe(true);
  });
});
