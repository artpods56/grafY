// @vitest-environment jsdom

import * as React from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PaneSourcePicker,
  samePaneSource,
  type PaneSourceOption,
} from "./PaneSourcePicker";
import { StageHost, type StageHostProps } from "./StageHost";
import { StageModeContext } from "./stage-mode";
import type { PaneSource, StageView } from "./stage-types";
import { StageObservation } from "../presence/view-session-context";
import type { ViewSnapshot } from "@/lib/api/contract";
import { SchemaArtifactEditor } from "../../artifacts/editors/SchemaArtifactEditor";
import { useViewSessionPane } from "../../artifacts/presentation/view-session-context";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function mount(element: React.ReactElement): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => root.render(element));
  return container;
}

function staticHost(element: React.ReactElement): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(element);
  return host;
}

const single: StageView = {
  id: "view",
  title: "Parish registers",
  root: { kind: "leaf", paneId: "a" },
  panes: { a: { id: "a", source: { kind: "card", cardId: "card-a" } } },
  activePaneId: "a",
  maximizedPaneId: null,
  coordinator: null,
};

const pair: StageView = {
  ...single,
  root: {
    kind: "split",
    id: "s",
    axis: "row",
    ratio: 0.5,
    first: { kind: "leaf", paneId: "a" },
    second: { kind: "leaf", paneId: "b" },
  },
  panes: {
    ...single.panes,
    b: { id: "b", source: { kind: "node", nodeId: "n" } },
  },
};

function hostProps(overrides: Partial<StageHostProps> = {}): StageHostProps {
  return {
    view: single,
    compact: false,
    onCloseStage: vi.fn(),
    onActivatePane: vi.fn(),
    onResizeSplit: vi.fn(),
    renderPane: (pane) => <p data-body={pane.id}>{pane.id}</p>,
    ...overrides,
  };
}

function pressEscape(target: EventTarget = document.body) {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  React.act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

describe("StageHost", () => {
  const dataPair: StageView = {
    ...pair,
    panes: {
      ...single.panes,
      b: { id: "b", source: { kind: "output", nodeId: "n", port: "text" } },
    },
  };

  it("saves from the Stage while a sibling pane shows an inline listbox", () => {
    const save = vi.fn();
    const host = mount(
      <StageHost
        {...hostProps({
          view: pair,
          onSaveShortcut: save,
          renderPane: (pane) =>
            pane.id === "a" ? (
              <button>Review row</button>
            ) : (
              <div role="listbox" aria-label="Related data" />
            ),
        })}
      />,
    );
    const row = host.querySelector<HTMLButtonElement>(
      '[data-stage-pane-id="a"] button',
    )!;
    row.focus();
    const event = new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });

    React.act(() => {
      row.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(save).toHaveBeenCalledOnce();
  });

  it.each(["dialog", "menu", "listbox"])(
    "does not save from the body under an open %s",
    (role) => {
      const save = vi.fn();
      mount(<StageHost {...hostProps({ onSaveShortcut: save })} />);
      const popup = document.createElement("div");
      popup.setAttribute("role", role);
      popup.setAttribute("data-open", "");
      document.body.append(popup);
      const event = new KeyboardEvent("keydown", {
        key: "s",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });

      React.act(() => {
        document.body.dispatchEvent(event);
      });

      expect(event.defaultPrevented).toBe(false);
      expect(save).not.toHaveBeenCalled();
    },
  );

  it.each([
    <input key="input" />,
    <textarea key="textarea" />,
    <select key="select" />,
    <div key="editable" contentEditable />,
    <React.Fragment key="combobox">
      <button role="combobox" aria-expanded="true" aria-controls="choices">
        Show pages
      </button>
      <div id="choices" role="listbox" />
    </React.Fragment>,
    <div key="listbox" role="listbox" />,
    <div key="option" role="option" aria-selected="false" />,
    <div key="menuitem" role="menuitem" />,
  ])("leaves save shortcuts to a nested $key", (control) => {
    const save = vi.fn();
    const host = mount(
      <StageHost
        {...hostProps({
          header: control,
          onSaveShortcut: save,
          onSaveNextShortcut: save,
        })}
      />,
    );
    const target = host.querySelector(
      "[data-stage-header]",
    )!.firstElementChild!;
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });

    React.act(() => {
      target.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    {
      target: '[aria-label="Name for field 1"]',
      keys: { ctrlKey: true, isComposing: true },
    },
    {
      target: '[aria-label="Name for field 1"]',
      keys: { metaKey: true, keyCode: 229 },
    },
    { target: '[role="combobox"]', keys: { ctrlKey: true } },
    {
      target: '[aria-label="Format name"]',
      keys: { metaKey: true },
      menu: true,
    },
  ])(
    "keeps a schema correction open on $keys + Enter in $target",
    async ({ target, keys, menu }) => {
      const save = vi.fn();
      const value = JSON.stringify({
        type: "object",
        properties: { city: { type: "string" } },
      });
      const host = mount(
        <StageHost
          {...hostProps({
            onSaveNextShortcut: save,
            header: menu
              ? createPortal(<div role="menu" />, document.body)
              : null,
            renderPane: () => (
              <div data-review-editor="">
                <SchemaArtifactEditor
                  workspaceId="ws"
                  artifactType="json.schema"
                  schemaVersion={1}
                  surface="reading"
                  initialPayload={{ value }}
                  onSave={save}
                  onCancel={vi.fn()}
                />
              </div>
            ),
          })}
        />,
      );
      await React.act(async () => vi.dynamicImportSettled());
      const control = host.querySelector<HTMLElement>(
        `[data-review-editor] ${target}`,
      )!;
      const event = new KeyboardEvent("keydown", {
        key: "Enter",
        ...keys,
        bubbles: true,
        cancelable: true,
      });

      await React.act(async () => {
        control.dispatchEvent(event);
      });

      expect(save).not.toHaveBeenCalled();
    },
  );

  it("leaves shortcuts in a portalled popup to that popup", () => {
    const onSaveShortcut = vi.fn();
    const props = hostProps({
      onSaveShortcut,
      header: createPortal(<input aria-label="Popup search" />, document.body),
    });
    mount(<StageHost {...props} />);
    const search = document.querySelector("input")!;
    search.focus();
    const event = new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });

    React.act(() => {
      search.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(false);
    expect(onSaveShortcut).not.toHaveBeenCalled();
  });

  it("locks split, drag, maximize and Escape in Use even for an editable View", () => {
    const renderPane = vi.fn<StageHostProps["renderPane"]>((pane) => (
      <p>{pane.id}</p>
    ));
    const props = hostProps({
      view: { ...dataPair, maximizedPaneId: "a" },
      onToggleMaximize: vi.fn(),
      onMovePane: vi.fn(),
      renderPane,
    });
    const host = mount(
      <StageModeContext.Provider value="use">
        <StageHost {...props} />
      </StageModeContext.Provider>,
    );
    expect(host.querySelector("[data-stage-mode=use]")).not.toBeNull();
    expect(host.querySelector('[role="separator"]')).toBeNull();
    expect(host.querySelector("[data-stage-collapsed-pane]")).toBeNull();
    expect(host.querySelectorAll("[data-stage-pane-id]")).toHaveLength(2);
    for (const [, meta] of renderPane.mock.calls) {
      expect(meta.canClose).toBe(false);
      expect(meta.canSplit).toBe(false);
      expect(meta.onHeaderDragStart).toBeUndefined();
    }
    pressEscape();
    expect(props.onCloseStage).not.toHaveBeenCalled();
    expect(props.onToggleMaximize).not.toHaveBeenCalled();
    expect(props.onResizeSplit).not.toHaveBeenCalled();
    expect(props.onMovePane).not.toHaveBeenCalled();
  });

  it("lets a phone reader switch panes without another toolbar or a route to the canvas", () => {
    const props = hostProps({
      compact: true,
      view: dataPair,
      paneLabel: (pane) => (pane.id === "a" ? "Map" : "Transcript"),
      barActions: <button type="button">Split</button>,
    });
    const host = mount(
      <StageModeContext.Provider value="use">
        <StageHost {...props} />
      </StageModeContext.Provider>,
    );
    expect(host.querySelector("[data-stage-bar]")).toBeNull();
    expect(host.textContent).not.toContain("Split");
    const switcher = host.querySelector("[data-stage-switcher]");
    const pane = [
      ...(switcher?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []),
    ].find((button) => button.textContent === "Transcript");
    expect(pane).toBeDefined();
    React.act(() => pane?.click());
    expect(props.onActivatePane).toHaveBeenCalledWith("b");
    expect(props.onCloseStage).not.toHaveBeenCalled();
  });

  it("omits author-only siblings before rendering, without changing the saved layout", () => {
    const view = { ...pair, activePaneId: "b" };
    const renderPane = vi.fn<StageHostProps["renderPane"]>((pane) => (
      <p>{pane.id}</p>
    ));
    const host = staticHost(
      <StageModeContext.Provider value="use">
        <StageHost {...hostProps({ view, renderPane })} />
      </StageModeContext.Provider>,
    );
    expect(renderPane).toHaveBeenCalledOnce();
    expect(
      host
        .querySelector('[data-stage-pane-id="a"]')
        ?.getAttribute("data-stage-pane-active"),
    ).toBe("true");
    expect(host.querySelector('[data-stage-pane-id="b"]')).toBeNull();
    expect(view.activePaneId).toBe("b");
    expect(view.root.kind).toBe("split");
    expect(Object.keys(view.panes)).toEqual(["a", "b"]);
  });

  it("never mounts live queries, a chooser or data flow from a shared link", () => {
    const sources: PaneSource[] = [
      { kind: "live-tool", nodeId: "lookup" },
      { kind: "chooser" },
      { kind: "flow" },
      { kind: "node", nodeId: "lookup" },
    ];
    for (const source of sources) {
      const renderPane = vi.fn();
      const host = staticHost(
        <StageModeContext.Provider value="use">
          <StageHost
            {...hostProps({
              view: { ...single, panes: { a: { id: "a", source } } },
              renderPane,
            })}
          />
        </StageModeContext.Provider>,
      );
      expect(renderPane).not.toHaveBeenCalled();
      expect(host.querySelector('[role="status"]')?.textContent).toContain(
        "No data",
      );
      expect(host.querySelector("button")).toBeNull();
    }
  });

  it("draws no quiet bar on desktop; the project bar's switch owns closing", () => {
    const host = staticHost(<StageHost {...hostProps()} />);
    const section = host.querySelector("section");
    expect(section?.getAttribute("data-stage-host")).toBe("true");
    expect(section?.getAttribute("aria-label")).toBe("Parish registers");
    expect(host.querySelector("[data-stage-bar]")).toBeNull();
    expect(host.querySelector("[data-stage-title]")).toBeNull();
    expect(host.querySelector("[data-stage-pane-count]")).toBeNull();
    expect(
      host.querySelector('button[aria-label="Back to canvas"]'),
    ).toBeNull();
    expect(host.querySelector('[data-body="a"]')).not.toBeNull();
  });

  it("falls back to View, counts panes, and draws bar actions on compact", () => {
    const host = staticHost(
      <StageHost
        {...hostProps({
          compact: true,
          view: { ...pair, title: undefined },
          barActions: <button type="button">Split</button>,
        })}
      />,
    );
    expect(host.querySelector("[data-stage-title]")?.textContent).toBe("View");
    expect(host.querySelector("[data-stage-pane-count]")?.textContent).toBe(
      "2 panes",
    );
    expect(host.querySelector("[data-stage-bar]")?.textContent).toContain(
      "Split",
    );
  });

  it("closes the Stage from Back on compact", () => {
    const onCloseStage = vi.fn();
    const container = mount(
      <StageHost {...hostProps({ compact: true, onCloseStage })} />,
    );
    React.act(() => {
      container
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Back to canvas"]',
        )!
        .click();
    });
    expect(onCloseStage).toHaveBeenCalledTimes(1);
  });

  it("draws a coordinator's header, banners and footer in place of its bar", () => {
    const host = staticHost(
      <StageHost
        {...hostProps({
          header: <div data-testid="review-header">Review</div>,
          banners: <div role="status">Someone else saved</div>,
          footer: <nav aria-label="Pages">1 2 3</nav>,
          barActions: <button type="button">Split</button>,
        })}
      />,
    );
    expect(host.querySelector("[data-stage-bar]")).toBeNull();
    expect(
      host.querySelector("[data-stage-header] [data-testid=review-header]"),
    ).not.toBeNull();
    expect(host.querySelector("[data-stage-banners]")?.textContent).toBe(
      "Someone else saved",
    );
    expect(host.querySelector("[data-stage-footer] nav")).not.toBeNull();
    expect(host.textContent).not.toContain("Split");
  });

  it("closes on Escape from the focused split separator", () => {
    const onCloseStage = vi.fn();
    const host = mount(
      <StageHost {...hostProps({ view: pair, onCloseStage })} />,
    );
    const separator = host.querySelector<HTMLElement>('[role="separator"]')!;
    separator.focus();

    const event = pressEscape(separator);

    expect(event.defaultPrevented).toBe(true);
    expect(onCloseStage).toHaveBeenCalledOnce();
  });

  it.each(["j", "r", "v"])(
    "leaves %s on a split separator to the decision queue",
    (key) => {
      const view: StageView = {
        ...pair,
        coordinator: { kind: "decision-queue", nodeId: "n" },
      };
      const host = mount(<StageHost {...hostProps({ view })} />);
      const separator = host.querySelector<HTMLElement>('[role="separator"]')!;
      const onKey = vi.fn();
      window.addEventListener("keydown", onKey);

      try {
        separator.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );

        expect(onKey).toHaveBeenCalledOnce();
      } finally {
        window.removeEventListener("keydown", onKey);
      }
    },
  );

  it("closes on Escape, but not from a field", () => {
    const onCloseStage = vi.fn();
    const container = mount(
      <StageHost
        {...hostProps({
          onCloseStage,
          renderPane: () => <input aria-label="Name" />,
        })}
      />,
    );
    pressEscape(container.querySelector("input")!);
    expect(onCloseStage).not.toHaveBeenCalled();
    const event = pressEscape();
    expect(onCloseStage).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("restores a maximized pane before closing", () => {
    const onCloseStage = vi.fn();
    const onToggleMaximize = vi.fn();
    mount(
      <StageHost
        {...hostProps({
          view: { ...pair, maximizedPaneId: "b" },
          onCloseStage,
          onToggleMaximize,
        })}
      />,
    );
    pressEscape();
    expect(onToggleMaximize).toHaveBeenCalledWith("b");
    expect(onCloseStage).not.toHaveBeenCalled();
  });

  it("leaves Escape to a coordinator that owns it", () => {
    const onCloseStage = vi.fn();
    mount(
      <StageHost {...hostProps({ onCloseStage, disableEscapeClose: true })} />,
    );
    const event = pressEscape();
    expect(onCloseStage).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("outlines the pane a Data flow tile points at without remounting a pane", () => {
    let mounts = 0;
    function Body({ id }: { readonly id: string }) {
      React.useEffect(() => {
        mounts += 1;
      }, []);
      return <p data-body={id}>{id}</p>;
    }
    const renderPane: StageHostProps["renderPane"] = (pane) => (
      <Body id={pane.id} />
    );
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    React.act(() =>
      root.render(<StageHost {...hostProps({ view: pair, renderPane })} />),
    );
    const before = container.querySelector("[data-body='a']");
    expect(mounts).toBe(2);
    // The Stage has no drawer row any more: Data flow is a tile.
    expect(container.querySelector("[data-stage-flow-drawer-row]")).toBeNull();

    React.act(() =>
      root.render(
        <StageHost
          {...hostProps({ view: pair, renderPane, highlightedPaneId: "b" })}
        />,
      ),
    );
    expect(
      container
        .querySelector("[data-stage-pane-id='b']")
        ?.getAttribute("data-stage-pane-flow-highlighted"),
    ).toBe("true");
    expect(container.querySelector("[data-body='a']")).toBe(before);
    expect(mounts).toBe(2);
  });
});

const sessionSnapshot: ViewSnapshot = {
  session_id: "sess-1",
  view_id: "view-1",
  graph_id: "main",
  revision: 7,
  active_pane_id: "b",
  view_title: "Historical sources",
  expires_at: "2030-01-01T00:00:00Z",
  panes: [
    {
      pane_id: "b",
      selection: null,
      filters: [],
      viewport: null,
      candidates: null,
    },
  ],
};

describe("StageHost view-session observation", () => {
  it("frames the Stage in the followed participant's colour", () => {
    const host = staticHost(
      <StageObservation.Provider
        value={{ snapshot: sessionSnapshot, following: true, color: "#teal" }}
      >
        <StageHost {...hostProps({ view: pair })} />
      </StageObservation.Provider>,
    );
    const section = host.querySelector("section");
    expect(section?.getAttribute("data-view-session-following")).toBe("true");
    const frame = host.querySelector("[data-stage-follow-frame]");
    expect(frame).not.toBeNull();
  });

  it("draws no frame when the snapshot is local (after takeover) or absent", () => {
    const local = staticHost(
      <StageObservation.Provider
        value={{ snapshot: sessionSnapshot, following: false, color: "#teal" }}
      >
        <StageHost {...hostProps()} />
      </StageObservation.Provider>,
    );
    expect(local.querySelector("[data-stage-follow-frame]")).toBeNull();
    expect(
      local
        .querySelector("section")
        ?.getAttribute("data-view-session-following"),
    ).toBeNull();
    const none = staticHost(<StageHost {...hostProps()} />);
    expect(none.querySelector("[data-stage-follow-frame]")).toBeNull();
  });

  it("marks the session's active pane and hands each pane its session data", () => {
    function Probe({ id }: { readonly id: string }) {
      const sessionPane = useViewSessionPane();
      return (
        <p
          data-body={id}
          data-session={sessionPane ? sessionPane.session_id : ""}
        >
          {sessionPane
            ? `${sessionPane.session_id}@${sessionPane.revision}`
            : "none"}
        </p>
      );
    }
    const host = staticHost(
      <StageObservation.Provider
        value={{ snapshot: sessionSnapshot, following: true }}
      >
        <StageHost
          {...hostProps({
            view: pair,
            renderPane: (pane) => <Probe id={pane.id} />,
          })}
        />
      </StageObservation.Provider>,
    );
    expect(
      host
        .querySelector('[data-stage-pane-id="b"]')
        ?.getAttribute("data-view-session-focus"),
    ).toBe("true");
    expect(
      host
        .querySelector('[data-stage-pane-id="a"]')
        ?.getAttribute("data-view-session-focus"),
    ).toBeNull();
    expect(host.querySelector('[data-body="b"]')?.textContent).toBe("sess-1@7");
    expect(host.querySelector('[data-body="a"]')?.textContent).toBe("none");
  });

  it("leaves Escape to the follow hook: a handled key does not close the Stage", () => {
    const onCloseStage = vi.fn();
    // The follow hook's window capture listener marks the key and stops it,
    // exactly as useViewFollow does on Escape while following.
    const onWindowCapture = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("keydown", onWindowCapture, true);
    try {
      mount(<StageHost {...hostProps({ onCloseStage })} />);
      const event = pressEscape();
      expect(event.defaultPrevented).toBe(true);
      expect(onCloseStage).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", onWindowCapture, true);
    }
  });
});

const ref = {
  artifact_id: "11111111-1111-1111-1111-111111111111",
  artifact_type: "table.rows",
  schema_version: 1,
  content_hash: "abc",
};

describe("samePaneSource", () => {
  const cases: readonly [PaneSource, PaneSource, PaneSource][] = [
    [
      { kind: "output", nodeId: "n", port: "out" },
      { kind: "output", nodeId: "n", port: "out", historyId: null },
      { kind: "output", nodeId: "n", port: "out", historyId: "h1" },
    ],
    [
      { kind: "card", cardId: "c" },
      { kind: "card", cardId: "c" },
      { kind: "card", cardId: "d" },
    ],
    [
      { kind: "artifact", ref, title: "Rows" },
      { kind: "artifact", ref: { ...ref }, title: "Renamed" },
      { kind: "artifact", ref: { ...ref, schema_version: 2 } },
    ],
    [
      { kind: "node", nodeId: "n" },
      { kind: "node", nodeId: "n" },
      { kind: "node", nodeId: "m" },
    ],
    [
      { kind: "review-slot", role: "source" },
      { kind: "review-slot", role: "source" },
      { kind: "review-slot", role: "output" },
    ],
    [
      { kind: "decision-queue", nodeId: "n" },
      { kind: "decision-queue", nodeId: "n" },
      { kind: "decision-queue", nodeId: "m" },
    ],
  ];

  it.each(cases)("matches %o by identity", (source, same, other) => {
    expect(samePaneSource(source, same)).toBe(true);
    expect(samePaneSource(source, other)).toBe(false);
  });

  it("never matches across kinds or against nothing", () => {
    expect(
      samePaneSource(
        { kind: "node", nodeId: "n" },
        {
          kind: "decision-queue",
          nodeId: "n",
        },
      ),
    ).toBe(false);
    expect(samePaneSource({ kind: "card", cardId: "c" }, null)).toBe(false);
    expect(samePaneSource(undefined, undefined)).toBe(false);
  });
});

const options: readonly PaneSourceOption[] = [
  {
    id: "card-1",
    group: "cards",
    mark: { kind: "artifact", artifactTypeId: "geo.map_document" },
    label: "Map of the parish",
    source: { kind: "card", cardId: "c1" },
  },
  {
    id: "out-1",
    group: "outputs",
    mark: { kind: "artifact", artifactTypeId: "scalar.text" },
    label: "Transcription",
    detail: "Text value",
    source: { kind: "output", nodeId: "n1", port: "text" },
  },
  {
    id: "step-1",
    group: "steps",
    mark: { kind: "settings" },
    label: "OCR",
    source: { kind: "node", nodeId: "n1" },
  },
];

function openPicker(element: React.ReactElement) {
  const container = mount(element);
  React.act(() => {
    container.querySelector<HTMLButtonElement>("button")!.click();
  });
  const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
  if (!menu) throw new Error("The picker did not open");
  return menu;
}

describe("PaneSourcePicker", () => {
  it("draws only its trigger while closed", () => {
    const host = staticHost(
      <PaneSourcePicker
        trigger={<button type="button">Show…</button>}
        options={options}
        onSelect={vi.fn()}
      />,
    );
    expect(host.textContent).toBe("Show…");
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });

  it("groups options as Canvas cards, Step outputs, Step settings and checks the current one", () => {
    const menu = openPicker(
      <PaneSourcePicker
        trigger={<button type="button">Show…</button>}
        options={options}
        currentSource={{ kind: "card", cardId: "c1" }}
        onSelect={vi.fn()}
      />,
    );
    const groups = [...menu.querySelectorAll("[data-pane-source-group]")];
    expect(groups.map((g) => g.getAttribute("data-pane-source-group"))).toEqual(
      ["cards", "outputs", "steps"],
    );
    expect(groups[0]?.textContent).toContain("Canvas cards");
    expect(groups[0]?.textContent).toContain("Map of the parish");
    expect(groups[1]?.textContent).toContain("Step outputs");
    expect(groups[1]?.textContent).toContain("Text value");
    const checked = [
      ...menu.querySelectorAll('[role="menuitemradio"][aria-checked="true"]'),
    ];
    expect(checked.map((item) => item.textContent)).toEqual([
      "Map of the parish",
    ]);
  });

  it("reports the picked source", () => {
    const onSelect = vi.fn();
    const menu = openPicker(
      <PaneSourcePicker
        trigger={<button type="button">Split right</button>}
        options={options}
        onSelect={onSelect}
      />,
    );
    const item = [
      ...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ].find((row) => row.textContent === "OCR")!;
    React.act(() => item.click());
    expect(onSelect).toHaveBeenCalledWith({ kind: "node", nodeId: "n1" });
  });

  it("says so when there is nothing to pick", () => {
    const menu = openPicker(
      <PaneSourcePicker
        trigger={<button type="button">Show…</button>}
        options={[]}
        onSelect={vi.fn()}
        emptyLabel="No outputs yet"
      />,
    );
    expect(menu.querySelector("[data-pane-source-empty]")?.textContent).toBe(
      "No outputs yet",
    );
  });
});
