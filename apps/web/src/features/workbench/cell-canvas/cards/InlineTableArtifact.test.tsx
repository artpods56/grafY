// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig, unstable_serialize } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { canvasKeysReachingWindow } from "../../test/canvas-keys";

import type { ArtifactRef, CreateArtifactResponse, TablePage } from "@/lib/api";
import { pickSelectOption } from "@/components/ui/select.test-helpers";
import {
  EMPTY_ARTIFACT_KEY_SELECTION,
  type ArtifactViewerInteractionContext,
} from "../../artifacts/artifact-interactions";
import { INLINE_TABLE_MAX_CELLS } from "../../artifacts/artifact-renderers/inline-table-edit-session";
import { TableArtifactRenderer } from "../../artifacts/artifact-renderers/table-renderer";
import { InlineTableArtifact } from "./InlineTableArtifact";

const api = vi.hoisted(() => ({
  createArtifact: vi.fn(),
  fetchArtifactJsonPayload: vi.fn(),
  getArtifactTableSchema: vi.fn(),
  getArtifactTablePage: vi.fn(),
  getArtifactTableCell: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  ...api,
}));

vi.mock("@/features/workspaces/WorkspaceLayout", () => ({
  useWorkspaceContext: () => ({ workspace: { id: "ws-1" } }),
}));

const artifact: ArtifactRef = {
  artifact_id: "table-original",
  artifact_type: "table.data",
  schema_version: 1,
};
const created: CreateArtifactResponse = {
  ...artifact,
  artifact_id: "table-derived",
  content_hash: "derived-hash",
  created_at: "2026-12-07T08:00:00Z",
  derived_from_artifact_id: artifact.artifact_id,
};
const payload = {
  columns: [
    { id: "name", title: "Name", value_type: "text" },
    { id: "count", title: "Count", value_type: "integer" },
  ],
  rows: [
    { name: "Alpha", count: 1 },
    { name: "Full value on source row two", count: 2 },
  ],
} satisfies { columns: TablePage["columns"]; rows: Record<string, unknown>[] };

const schema = { columns: payload.columns, total_rows: 2 };
const page = {
  columns: payload.columns,
  rows: [
    {
      name: { display: "Full value…", truncated: true },
      count: { display: 2, truncated: false },
    },
  ],
  offset: 0,
  limit: 50,
  column_offset: 0,
  column_limit: 25,
  row_indices: [1],
  total_rows: 2,
  total_columns: 2,
} satisfies TablePage;

function changeValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const prototype =
    element instanceof HTMLInputElement
      ? HTMLInputElement.prototype
      : HTMLTextAreaElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (!setter) throw new Error("Missing native value setter");
  setter.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function key(
  element: Element,
  value: string,
  modifiers: KeyboardEventInit = {},
) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: value,
    ...modifiers,
  });
  element.dispatchEvent(event);
  return event;
}

describe("InlineTableArtifact", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onEditingChange = vi.fn();
  const onSaveArtifact = vi.fn();

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.resetAllMocks();
    api.getArtifactTableSchema.mockResolvedValue(schema);
    api.getArtifactTablePage.mockResolvedValue(page);
    api.fetchArtifactJsonPayload.mockResolvedValue(payload);
    api.createArtifact.mockResolvedValue(created);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await React.act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  async function mount(
    overrides: Partial<React.ComponentProps<typeof InlineTableArtifact>> = {},
    strict = false,
  ) {
    function Card() {
      const [editing, setEditing] = React.useState(overrides.editing ?? false);
      const [current, setCurrent] = React.useState(artifact);
      return (
        <InlineTableArtifact
          workspaceId="ws-1"
          plateHeight={200}
          selected
          canEditInline
          {...overrides}
          artifact={current}
          editing={editing}
          onEditingChange={(next) => {
            onEditingChange(next);
            setEditing(next);
          }}
          onSaveArtifact={(next) => {
            onSaveArtifact(next);
            setCurrent(next);
          }}
        />
      );
    }
    const card = (
      <SWRConfig value={{ provider: () => new Map() }}>
        <Card />
      </SWRConfig>
    );
    await React.act(async () =>
      root.render(strict ? <React.StrictMode>{card}</React.StrictMode> : card),
    );
  }

  function find<T extends Element>(selector: string) {
    const element = host.querySelector<T>(selector);
    if (!element) throw new Error(`Could not find ${selector}`);
    return element;
  }

  it("only allows flattening an unscrolled canvas table", async () => {
    await mount({ selected: false });
    const viewport = find<HTMLDivElement>('div[aria-label="Table preview"]');
    expect(viewport.hasAttribute("data-table-at-origin")).toBe(true);

    React.act(() => {
      viewport.scrollLeft = 80;
      viewport.dispatchEvent(new Event("scroll"));
    });

    expect(viewport.hasAttribute("data-table-at-origin")).toBe(false);

    React.act(() => {
      viewport.scrollLeft = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });

    expect(viewport.hasAttribute("data-table-at-origin")).toBe(true);
  });

  function button(label: string) {
    const found = Array.from(host.querySelectorAll("button")).find(
      (item) => item.textContent?.trim() === label,
    );
    if (!found) throw new Error(`Could not find button ${label}`);
    return found;
  }

  async function press(
    element: Element,
    value: string,
    modifiers: KeyboardEventInit = {},
  ) {
    await React.act(async () => {
      key(element, value, modifiers);
    });
  }

  async function click(label: string) {
    await React.act(async () => button(label).click());
  }

  it("opens a truncated preview at its source row on double-click and saves a derived table", async () => {
    vi.useFakeTimers();
    const interaction: ArtifactViewerInteractionContext = {
      outgoingFields: [],
      incoming: [],
      selection: EMPTY_ARTIFACT_KEY_SELECTION,
      onFieldsChange: vi.fn(),
      onSelectionChange: vi.fn(),
      onActivityChange: vi.fn(),
    };
    await mount({ interaction });
    const target = find<HTMLButtonElement>("td button");
    await React.act(async () => {
      for (const detail of [1, 2]) {
        target.dispatchEvent(
          new MouseEvent("click", { bubbles: true, detail }),
        );
      }
      target.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, detail: 2 }),
      );
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(api.getArtifactTableCell).not.toHaveBeenCalled();
    expect(interaction.onSelectionChange).not.toHaveBeenCalled();
    expect(onEditingChange).toHaveBeenCalledWith(true);
    expect(api.fetchArtifactJsonPayload).toHaveBeenCalledExactlyOnceWith(
      "ws-1",
      "table-original",
      expect.any(AbortSignal),
      expect.any(Function),
    );
    const input = find<HTMLInputElement>('input[aria-label="Name, row 2"]');
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("Full value on source row two");

    await React.act(async () => changeValue(input, "Revised"));
    await press(input, "Enter");
    await click("Save");
    expect(api.createArtifact).toHaveBeenCalledExactlyOnceWith(
      "ws-1",
      {
        artifact_type: "table.data",
        schema_version: 1,
        payload: {
          ...payload,
          rows: [payload.rows[0], { name: "Revised", count: 2 }],
        },
        derived_from_artifact_id: "table-original",
      },
      expect.any(AbortSignal),
    );
    expect(onSaveArtifact).toHaveBeenCalledExactlyOnceWith({
      artifact_type: "table.data",
      schema_version: 1,
      artifact_id: "table-derived",
      content_hash: "derived-hash",
    });
    expect(onEditingChange).toHaveBeenLastCalledWith(false);
    expect(host.querySelector("[data-inline-table-editor]")).toBeNull();
    expect(find('div[aria-label="Table preview"]')).toBeTruthy();
  });

  it("adds a row and a column, opens the title, and undoes both changes", async () => {
    await mount({ editing: true });
    await click("+ Row");
    expect(host.textContent).toContain("3 r");
    const grid = find('[role="grid"]');
    const activeId = grid.getAttribute("aria-activedescendant") ?? "";
    expect(document.getElementById(activeId)?.textContent).toBe("null");
    await click("+ Col");
    const input = find<HTMLInputElement>('input[aria-label="Column title"]');
    expect(input.value).toBe("Column 3");
    await React.act(async () => changeValue(input, "Uncommitted title"));
    await press(input, "z", { ctrlKey: true });
    expect(host.querySelector('input[aria-label="Column title"]')).toBeNull();
    expect(host.textContent).toContain("2 c");
    await click("Undo");
    expect(host.textContent).toContain("2 r");
    expect(button("Save").disabled).toBe(true);
    await click("Cancel");
    expect(host.querySelector("[data-inline-table-editor]")).toBeNull();
    expect(api.createArtifact).not.toHaveBeenCalled();
  });

  it("opens a column title draft when a selected preview header is double-clicked", async () => {
    await mount();
    const header = find('th[scope="col"][title^="Count"]');
    await React.act(async () => {
      header.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const input = find<HTMLInputElement>('input[aria-label="Column title"]');
    expect(input.value).toBe("Count");
    await React.act(async () => changeValue(input, "Quantity"));
    await press(input, "Enter");
    expect(find('button[aria-label="Type for Quantity"]')).toBeTruthy();
  });

  it("blocks mismatches and invalid edits, and retains the draft table when save fails", async () => {
    api.createArtifact.mockRejectedValueOnce(
      new Error("Cannot save right now"),
    );
    await mount({ editing: true });
    await pickSelectOption(
      find('button[aria-label="Type for Count"]'),
      "boolean",
    );
    expect(host.textContent).toContain("2 mismatched cells");
    expect(button("Save").disabled).toBe(true);
    await click("Undo");

    const grid = find('[role="grid"]');
    await press(grid, "ArrowDown");
    await press(grid, "F2");
    const input = find<HTMLInputElement>('input[aria-label="Count, row 1"]');
    await React.act(async () => changeValue(input, "1.5"));
    await press(input, "Enter");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(host.textContent).toContain("Whole number expected");
    await React.act(async () => changeValue(input, "8"));
    await press(input, "Enter");
    await click("Save");
    expect(host.textContent).toContain("Cannot save right now");
    expect(onSaveArtifact).not.toHaveBeenCalled();
    await click("Save");
    expect(api.createArtifact).toHaveBeenLastCalledWith(
      "ws-1",
      {
        artifact_type: "table.data",
        schema_version: 1,
        derived_from_artifact_id: "table-original",
        payload: {
          ...payload,
          rows: [{ name: "Alpha", count: 8 }, payload.rows[1]],
        },
      },
      expect.any(AbortSignal),
    );
    expect(onSaveArtifact).toHaveBeenCalledTimes(1);
  });

  it("retries a failed payload read and closes an oversized table without a retry", async () => {
    api.fetchArtifactJsonPayload.mockRejectedValueOnce(
      new Error("Network unavailable"),
    );
    api.fetchArtifactJsonPayload.mockResolvedValueOnce({
      ...payload,
      rows: Array.from(
        { length: INLINE_TABLE_MAX_CELLS / 2 + 1 },
        () => payload.rows[0],
      ),
    });
    await mount({ editing: true });
    expect(find('[role="alert"]').textContent).toContain("Network unavailable");
    await click("Retry");
    expect(find('[role="alert"]').textContent).toContain(
      "Too large to edit on the card",
    );
    expect(
      Array.from(host.querySelectorAll("button")).some(
        (item) => item.textContent === "Retry",
      ),
    ).toBe(false);
    await click("Close");
    expect(onEditingChange).toHaveBeenLastCalledWith(false);
    expect(host.querySelector("[data-inline-table-editor]")).toBeNull();
  });

  it("ignores a payload that resolves after Cancel", async () => {
    let finishLoad: (() => void) | undefined;
    api.fetchArtifactJsonPayload.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLoad = () => resolve(payload);
        }),
    );
    await mount({ editing: true });
    expect(host.textContent).toContain("Loading table");
    await click("Cancel");
    const signal: unknown = api.fetchArtifactJsonPayload.mock.calls[0]?.[2];
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal instanceof AbortSignal && signal.aborted).toBe(true);
    await React.act(async () => finishLoad?.());
    expect(host.querySelector("[data-inline-table-editor]")).toBeNull();
  });

  it("loads an externally opened editor when React replays mount effects", async () => {
    await mount({ editing: true }, true);
    expect(find('[role="grid"]')).toBeTruthy();
  });

  it.each(["− Col", "Cancel"])(
    "isolates the table's %s button from canvas shortcuts",
    async (label) => {
      await mount({ editing: true, focused: true });
      const target = button(label);

      const escaped = canvasKeysReachingWindow(target);

      expect(escaped).toEqual([]);
    },
  );

  it("keeps the active grid edit during IME confirmation and cancellation", async () => {
    await mount({ editing: true });
    await press(find('[role="grid"]'), "F2");
    const editor = find('input[aria-label="Name, row 1"]');

    await press(editor, "Enter", { keyCode: 229 });
    await press(editor, "Escape", { isComposing: true });

    expect(editor.isConnected).toBe(true);
  });

  it("uses compact controls, keeps keyboard events inside the editor, and confirms discard", async () => {
    await mount({ editing: true, plateHeight: 140 });
    expect(host.textContent).not.toContain("2 r");
    expect(host.textContent).not.toContain("− Col");
    const grid = find('[role="grid"]');
    const canvasKey = vi.fn();
    window.addEventListener("keydown", canvasKey);
    try {
      await press(grid, "Backspace", { ctrlKey: true, shiftKey: true });
      expect(host.querySelectorAll('[role="combobox"]')).toHaveLength(1);
      expect(canvasKey).not.toHaveBeenCalled();
      await press(grid, "Escape");
      expect(find('[aria-live="polite"]').textContent).toBe(
        "Press Esc again to discard",
      );
      await press(grid, "Escape");
      expect(host.querySelector("[data-inline-table-editor]")).toBeNull();
      expect(api.createArtifact).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", canvasKey);
    }
  });

  it("keeps the full toolbar when the card is focused and leaves the grid at Tab boundaries", async () => {
    await mount({ editing: true, focused: true, plateHeight: 100 });
    expect(host.textContent).toContain("2 r");
    expect(button("− Col")).toBeTruthy();
    const grid = find('[role="grid"]');
    await press(grid, "ArrowUp");
    expect(key(grid, "Tab", { shiftKey: true }).defaultPrevented).toBe(false);
    await press(grid, "Tab");
    expect(
      document.getElementById(grid.getAttribute("aria-activedescendant") ?? "")
        ?.textContent,
    ).toContain("Count");
    await press(grid, "Tab");
    expect(
      document.getElementById(grid.getAttribute("aria-activedescendant") ?? "")
        ?.textContent,
    ).toBe("Alpha");
  });

  it("reveals the cursor through the grid's own scroll range at canvas zoom", async () => {
    await mount({ editing: true });
    const grid = find<HTMLDivElement>('[role="grid"]');
    Object.defineProperties(grid, {
      offsetWidth: { value: 100 },
      offsetHeight: { value: 100 },
      clientWidth: { value: 100 },
      clientHeight: { value: 100 },
    });
    vi.spyOn(grid, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 50, 50),
    );
    const next = find<HTMLTableCellElement>(
      "tbody tr:first-child td:nth-of-type(2)",
    );
    vi.spyOn(next, "getBoundingClientRect").mockReturnValue(
      new DOMRect(30, 20, 40, 10),
    );

    await press(grid, "ArrowRight");
    expect(grid.scrollLeft).toBe(40);
    expect(grid.scrollTop).toBe(0);
    expect(host.scrollLeft).toBe(0);
    expect(host.scrollTop).toBe(0);
  });

  it("edits JSON in a value sheet and toggles a null boolean cell", async () => {
    api.fetchArtifactJsonPayload.mockResolvedValueOnce({
      columns: [
        { id: "metadata", title: "Metadata", value_type: "json" },
        { id: "active", title: "Active", value_type: "boolean" },
      ],
      rows: [{ metadata: { page: 1 }, active: null }],
    });
    await mount({ editing: true });
    const grid = find('[role="grid"]');
    await press(grid, "F2");
    const area = find<HTMLTextAreaElement>('textarea[aria-label="JSON value"]');
    expect(area.value).toBe('{\n  "page": 1\n}');
    await React.act(async () => changeValue(area, "{"));
    await click("Apply");
    expect(area.getAttribute("aria-invalid")).toBe("true");
    await React.act(async () => changeValue(area, '{"page":2}'));
    await press(area, "Tab");
    const checkbox = find<HTMLElement>('[role="checkbox"]');
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    await React.act(async () => checkbox.click());
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    await click("Save");
    expect(api.createArtifact).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({
        payload: expect.objectContaining({
          rows: [{ metadata: { page: 2 }, active: true }],
        }),
      }),
      expect.any(AbortSignal),
    );
  });

  it("renders the inspector's read-only preview markup when edit is omitted", () => {
    const schemaKey = ["table-artifact-schema", "ws-1", artifact.artifact_id];
    const pageKey = [
      "table-artifact-page",
      "ws-1",
      artifact.artifact_id,
      0,
      50,
      "name\u0000count",
      JSON.stringify({ filter_groups: [], highlight_groups: [] }),
    ];
    const output = renderToStaticMarkup(
      <SWRConfig
        value={{
          fallback: {
            [unstable_serialize(schemaKey)]: schema,
            [unstable_serialize(pageKey)]: page,
          },
        }}
      >
        <TableArtifactRenderer
          artifact={{
            artifact_id: artifact.artifact_id,
            content_url: "/content",
          }}
          mode="table"
        />
      </SWRConfig>,
    );
    expect(output).toContain(
      'role="region" aria-label="Table preview" tabindex="0"',
    );
    expect(output).toContain('<th scope="col"');
    expect(output).toContain('title="Preview truncated; click to inspect"');
    expect(output).toContain('aria-expanded="false"');
    expect(output).toContain("Full value…");
    expect(output).not.toContain('role="grid"');
    expect(output).not.toContain("data-inline-table-editor");
  });
});
