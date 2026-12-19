import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ProjectViewStatus } from "../project-views";
import { UseViewFrame, NewSourceDataNotice } from "./UseViewFrame";
import type { StageView, PaneSource } from "./stage-types";
import { hasNewerSources } from "./view-source-freshness";

function page(
  status: ProjectViewStatus,
  onEdit?: () => void,
  disconnected = false,
) {
  return renderToStaticMarkup(
    <UseViewFrame
      status={status}
      projectName="Mogilev"
      title="Locations"
      onEdit={onEdit}
      onRetry={vi.fn()}
      disconnected={disconnected}
    >
      <section>с. Маслаки</section>
    </UseViewFrame>,
  );
}

describe("shared view", () => {
  it.each(["pending", "ambiguous", "missing", "none"] as const)(
    "never mounts a view or editor when the target is %s",
    (status) => {
      const html = page(status, vi.fn());
      expect(html).not.toContain("с. Маслаки");
      expect(html).not.toContain(">Edit<");
      expect(html).toContain(
        status === "pending" ? "Opening view" : "data-use-unavailable",
      );
    },
  );
  it("only lets the author return to Edit", () => {
    expect(page("ready")).toContain("с. Маслаки");
    expect(page("ready")).not.toContain(">Edit<");
    expect(page("ready", vi.fn())).toContain(">Edit<");
  });
  it("keeps the review on screen when the connection drops", () => {
    const html = page("ready", undefined, true);
    expect(html).toContain("Reconnect");
    expect(html).toContain("с. Маслаки");
  });
  it("explains a source change without exposing technical output counts", () => {
    const text = renderToStaticMarkup(<NewSourceDataNotice />);
    expect(text).toContain(
      "A newer version of the data behind this view is available.",
    );
    expect(text).not.toContain("out of date");
  });
});

function view(source: PaneSource): StageView {
  return {
    id: "view-1",
    root: { kind: "leaf", paneId: "names" },
    panes: { names: { id: "names", source } },
    activePaneId: "names",
    maximizedPaneId: null,
    coordinator: null,
  };
}

describe("data in the shared view", () => {
  const stale = { state: "stale", lastResultFingerprint: "previous" } as const;
  const old = { places: stale };
  const link = [{ source: "places", target: "gazetteer" }];
  const saved = new Map<string, "decisions">();
  const output = { kind: "output", nodeId: "places", port: "names" } as const;
  it("identifies the visible output or named card, excluding unrelated changes and frozen history", () => {
    expect(hasNewerSources(view(output), [], [], old, saved)).toBe(true);
    expect(
      hasNewerSources(
        view({ ...output, historyId: "snapshot" }),
        [],
        [],
        old,
        saved,
      ),
    ).toBe(false);
    expect(
      hasNewerSources(
        view({ kind: "card", cardId: "gazetteer" }),
        [],
        link,
        old,
        saved,
      ),
    ).toBe(true);
    expect(
      hasNewerSources(
        view({ kind: "card", cardId: "other" }),
        [],
        link,
        old,
        saved,
      ),
    ).toBe(false);
  });
  it("does not interpret failures, unrun steps or saved decisions as new sources", () => {
    expect(
      hasNewerSources(
        view(output),
        [],
        [],
        { places: { ...stale, state: "failed" } },
        saved,
      ),
    ).toBe(false);
    expect(
      hasNewerSources(
        view(output),
        [],
        [],
        { places: { ...stale, lastResultFingerprint: null } },
        saved,
      ),
    ).toBe(false);
    expect(
      hasNewerSources(
        view(output),
        [],
        [],
        old,
        new Map([["places", "decisions"]]),
      ),
    ).toBe(false);
  });
  it("checks the queue inputs, ignoring disabled links and the queue's own pending recomputation", () => {
    const queue = view({ kind: "decision-queue", nodeId: "review" });
    const input = { source: "places", target: "review", targetPort: "items" };
    expect(hasNewerSources(queue, [input], [], { review: stale }, saved)).toBe(
      false,
    );
    expect(hasNewerSources(queue, [input], [], old, saved)).toBe(true);
    expect(
      hasNewerSources(
        queue,
        [{ ...input, targetPort: "candidates" }],
        [],
        old,
        saved,
      ),
    ).toBe(true);
    expect(
      hasNewerSources(
        queue,
        [{ ...input, data: { enabled: false, collectionMode: "direct" } }],
        [],
        old,
        saved,
      ),
    ).toBe(false);
    expect(
      hasNewerSources(
        queue,
        [{ ...input, targetPort: "decisions" }],
        [],
        old,
        saved,
      ),
    ).toBe(false);
  });
});
