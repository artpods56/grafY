// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef, CreateArtifactResponse, TablePage } from "@/lib/api";
import { TABLE_ENTRY } from "../../presentation/entries/table-entry";
import type { ArtifactPaneRendererProps } from "../../presentation/types";

const api = vi.hoisted(() => ({
  createArtifact: vi.fn(),
  fetchArtifactJsonPayload: vi.fn(),
  getArtifactTableSchema: vi.fn(),
  getArtifactTablePage: vi.fn(),
  getArtifactTableCell: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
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
    { name: "Beta", count: 2 },
  ],
} satisfies { columns: TablePage["columns"]; rows: Record<string, unknown>[] };

const schema = { columns: payload.columns, total_rows: 2 };
const page = {
  columns: payload.columns,
  rows: [
    {
      name: { display: "Alpha", truncated: false },
      count: { display: 1, truncated: false },
    },
  ],
  offset: 0,
  limit: 50,
  column_offset: 0,
  column_limit: 25,
  row_indices: [0],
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

describe("the table entry in a pane", () => {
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
  });

  async function mountPane(overrides: Partial<ArtifactPaneRendererProps> = {}) {
    function Pane() {
      const [editing, setEditing] = React.useState(false);
      const [current, setCurrent] = React.useState(artifact);
      const props: ArtifactPaneRendererProps = {
        workspaceId: "ws-1",
        artifact: current,
        previewKind: "table",
        title: "Table",
        canEdit: true,
        editing,
        onEditingChange: (next) => {
          onEditingChange(next);
          setEditing(next);
        },
        onSaveArtifact: (next) => {
          onSaveArtifact(next);
          setCurrent(next);
        },
        ...overrides,
      };
      return <TABLE_ENTRY.PaneRenderer {...props} />;
    }
    await React.act(async () =>
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <Pane />
        </SWRConfig>,
      ),
    );
  }

  function find<T extends Element>(selector: string) {
    const element = host.querySelector<T>(selector);
    if (!element) throw new Error(`Could not find ${selector}`);
    return element;
  }

  function button(label: string) {
    const found = Array.from(host.querySelectorAll("button")).find(
      (item) => item.textContent?.trim() === label,
    );
    if (!found) throw new Error(`Could not find button ${label}`);
    return found;
  }

  it("edits a table in the pane and hands the saved artifact back to the host", async () => {
    await mountPane();
    const cell = find<HTMLTableCellElement>("tbody td:nth-of-type(2)");
    await React.act(async () => {
      cell.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, detail: 2 }),
      );
    });

    expect(onEditingChange).toHaveBeenCalledWith(true);
    expect(api.fetchArtifactJsonPayload).toHaveBeenCalledExactlyOnceWith(
      "ws-1",
      "table-original",
      expect.any(AbortSignal),
    );
    const grid = find('[role="grid"]');
    expect(grid.getAttribute("aria-label")).toBe("Edit table");
    const input = find<HTMLInputElement>('input[aria-label="Count, row 1"]');
    expect(input.value).toBe("1");

    await React.act(async () => changeValue(input, "7"));
    await React.act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
        }),
      );
    });
    await React.act(async () => button("Save").click());
    expect(api.createArtifact).toHaveBeenCalledExactlyOnceWith(
      "ws-1",
      {
        artifact_type: "table.data",
        schema_version: 1,
        payload: {
          ...payload,
          rows: [{ name: "Alpha", count: 7 }, payload.rows[1]],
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

  it("stays read-only when the host carries no edit session", async () => {
    await mountPane({ onEditingChange: undefined, onSaveArtifact: undefined });
    expect(host.querySelector("[data-inline-table-editor]")).toBeNull();
    const cell = find<HTMLTableCellElement>("tbody td:nth-of-type(2)");
    await React.act(async () => {
      cell.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, detail: 2 }),
      );
    });
    expect(onEditingChange).not.toHaveBeenCalled();
    expect(host.querySelector('[role="grid"]')).toBeNull();
    expect(api.fetchArtifactJsonPayload).not.toHaveBeenCalled();
  });
});
