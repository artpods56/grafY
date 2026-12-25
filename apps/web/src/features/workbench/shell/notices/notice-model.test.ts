import { describe, expect, it, vi } from "vitest";

import {
  dedupeNotices,
  issueNotices,
  linkedViewNotice,
  NOTICE_DURATION_MS,
  noticeKindOf,
  noticeSignature,
  noticeToast,
  roomBannerState,
  runOutcomeInView,
  undoNotice,
  withNoticeDefaults,
  type Notice,
} from "./notice-model";

const noop = () => undefined;
const handlers = { onDismissSave: noop, onDismissRun: noop };

describe("notice durations", () => {
  it("gives success 4 s, info 6 s, Undo 10 s and keeps errors", () => {
    expect(NOTICE_DURATION_MS).toMatchObject({
      success: 4000,
      info: 6000,
      undo: 10_000,
      error: 0,
    });
  });

  it("reads a one-off toast type as a kind", () => {
    expect(noticeKindOf("success")).toBe("success");
    expect(noticeKindOf("error")).toBe("error");
    expect(noticeKindOf("loading")).toBe("progress");
    expect(noticeKindOf(undefined)).toBe("info");
    expect(noticeKindOf("whatever")).toBe("info");
  });

  it("fills a one-off's duration and a dedup id from its words", () => {
    const a = withNoticeDefaults({ title: "Saved", type: "success" });
    const b = withNoticeDefaults({ title: "Saved", type: "success" });
    expect(a.timeout).toBe(4000);
    expect(a.id).toBe(b.id);
    expect(withNoticeDefaults({ title: "Oops", type: "error" }).timeout).toBe(
      0,
    );
    expect(withNoticeDefaults({ id: "x", title: "Saved" }).id).toBe("x");
  });
});

describe("issue notices", () => {
  it("names the thing and never says Workflow issue", () => {
    const notices = issueNotices(
      {
        registryError: new Error("503"),
        persistenceError: "Disk full",
        runError: "Read document couldn't start.",
      },
      handlers,
    );
    expect(notices.map((n) => n.title)).toEqual([
      "Couldn't load the steps",
      "Couldn't save",
      "Read document couldn't start.",
    ]);
    expect(notices.map((n) => n.channel)).toEqual([
      "authoring",
      "authoring",
      "run",
    ]);
    expect(notices.every((n) => n.kind === "error")).toBe(true);
    expect(JSON.stringify(notices)).not.toContain("Workflow issue");
  });

  it("keys two identical run failures as one notice", () => {
    const one = issueNotices(
      { registryError: null, persistenceError: null, runError: "Failed." },
      handlers,
    );
    const two = issueNotices(
      { registryError: null, persistenceError: null, runError: "Failed." },
      handlers,
    );
    expect(dedupeNotices([...one, ...two])).toHaveLength(1);
    expect(noticeSignature(one[0]!)).toBe(noticeSignature(two[0]!));
  });

  it("dismisses the run failure by its message", () => {
    const onDismissRun = vi.fn();
    const [notice] = issueNotices(
      { registryError: null, persistenceError: null, runError: "Failed." },
      { onDismissSave: noop, onDismissRun },
    );
    notice?.onDismiss?.();
    expect(onDismissRun).toHaveBeenCalledWith("Failed.");
  });

  it("offers Retry on the save failure only when onRetrySave is provided", () => {
    const onRetrySave = vi.fn();
    const withRetry = issueNotices(
      {
        registryError: null,
        persistenceError: "Disk full",
        runError: null,
      },
      { onDismissSave: noop, onDismissRun: noop, onRetrySave },
    );
    const saveNotice = withRetry.find((n) => n.title === "Couldn't save");
    expect(saveNotice?.actions?.map((a) => a.label)).toEqual(["Retry"]);
    saveNotice?.actions?.[0]?.onClick();
    expect(onRetrySave).toHaveBeenCalledOnce();

    // Without onRetrySave, the save failure has no action.
    const withoutRetry = issueNotices(
      {
        registryError: null,
        persistenceError: "Disk full",
        runError: null,
      },
      handlers,
    );
    const plainSave = withoutRetry.find((n) => n.title === "Couldn't save");
    expect(plainSave?.actions).toBeUndefined();
  });

  it("offers Show step when a run failure points at a node on the canvas", () => {
    const onShowStep = vi.fn();
    const [notice] = issueNotices(
      {
        registryError: null,
        persistenceError: null,
        runError: "Vision OCR: “Model” cannot be empty.",
        runErrorNodeId: "ocr-engine",
      },
      { onDismissSave: noop, onDismissRun: noop, onShowStep },
    );
    expect(notice?.actions?.map((action) => action.label)).toEqual([
      "Show step",
    ]);
    notice?.actions?.[0]?.onClick();
    expect(onShowStep).toHaveBeenCalledWith("ocr-engine");
  });
});

describe("Undo notices", () => {
  it.each(["tidyUp", "engineConnect", "delete"] as const)(
    "%s offers Undo for 10 s",
    (undo) => {
      const onUndo = vi.fn();
      const notice = undoNotice({
        undo,
        key: "k",
        title: "Done.",
        onUndo,
        onDismiss: noop,
      });
      const toast = noticeToast(notice);
      expect(toast.timeout).toBe(10_000);
      expect(toast.data.undo).toBe(undo);
      expect(toast.data.actions.map((a) => a.label)).toEqual(["Undo"]);
      toast.data.actions[0]?.onClick();
      expect(onUndo).toHaveBeenCalledOnce();
    },
  );

  it("keys each Undo kind apart", () => {
    const keys = (["tidyUp", "engineConnect", "delete"] as const).map(
      (undo) =>
        undoNotice({
          undo,
          key: "same",
          title: "",
          onUndo: noop,
          onDismiss: noop,
        }).key,
    );
    expect(new Set(keys).size).toBe(3);
  });
});

describe("noticeToast", () => {
  it("caps actions at two and makes errors urgent", () => {
    const notice: Notice = {
      key: "k",
      channel: "upload",
      kind: "error",
      title: "Couldn't upload register-07.jpg",
      actions: [
        { label: "A", onClick: noop },
        { label: "B", onClick: noop },
        { label: "C", onClick: noop },
      ],
    };
    const toast = noticeToast(notice);
    expect(toast.data.actions).toHaveLength(2);
    expect(toast.priority).toBe("high");
    expect(toast.timeout).toBe(0);
  });
});

// Ported from LinkedViewActivityToast.test.tsx.
describe("linked view notice", () => {
  it("renders a linked view result without an action", () => {
    const notice = linkedViewNotice(
      {
        state: "success",
        title: "Linked feature located",
        message: "Located 1 matching map feature.",
      },
      {},
    );
    expect(notice.eyebrow).toBe("Linked view");
    expect(notice.title).toBe("Linked feature located");
    expect(notice.description).toBe("Located 1 matching map feature.");
    expect(notice.kind).toBe("success");
    expect(notice.actions).toEqual([]);
    expect(notice.dismissLabel).toBeUndefined();
  });

  it("retries and dismisses from the notice", () => {
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    const notice = linkedViewNotice(
      {
        state: "error",
        title: "Linked selection lookup failed",
        message: "The map query timed out.",
      },
      { onRetry, onDismiss },
    );
    expect(notice.kind).toBe("error");
    expect(notice.actions?.[0]?.ariaLabel).toBe(
      "Retry Linked selection lookup failed",
    );
    expect(notice.dismissLabel).toBe("Dismiss Linked selection lookup failed");
    notice.actions?.[0]?.onClick();
    notice.onDismiss?.();
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("stays while working", () => {
    const notice = linkedViewNotice(
      { state: "working", title: "Looking up", message: "…" },
      {},
    );
    expect(noticeToast(notice).timeout).toBe(0);
    expect(notice.tone).toBe("progress");
  });
});

describe("room banner state", () => {
  it("shows nothing but the status while current", () => {
    expect(roomBannerState("current", "ready", null)).toEqual({
      kind: "current",
    });
  });

  it("shows the stale sentence with Try again once reconnecting stopped", () => {
    expect(roomBannerState("stale", "stopped", "reconnect_exhausted")).toEqual({
      kind: "banner",
      message: "Showing the last saved version. Editing is paused.",
      retry: true,
      reload: true,
    });
    expect(roomBannerState("stale", "reconnecting", null)).toMatchObject({
      retry: false,
      reload: true,
    });
  });

  it("asks for a reload when the protocols disagree", () => {
    expect(
      roomBannerState("stale", "stopped", "protocol_incompatible"),
    ).toMatchObject({ retry: false, reload: true });
  });

  it("says it is loading while the first connection runs", () => {
    expect(roomBannerState("unavailable", "connecting", null)).toEqual({
      kind: "banner",
      message: "Loading the latest version. Editing is paused.",
      retry: false,
      reload: false,
    });
  });
});

describe("runOutcomeInView", () => {
  it("is true only while Steps or Runs is open", () => {
    expect(runOutcomeInView({ open: true, view: "steps" })).toBe(true);
    expect(runOutcomeInView({ open: true, view: "runs" })).toBe(true);
    expect(runOutcomeInView({ open: true, view: "files" })).toBe(false);
    expect(runOutcomeInView({ open: false, view: "steps" })).toBe(false);
  });
});

describe("notice defaults across entry paths", () => {
  it.each(["high", "low"] as const)(
    "uses %s priority for errors when requested",
    (priority) => {
      const standing = noticeToast({
        key: "save",
        channel: "authoring",
        kind: "error",
        title: "Failed",
        priority,
      });
      const once = withNoticeDefaults({
        type: "error",
        title: "Failed",
        priority,
      });

      expect(standing.priority).toBe(priority);
      expect(once.priority).toBe(priority);
    },
  );

  it("announces one-off errors urgently by default", () => {
    const toast = withNoticeDefaults({
      type: "error",
      title: "Could not undo",
    });

    expect(toast.priority).toBe("high");
    expect(toast.timeout).toBe(0);
  });

  it("allows extra time for each available Run action", () => {
    const notice: Notice = {
      key: "run",
      channel: "run",
      kind: "success",
      title: "Run finished.",
    };
    const review = { label: "Review", onClick: noop };
    const compare = { label: "Compare", onClick: noop };

    const plain = noticeToast(notice);
    const single = noticeToast({ ...notice, actions: [review] });
    const both = noticeToast({ ...notice, actions: [review, compare] });
    const once = withNoticeDefaults({
      type: "success",
      title: notice.title,
      actionProps: { children: "Review" },
    });

    expect(single.timeout).toBeGreaterThan(plain.timeout);
    expect(both.timeout).toBeGreaterThan(single.timeout);
    expect(once.timeout).toBe(single.timeout);
  });

  it("allows more time to read long copy while keeping progress persistent", () => {
    const description = "More text to read. ".repeat(10);

    const toast = withNoticeDefaults({
      title: "Saved",
      type: "success",
      description,
    });
    const progress = withNoticeDefaults({
      title: "Saving",
      type: "progress",
      description,
    });

    expect(toast.timeout).toBeGreaterThan(NOTICE_DURATION_MS.success);
    expect(progress.timeout).toBe(0);
  });
});
