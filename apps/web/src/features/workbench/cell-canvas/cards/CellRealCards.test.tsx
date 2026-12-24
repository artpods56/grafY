import { CARD_INPUT_HANDLE_ID } from "../../artifacts/card-presentation";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";
import { describe, expect, it, vi } from "vitest";

import type { NodeRegistry, NodeSpec, Port, Workspace } from "@/lib/api";
import { WorkspaceContextScope } from "@/features/workspaces/WorkspaceLayout";
import {
  artifactPortFixture,
  nodeSpecFixture,
  servicePortFixture,
} from "../../test-fixtures";

import { CellViewportLayer } from "../CellCanvasContext";
import {
  CellDockedBridgeLayer,
  CellEdgeSelectorPill,
  CellMarqueeOverlay,
  CellRemotePresenceLayer,
} from "../CellGlassOverlays";
import { computeOperatorCardLayout } from "../cell-card-geometry";
import type {
  AgentCardSurfaceData,
  AnnotationCardSurfaceData,
  AnnotationColorToken,
  ArtifactCardSurfaceData,
  ArtifactPreviewKind,
  CellDockedJoin,
  CellPipeAttachment,
  CellRemotePeerState,
  CollectionCardSurfaceData,
  OperatorCardSurfaceData,
} from "../cell-contracts";
import {
  ARTIFACT_CARD_OUTPUT_PORT_ID,
  artifactCardOutputRow,
  type CellCardModel,
  type CellPort,
} from "../cell-model";
import { CellAgentCard } from "./CellAnnotationAndAgentCards";
import { CellAnnotationCard } from "./CellAnnotationCard";
import {
  artifactCardAuthoringAction,
  artifactMenuItems,
  CellArtifactCard,
  CellCollectionCard,
  isFullBleedArtifactPreview,
} from "./CellArtifactCard";
import { CellOperatorCard } from "./CellOperatorCard";
import { buildOperatorCardsAndSurfaces } from "../cell-operator-adapter";
import {
  askModelSpec,
  fixtureDocument,
  fixtureNode,
  richRegistry,
  vectorLayerSpec,
} from "../cell-config-fixtures.test-support";
import { PUNCHED_LABEL_INSET } from "../punched-port";

// --- Helpers ---------------------------------------------------------------

/** The opening tag of the first element carrying `attribute="value"`. */
function tagWith(html: string, attribute: string, value: string): string {
  const match = new RegExp(`<[a-z]+[^>]*${attribute}="${value}"[^>]*>`).exec(
    html,
  );
  expect(match, `${attribute}="${value}"`).not.toBeNull();
  return match![0];
}

function portTag(html: string, portId: string): string {
  return tagWith(html, "data-port-id", portId);
}

function stemTag(html: string, portId: string): string {
  return tagWith(html, "data-port-stem", portId);
}

/** Where a port's 24px hit target sits for its row and side, as the card shell places it. */
function expectPortPinned(html: string, port: CellPort, widthCells: number) {
  const centreX = port.direction === "input" ? -12.5 : widthCells * 25 + 12.5;
  const centreY = (port.rowOffset + 0.5) * 25;
  const tag = portTag(html, port.id);
  expect(tag).toContain(`left:${centreX - 12}px`);
  expect(tag).toContain(`top:${centreY - 12}px`);
}

function expectExactBox(html: string, widthCells: number, heightCells: number) {
  const root = tagWith(html, "data-cell-card", "true");
  expect(root).toContain(`width:${widthCells * 25}px`);
  expect(root).toContain(`height:${heightCells * 25}px`);
}

function count(html: string, pattern: RegExp): number {
  return html.match(new RegExp(pattern.source, "g"))?.length ?? 0;
}

// --- Operator card ---------------------------------------------------------

const OPERATOR_PORTS: readonly CellPort[] = [
  {
    id: "source",
    name: "source",
    direction: "input",
    rowOffset: 2,
    artifactTypeId: "table.row",
    shape: "many",
    required: true,
  },
  {
    id: "result",
    name: "result",
    direction: "output",
    rowOffset: 2,
    artifactTypeId: "table.row",
    shape: "many",
  },
  {
    id: "report",
    name: "report",
    direction: "output",
    rowOffset: 4,
    artifactTypeId: "text.markdown",
    shape: "one",
  },
  // A plug the model already lists; the second plug is synthesized by the card.
  {
    id: "images:0",
    name: "images",
    direction: "input",
    rowOffset: 4,
    artifactTypeId: "image.raster",
    shape: "one",
  },
];

const PLUGS: NonNullable<OperatorCardSurfaceData["instancePlugGroups"]> = [
  {
    portName: "images",
    title: "image",
    artifactTypeId: "image.raster",
    shape: "one",
    startRowOffset: 4,
    plugs: [
      {
        plugId: "images:0",
        label: "Cover",
        connected: true,
        connectionMeta: "png",
      },
      { plugId: "images:1", label: "Inset", connected: false },
    ],
    canAdd: true,
  },
];

const CONFIG_FIELDS: NonNullable<OperatorCardSurfaceData["configFields"]> = [
  {
    id: "prefix",
    label: "Prefix",
    kind: "text",
    value: "out_",
    span: 1,
  },
  { id: "limit", label: "Limit", kind: "number", value: 25, span: 1 },
  {
    id: "mode",
    label: "Mode",
    kind: "select",
    value: "inner",
    options: [
      { value: "inner", label: "Inner" },
      { value: "outer", label: "Outer" },
    ],
  },
  { id: "dedupe", label: "Dedupe", kind: "toggle", value: true },
  {
    id: "notes",
    label: "Notes",
    kind: "multiline",
    value: "keep it short",
  },
];

function operatorSurface(
  overrides: Partial<OperatorCardSurfaceData> = {},
): OperatorCardSurfaceData {
  return {
    kind: "operator",
    statusLabel: "Ready",
    configFields: CONFIG_FIELDS,
    instancePlugGroups: PLUGS,
    appendix: {
      kind: "output",
      title: "Outputs",
      kindBadge: "Output",
      heightCells: 6,
      collapsed: true,
      summaryText: "3 outputs · 6 items",
      itemCount: 6,
      outputs: [
        {
          port: "markdown",
          label: "Transcription",
          count: 1,
          kind: "single",
          typeLabel: "Markdown",
          typeKey: "text.markdown@1",
          toneColor: "light-dark(#b46735, #e88a50)",
          artifactIds: ["art-1"],
        },
        {
          port: "blocks",
          label: "Text blocks",
          count: 2,
          kind: "sequence",
          typeLabel: "Text blocks",
          typeKey: "ocr.document_result@1",
          toneColor: "light-dark(#7b63c9, #9a7cf2)",
          artifactIds: ["art-2", "art-3"],
        },
        {
          port: "regions",
          label: "Boxes on the page",
          count: 3,
          kind: "sequence",
          typeLabel: "Page regions · v2",
          typeKey: "ocr.tiff_text_regions@2",
          toneColor: "light-dark(#2a9d7c, #43c59e)",
          artifactIds: ["art-4", "art-5", "art-6"],
        },
      ],
    },
    ...overrides,
  };
}

function operatorCard(surface: OperatorCardSurfaceData): CellCardModel {
  const base: CellCardModel = {
    id: "merge",
    title: "Merge",
    subtitle: "table.merge",
    kind: "operator",
    status: "done",
    col: 6,
    row: 4,
    widthCells: 12,
    heightCells: 4,
    ports: OPERATOR_PORTS,
    resizable: true,
  };
  return {
    ...base,
    heightCells: computeOperatorCardLayout(base, surface).totalHeightCells,
  };
}

function renderOperator(
  surface: OperatorCardSurfaceData,
  extra: Partial<ComponentProps<typeof CellOperatorCard>> = {},
): { html: string; card: CellCardModel } {
  const card = operatorCard(surface);
  const html = renderToStaticMarkup(
    <CellOperatorCard
      card={card}
      surface={surface}
      selected={false}
      dragging={false}
      connectedPortIds={new Set(["result"])}
      onRun={() => {}}
      onAddPlug={() => {}}
      onRemovePlug={() => {}}
      onConfigChange={() => {}}
      onToggleAppendix={() => {}}
      {...extra}
    />,
  );
  return { html, card };
}

describe("CellOperatorCard", () => {
  it("lays out header, ports, plugs, config and appendix on whole cells", () => {
    const surface = operatorSurface();
    const layout = computeOperatorCardLayout(operatorCard(surface), surface);
    expect(layout.portBand).toEqual({ startRow: 1, heightCells: 4 });
    expect(layout.plugBand).toEqual({ startRow: 4, heightCells: 3 });
    // Prefix + Limit share a dense row; select, toggle 1 each; multiline 3.
    expect(layout.configBand).toEqual({ startRow: 8, heightCells: 6 });
    expect(layout.appendixBand).toEqual({ startRow: 14, heightCells: 2 });
    expect(layout.totalHeightCells).toBe(16);
  });

  it("renders the floating header with title, status and run action", () => {
    const { html, card } = renderOperator(operatorSurface(), {
      selected: true,
    });
    expectExactBox(html, 12, 16);
    expect(card.heightCells).toBe(16);
    expect(html).toContain('data-card-kind="operator"');
    const header = html.slice(
      html.indexOf('data-card-header="true"'),
      html.indexOf("<article"),
    );
    expect(header).toContain("Merge");
    expect(header).toContain('data-card-operator-icon="true"');
    expect(header).toContain('data-card-status="done"');
    expect(header).toContain("Ready");
    expect(header).toContain('aria-label="Run Merge"');
  });

  it("shows only the quiet title at rest, every header action once selected", () => {
    const header = (html: string) =>
      html.slice(
        html.indexOf('data-card-header="true"'),
        html.indexOf("<article"),
      );
    const rest = header(renderOperator(operatorSurface()).html);
    expect(rest).toContain("Merge");
    expect(rest).toContain('data-card-title="rest"');
    expect(rest).not.toContain("data-card-header-actions");
    expect(rest).not.toContain('aria-label="Run Merge"');
    expect(rest).not.toContain('data-card-status="done"');
    expect(rest).not.toContain('data-card-menu="true"');

    const selected = header(
      renderOperator(operatorSurface(), { selected: true }).html,
    );
    expect(selected).toContain('data-card-header-actions="true"');
    expect(selected).toContain('aria-label="Run Merge"');
    expect(selected).toContain('data-card-status="done"');
    expect(selected).toContain('data-card-menu="true"');

    const held = header(
      renderOperator(operatorSurface(), { selected: true, dragging: true })
        .html,
    );
    expect(held).toContain('data-card-title="selected"');
    expect(held).not.toContain("data-card-header-actions");
    expect(held).not.toContain('aria-label="Run Merge"');
    expect(held).not.toContain('data-card-menu="true"');
  });

  it("keeps live messages out of the header while showing progress and cancel", () => {
    const surface = operatorSurface({
      statusLabel: "Running",
      progress: {
        latestMessage: "Parsing OCR pages…",
        current: 3,
        total: 12,
        recentMessages: [
          {
            sequence: 2,
            message: "Parsing OCR pages…",
            current: 3,
            total: 12,
          },
          {
            sequence: 1,
            message: "Sending document…",
            current: null,
            total: null,
          },
        ],
      },
      canCancel: true,
      cancelling: false,
      onCancelRun: () => {},
    });
    const card = { ...operatorCard(surface), status: "working" as const };
    const header = (selected: boolean) => {
      const html = renderOperator(surface, { card, selected }).html;
      return html.slice(
        html.indexOf('data-card-header="true"'),
        html.indexOf("<article"),
      );
    };
    const rest = header(false);
    expect(rest).toContain('data-card-live-event="true"');
    expect(rest).not.toContain("Parsing OCR pages…");
    expect(rest).toContain("Working 3/12");
    expect(rest).toContain("3/12");
    expect(rest).toContain('role="progressbar"');
    expect(rest).toContain('aria-valuenow="3"');
    expect(rest).toContain('aria-valuemax="12"');
    expect(rest).toContain('aria-label="Cancel run for Merge"');
    expect(rest).toContain('title="Cancel run"');
    expect(rest).not.toContain("data-card-header-actions");
    expect(rest).not.toContain('data-card-status="working"');

    const selected = header(true);
    expect(selected).toContain('data-card-live-event="true"');
    expect(selected).toContain('data-card-header-actions="true"');
    expect(selected).toContain("Cancel run");
    expect(selected).not.toContain('aria-label="Run Merge"');
    expect(selected).not.toContain('data-card-status="working"');
  });

  it("falls back to a queued mark when no progress frame has arrived", () => {
    const surface = operatorSurface({ statusLabel: "Queued" });
    const card = { ...operatorCard(surface), status: "working" as const };
    const { html } = renderOperator(surface, { card, selected: false });
    expect(html).toContain(">Queued<");
    expect(html).not.toContain('role="progressbar"');
    expect(html).toContain('data-card-run-queued="true"');
    expect(html).not.toContain("Cancel run for Merge");
    expect(html).not.toContain('data-card-header-actions="true"');
  });

  it("keeps a failed node visible while it is not selected", () => {
    const surface = operatorSurface({ statusLabel: "Error" });
    const card = { ...operatorCard(surface), status: "error" as const };
    const rest = renderOperator(surface, { card, selected: false }).html;
    expect(rest).toContain('data-card-run-error="true"');
    expect(rest).toContain('aria-label="Merge failed"');
    expect(rest).not.toContain('data-card-status="error"');

    const selected = renderOperator(surface, { card, selected: true }).html;
    expect(selected).toContain('data-card-status="error"');
    expect(selected).toContain("Error");
    expect(selected).not.toContain('data-card-run-error="true"');
  });

  it("names why the run button is unavailable and keeps its accessible name", () => {
    const reason = "Waiting for recent edits to finish saving before running.";
    const headerOf = (html: string) =>
      html.slice(
        html.indexOf('data-card-header="true"'),
        html.indexOf("<article"),
      );
    const blocked = headerOf(
      renderOperator(
        operatorSurface({ runDisabled: true, runDisabledReason: reason }),
        { selected: true },
      ).html,
    );
    expect(blocked).toContain('aria-label="Run Merge"');
    expect(blocked).toContain(`title="${reason}"`);
    expect(blocked).toContain("disabled");

    const unnamed = headerOf(
      renderOperator(operatorSurface({ runDisabled: true }), {
        selected: true,
      }).html,
    );
    expect(unnamed).toContain('aria-label="Run Merge"');
    expect(unnamed).toContain('title="Run Merge"');
    expect(unnamed).not.toContain(reason);
  });

  it("omits the run action without an onRun handler", () => {
    const { html } = renderOperator(operatorSurface(), {
      selected: true,
      onRun: undefined,
    });
    expect(html).not.toContain('aria-label="Run Merge"');
  });

  it("starts the plate at 20px with no strip, the title at the top of row 0", () => {
    const { html } = renderOperator(operatorSurface());
    expect(html).not.toContain("data-card-strip");
    expect(html).not.toContain("table.merge");
    // The 18px title sits at the top of row 0, 2px above the plate.
    expect(html).toMatch(
      /data-card-header="true"[^>]*margin-top:0;height:18px/,
    );
    // 16 cells: 400 - 20 (header + gap) - 4 (bottom inset).
    expect(html).toMatch(/<article[^>]*height:376px/);
  });

  it("frames a selected or held plate with a light edge and halo, no lift", () => {
    const rest = renderOperator(operatorSurface()).html;
    const selected = renderOperator(operatorSurface(), {
      selected: true,
    }).html;
    const dragging = renderOperator(operatorSurface(), {
      selected: true,
      dragging: true,
    }).html;
    const plateClass = (html: string) =>
      /<article[^>]*class="([^"]*)"/.exec(html)?.[1];
    expect(plateClass(rest)).toBe("plate plateFrost frostShadow");
    expect(plateClass(selected)).toBe(
      "plate plateFrost plateActive frostShadowActive",
    );
    // A held card keeps the same edge and halo: no deeper drag shadow.
    expect(plateClass(dragging)).toBe(plateClass(selected));
    expect(selected).toContain('data-card-title="selected"');
  });

  it("puts the ⋯ beside the run button in the floating header", () => {
    const { html } = renderOperator(operatorSurface(), { selected: true });
    const header = html.slice(
      html.indexOf('data-card-header="true"'),
      html.indexOf("<article"),
    );
    const run = header.indexOf('aria-label="Run Merge"');
    const menu = header.indexOf('data-card-menu="true"');
    expect(run).toBeGreaterThan(-1);
    expect(menu).toBeGreaterThan(run);
  });

  it("pairs regular ports by row and keeps plug ports out of them", () => {
    const { html } = renderOperator(operatorSurface());
    expect(html).toMatch(/data-port-row="2"[^>]*top:29px/);
    expect(html).toMatch(/data-port-row="4"[^>]*top:79px/);
    const row2 = html.slice(html.indexOf('data-port-row="2"'));
    expect(row2.slice(0, row2.indexOf("data-port-row=", 20))).toContain(
      "source",
    );
    expect(count(html, /data-port-row="/)).toBe(2);
  });

  it("renders instance plugs with a synthesized port for an unlisted plug", () => {
    const { html, card } = renderOperator(operatorSurface());
    expect(html).toMatch(/data-instance-plug-row="images:0"[^>]*top:79px/);
    expect(html).toMatch(/data-instance-plug-row="images:1"[^>]*top:104px/);
    expect(html).toContain("#1");
    expect(html).toContain("#2");
    expect(html).toContain("Cover");
    expect(html).toContain("Inset");
    expect(html).toContain('aria-label="Remove Inset"');
    expect(html).toMatch(/data-instance-plug-add="images"[^>]*top:129px/);
    expect(html).toContain("Add image");

    // The listed plug keeps its own port; the unlisted one gets a stem and button.
    expect(card.ports.some((port) => port.id === "images:1")).toBe(false);
    expect(portTag(html, "images:1")).toContain('data-port-card-id="merge"');
    expect(portTag(html, "images:1")).toContain('data-port-direction="input"');
    expectPortPinned(
      html,
      {
        id: "images:1",
        name: "Inset",
        direction: "input",
        rowOffset: 5,
        artifactTypeId: "image.raster",
        shape: "one",
      },
      12,
    );
    expect(stemTag(html, "images:1")).toContain("width:11.5px");
    // A plug the surface reports connected stops at the well rim.
    expect(portTag(html, "images:0")).toContain('data-port-connected="true"');
    expect(stemTag(html, "images:0")).toContain("width:5.5px");
  });

  it("renders every config field kind in the dense shelf band", () => {
    const { html } = renderOperator(operatorSurface());
    expect(html).toContain('data-config-lod="full"');
    // Config band starts on row 8: 8 * 25 - 21; six cells tall.
    expect(html).toMatch(/data-config-band="true"[^>]*top:179px;height:150px/);
    for (const field of CONFIG_FIELDS) {
      expect(html).toContain(`data-config-field="${field.id}"`);
      expect(html).toContain(field.label);
    }
    // Each field is pinned to the shelf row and column its rows were counted
    // for: Prefix and Limit share shelf 1, Mode and Dedupe take a shelf each.
    expect(html).toMatch(
      /data-config-field="prefix"[^>]*grid-row:1 \/ span 1;grid-column:1 \/ span 1/,
    );
    expect(html).toMatch(
      /data-config-field="limit"[^>]*grid-row:1 \/ span 1;grid-column:2 \/ span 1/,
    );
    expect(html).toMatch(/data-config-field="mode"[^>]*grid-column:1 \/ -1/);
    expect(html).toMatch(/data-config-field="notes"[^>]*grid-row:4 \/ span 3/);
    expect(html).toContain('value="out_"');
    expect(html).toContain('type="number"');
    expect(html).toContain('role="combobox"');
    expect(html).toContain("<textarea");
    expect(html).toContain("keep it short");
    expect(html).toContain('role="switch"');
  });

  it("replaces the controls with shelf marks without moving ports or outputs", () => {
    const surface = operatorSurface();
    const { html: full } = renderOperator(surface);

    const { html, card } = renderOperator(surface, { configMode: "summary" });

    expect(html).toContain('data-config-lod="summary"');
    expect(html).toContain('aria-label="Edit Merge configuration"');
    expect(html).not.toMatch(
      /data-config-band|<input|<textarea|role="(?:combobox|switch)"/,
    );
    expect(tagWith(html, "data-config-summary", "true")).toContain(
      "top:179px;height:150px",
    );
    expect(html).toContain("grid-row:4 / span 3;grid-column:1 / -1");
    expect(tagWith(html, "data-appendix-band", "collapsed")).toBe(
      tagWith(full, "data-appendix-band", "collapsed"),
    );
    for (const port of card.ports) {
      expect(portTag(html, port.id)).toBe(portTag(full, port.id));
    }
  });

  it("keeps a bindable setting's drop target and issue on the planned shelf", () => {
    const surface = operatorSurface({
      configFields: CONFIG_FIELDS.map((field) =>
        field.id === "limit"
          ? {
              ...field,
              binding: {
                portId: "config.limit",
                artifactTypeId: "scalar.integer",
              },
              issue: "Above maximum",
            }
          : field,
      ),
    });

    const { html } = renderOperator(surface, { configMode: "summary" });

    const anchor = tagWith(html, "data-config-port", "config.limit");
    expect(anchor).toContain('data-input-node-id="merge"');
    expect(anchor).toContain('data-input-port-name="config.limit"');
    expect(anchor).toContain('data-config-issue="true"');
    expect(anchor).toContain("grid-row:1 / span 1;grid-column:2 / span 1");
  });

  it.each([{ focused: true }, { openServicePortId: "engine" }])(
    "keeps the full form for %o even at overview zoom",
    (overrides) => {
      const surface = operatorSurface();

      const { html } = renderOperator(surface, {
        configMode: "summary",
        ...overrides,
      });

      expect(html).toContain('data-config-lod="full"');
      expect(html).toContain('data-config-band="true"');
    },
  );

  it("renders the collapsed outputs tray with a count and port summary in two cells", () => {
    const { html } = renderOperator(operatorSurface());
    // The last band stops at the plate's content edge: 5px short of its cell
    // for the plate's bottom border and the card's 4px bottom inset.
    expect(html).toMatch(
      /data-appendix-band="collapsed"[^>]*data-appendix-kind="output"[^>]*top:329px;height:45px/,
    );
    expect(html).not.toContain("data-appendix-dot-cluster");
    expect(html).toContain("Outputs");
    expect(html).toContain('data-appendix-count="true"');
    expect(html).toContain(">6<");
    expect(html).toContain("Transcription · Text blocks · Boxes on the page");
    expect(html).toContain('aria-label="Expand outputs"');
    expect(html).not.toContain('data-appendix-outputs="true"');
    expect(html).not.toContain("Execution output");
    expect(html).not.toContain("output ports");
  });

  it("renders the expanded outputs in their own rows without colored markers", () => {
    const surface = operatorSurface({
      appendix: {
        ...operatorSurface().appendix!,
        collapsed: false,
        completedAtLabel: "2m ago",
      },
    });
    const { html } = renderOperator(surface);
    expectExactBox(html, 12, 20);
    expect(html).toMatch(
      /data-appendix-band="expanded"[^>]*data-appendix-kind="output"[^>]*top:329px;height:145px/,
    );
    expect(html).toContain('data-appendix-outputs="true"');
    expect(html).toContain('data-appendix-output="markdown"');
    expect(html).toContain("Transcription");
    expect(html).toContain("Markdown");
    expect(html).toContain('data-appendix-output="blocks"');
    expect(html).toContain("Text blocks");
    expect(html).toContain('data-appendix-output="regions"');
    expect(html).toContain("Boxes on the page");
    expect(html).toContain("Page regions · v2");
    expect(html).toContain("2m ago");
    expect(html).toContain('aria-label="Collapse outputs"');
    expect(html).not.toContain(
      'style="background-color:light-dark(#b46735, #e88a50)"',
    );
    // Deduplicates type hint when it matches the port label (`Text blocks`).
    expect(count(html, />Text blocks</)).toBe(1);
  });

  it("renders a calm Run failed error strip with copy control and no legacy jargon", () => {
    const collapsedError = renderOperator(
      operatorSurface({
        appendix: {
          kind: "error",
          title: "Run failed",
          kindBadge: "Error",
          heightCells: 4,
          collapsed: true,
          summaryText: "Rate limit exceeded on upstream provider",
          errorText: "Rate limit exceeded on upstream provider",
        },
      }),
    ).html;
    expect(collapsedError).toMatch(
      /data-appendix-band="collapsed"[^>]*data-appendix-kind="error"/,
    );
    expect(collapsedError).toContain("Run failed");
    expect(collapsedError).toContain(
      "Rate limit exceeded on upstream provider",
    );
    expect(collapsedError).toContain('aria-label="Copy error"');
    expect(collapsedError).toContain('aria-label="Expand error"');
    expect(collapsedError).not.toContain("Execution error");

    const expandedError = renderOperator(
      operatorSurface({
        appendix: {
          kind: "error",
          title: "Run failed",
          kindBadge: "Error",
          heightCells: 4,
          collapsed: false,
          summaryText: "Rate limit exceeded on upstream provider",
          errorText: "Rate limit exceeded on upstream provider",
        },
      }),
    ).html;
    expect(expandedError).toMatch(
      /data-appendix-band="expanded"[^>]*data-appendix-kind="error"/,
    );
    expect(expandedError).toContain('aria-label="Collapse error"');
    expect(expandedError).toContain('data-appendix-error-text="true"');
  });

  it("retains legacy previewLines fallback when structured outputs are absent", () => {
    const { html } = renderOperator(
      operatorSurface({
        appendix: {
          title: "Last run",
          kindBadge: "table",
          heightCells: 5,
          collapsed: false,
          summaryText: "120 rows in 0.4s",
          previewLines: ["id,name", "1,alpha"],
          itemCount: 120,
        },
      }),
    );
    expect(html).toContain("Last run");
    expect(html).toContain('data-appendix-preview="true"');
    expect(html).toContain("1,alpha");
  });

  it("keeps every port pinned whatever config and appendix it shows", () => {
    const bare = renderOperator(
      operatorSurface({ configFields: [], appendix: null }),
    ).html;
    const collapsed = renderOperator(operatorSurface()).html;
    const expanded = renderOperator(
      operatorSurface({
        appendix: { ...operatorSurface().appendix!, collapsed: false },
      }),
    ).html;
    const portIds = [...OPERATOR_PORTS.map((port) => port.id), "images:1"];
    for (const id of portIds) {
      expect(portTag(collapsed, id)).toBe(portTag(bare, id));
      expect(portTag(expanded, id)).toBe(portTag(bare, id));
      expect(stemTag(collapsed, id)).toBe(stemTag(bare, id));
      expect(stemTag(expanded, id)).toBe(stemTag(bare, id));
    }
    for (const port of OPERATOR_PORTS) expectPortPinned(expanded, port, 12);
    expect(stemTag(expanded, "result")).toContain("width:5.5px");
    expect(stemTag(expanded, "source")).toContain("width:11.5px");
    expect(stemTag(expanded, "report")).toContain("width:11.5px");
  });

  it("shows a resize grip only when selected or hovered", () => {
    const rest = renderOperator(operatorSurface()).html;
    const selected = renderOperator(operatorSurface(), {
      selected: true,
    }).html;
    expect(rest).not.toContain("data-cell-resize-grip");
    expect(selected).toContain('data-cell-resize-grip="se"');
  });

  it("offers Focus in the selected header when the canvas can focus", () => {
    const without = renderOperator(operatorSurface(), { selected: true }).html;
    expect(without).not.toContain("data-card-focus");

    const html = renderOperator(operatorSurface(), {
      selected: true,
      onFocusCard: () => {},
    }).html;
    expect(html).toContain('data-card-focus="true"');
    expect(html).toContain('aria-label="Focus Merge"');
  });

  it("draws the focused copy with its header actions and ports, no grip or Focus", () => {
    const html = renderOperator(operatorSurface(), {
      focused: true,
      selected: true,
      onFocusCard: () => {},
    }).html;
    expect(html).toContain('data-focused="true"');
    expect(html).toContain('data-card-header-actions="true"');
    expect(html).toContain('data-card-menu="true"');
    expect(html).not.toContain("data-card-focus");
    expect(html).toContain('data-port-id="result"');
    expect(html).not.toContain("data-cell-resize-grip");
  });

  it("emits drop attrs on non-service inputs, status semantics, and avoids composite plug duplicates", () => {
    const servicePort: CellPort = {
      id: "service",
      name: "Service",
      direction: "input",
      rowOffset: 3,
      artifactTypeId: "llm.chat",
      shape: "one",
      kind: "service",
      serviceContractLabel: "Chat Model Service",
    };
    const compositeCard: CellCardModel = {
      id: "merge",
      title: "Merge",
      subtitle: "table.merge",
      kind: "operator",
      status: "done",
      col: 6,
      row: 4,
      widthCells: 12,
      heightCells: 14,
      ports: [
        OPERATOR_PORTS[0]!,
        servicePort,
        {
          id: "incoming::plug-a",
          name: "Plug 1",
          direction: "input",
          rowOffset: 5,
          artifactTypeId: "image.raster",
          shape: "one",
        },
      ],
    };
    const surface = operatorSurface({
      instancePlugGroups: [
        {
          portName: "incoming",
          title: "Incoming",
          artifactTypeId: "image.raster",
          shape: "one",
          startRowOffset: 5,
          plugs: [{ plugId: "plug-a", label: "Plug 1", connected: true }],
          canAdd: false,
        },
      ],
    });
    const html = renderToStaticMarkup(
      <CellOperatorCard
        card={compositeCard}
        surface={surface}
        selected
        dragging={false}
        onRun={() => {}}
      />,
    );

    const statusBadge = tagWith(html, "data-card-status", "done");
    expect(statusBadge).toContain('role="status"');
    expect(statusBadge).toContain('aria-label="Merge done"');

    const fixedDropPort = portTag(html, "source");
    expect(fixedDropPort).toContain('data-input-node-id="merge"');
    expect(fixedDropPort).toContain('data-input-port-name="source"');

    const svcPort = portTag(html, "service");
    expect(svcPort).toContain('data-port-kind="service"');
    expect(svcPort).not.toContain("data-input-node-id");
    expect(svcPort).toContain("service Chat Model Service");
    expect(html).not.toContain("· service");

    expect(count(html, /data-port-id="incoming::plug-a"/)).toBe(1);
    expect(count(html, /data-port-id="plug-a"/)).toBe(0);
    const plugRow = tagWith(html, "data-instance-plug-row", "plug-a");
    expect(plugRow).toContain('data-input-node-id="merge"');
    expect(plugRow).toContain('data-input-plug-port="incoming"');
    expect(plugRow).toContain('data-input-plug-id="plug-a"');
  });
});

// --- Artifact and collection cards -----------------------------------------

const ARTIFACT_CARD: CellCardModel = {
  id: "photo",
  title: "Photo",
  subtitle: "image.raster",
  kind: "artifact",
  col: 0,
  row: 0,
  widthCells: 10,
  heightCells: 8,
  ports: [
    {
      id: "in",
      name: "in",
      direction: "input",
      rowOffset: 2,
      artifactTypeId: "image.raster",
      shape: "one",
    },
    {
      id: "out",
      name: "out",
      direction: "output",
      rowOffset: 4,
      artifactTypeId: "image.raster",
      shape: "one",
    },
  ],
};

const PREVIEWS: Record<ArtifactPreviewKind, ArtifactCardSurfaceData> = {
  image: {
    kind: "artifact",
    previewKind: "image",
    artifactTypeId: "image.raster",
    typeLabel: "Raster image",
    filename: "cover.png",
    dimensionsLabel: "640×480",
    imageUrl: "https://example.test/cover.png",
  },
  table: {
    kind: "artifact",
    previewKind: "table",
    artifactTypeId: "table.row",
    typeLabel: "Table",
    tableHeaders: ["id", "name"],
    tableRows: [
      ["1", "alpha"],
      ["2", "beta"],
    ],
  },
  markdown: {
    kind: "artifact",
    previewKind: "markdown",
    artifactTypeId: "text.markdown",
    typeLabel: "Markdown",
    previewText: "# Summary\n- first point\nplain line",
  },
  file: {
    kind: "artifact",
    previewKind: "file",
    artifactTypeId: "file.blob",
    typeLabel: "File",
    filename: "archive.bin",
    byteSizeLabel: "40 KB",
  },
  pdf: {
    kind: "artifact",
    previewKind: "pdf",
    artifactTypeId: "file.pdf",
    typeLabel: "PDF document",
    filename: "report.pdf",
    byteSizeLabel: "1.2 MB",
  },
  map: {
    kind: "artifact",
    previewKind: "map",
    artifactTypeId: "gis.vector",
    typeLabel: "Vector layer",
    previewText: "Parcels",
    dimensionsLabel: "EPSG:4326",
  },
  tiff: {
    kind: "artifact",
    previewKind: "tiff",
    artifactTypeId: "file.tiff",
    typeLabel: "TIFF",
    filename: "scan.tif",
    imageUrl: "https://example.test/scan.png",
  },
  "tiff-text": {
    kind: "artifact",
    previewKind: "tiff-text",
    artifactTypeId: "ocr.tiff_text_regions",
    typeLabel: "TIFF text",
    filename: "regions.json",
  },
  "html-page": {
    kind: "artifact",
    previewKind: "html-page",
    artifactTypeId: "html.page",
    typeLabel: "HTML page",
    filename: "page.html",
  },
  text: {
    kind: "artifact",
    previewKind: "text",
    artifactTypeId: "scalar.text",
    typeLabel: "Text",
    previewText: "plain words",
  },
  "eval-result": {
    kind: "artifact",
    previewKind: "eval-result",
    artifactTypeId: "eval.item_result",
    typeLabel: "Evaluation result",
    filename: "page-12.json",
  },
  "eval-summary": {
    kind: "artifact",
    previewKind: "eval-summary",
    artifactTypeId: "eval.summary",
    typeLabel: "Evaluation summary",
    filename: "ocr-run.json",
  },
  "eval-comparison": {
    kind: "artifact",
    previewKind: "eval-comparison",
    artifactTypeId: "eval.comparison",
    typeLabel: "Evaluation comparison",
    filename: "ocr-vs-baseline.json",
  },
};

const PREVIEW_TEXT: Record<ArtifactPreviewKind, readonly string[]> = {
  image: ['src="https://example.test/cover.png"', 'alt="cover.png"'],
  table: ['scope="col"', "alpha", "beta"],
  markdown: ["Summary", "• first point", "plain line"],
  file: ["archive.bin", "File · 40 KB"],
  pdf: ["report.pdf", "PDF document · 1.2 MB"],
  // Its frame is drawn in the browser: until then the plate is a skeleton.
  map: ['data-preview-skeleton-kind="map"'],
  tiff: ['src="https://example.test/scan.png"', 'alt="scan.tif"'],
  "tiff-text": ["regions.json", "TIFF text"],
  "html-page": ["page.html", "HTML page"],
  text: ["plain words"],
  "eval-result": ["page-12.json", "Evaluation result"],
  "eval-summary": ["ocr-run.json", "Evaluation summary"],
  "eval-comparison": ["ocr-vs-baseline.json", "Evaluation comparison"],
};

function renderArtifact(
  surface: ArtifactCardSurfaceData,
  extra: Partial<ComponentProps<typeof CellArtifactCard>> = {},
): string {
  return renderToStaticMarkup(
    <CellArtifactCard
      card={ARTIFACT_CARD}
      surface={surface}
      selected={false}
      dragging={false}
      connectedPortIds={new Set(["out"])}
      {...extra}
    />,
  );
}

describe("artifactCardAuthoringAction", () => {
  it("offers Edit on a standalone authorable card and Duplicate & Edit on a producer card", () => {
    expect(
      artifactCardAuthoringAction({
        authorable: true,
        producerLinked: false,
        itemCount: 1,
        hasArtifact: true,
      }),
    ).toBe("edit");
    expect(
      artifactCardAuthoringAction({
        authorable: true,
        producerLinked: true,
        itemCount: 1,
        hasArtifact: true,
      }),
    ).toBe("duplicate");
    expect(
      artifactCardAuthoringAction({
        authorable: true,
        producerLinked: false,
        itemCount: 2,
        hasArtifact: true,
      }),
    ).toBeNull();
    expect(
      artifactCardAuthoringAction({
        authorable: false,
        producerLinked: false,
        itemCount: 1,
        hasArtifact: true,
      }),
    ).toBeNull();
  });
});

describe("CellArtifactCard", () => {
  const menuSurface: ArtifactCardSurfaceData = {
    ...PREVIEWS.table,
    workspaceId: "ws",
    artifact: {
      artifact_id: "table",
      artifact_type: "table.data",
      schema_version: 1,
    },
  };
  const menuInput = {
    cardId: ARTIFACT_CARD.id,
    surface: menuSurface,
    sequence: false,
    canExpandSequence: false,
    authoringAction: null,
  };

  it("shines the plate of a card whose producer is working, and leaves a resting one bare", () => {
    const working = renderArtifact({
      ...PREVIEWS.table,
      producerLinked: true,
      producerWorking: true,
    });
    expect(working).toContain('data-plate-shine="true"');
    const resting = renderArtifact({
      ...PREVIEWS.table,
      producerLinked: true,
    });
    expect(resting).not.toContain('data-plate-shine="true"');
  });

  it("offers each structured format and saves the card's artifact to the Library", () => {
    const onDownload = vi.fn();
    const onSaveToLibrary = vi.fn();
    const items = artifactMenuItems({
      ...menuInput,
      surface: {
        ...menuSurface,
        downloadFormats: [
          { format: "csv", label: "CSV" },
          { format: "json", label: "JSON" },
        ],
      },
      onDownload,
      onSaveToLibrary,
    });
    expect(items?.map((item) => item.label)).toEqual([
      "Download CSV",
      "Download JSON",
      "Save to Library",
    ]);
    items?.forEach((item) => item.onSelect());
    expect(onDownload.mock.calls).toEqual([
      [ARTIFACT_CARD.id, "csv"],
      [ARTIFACT_CARD.id, "json"],
    ]);
    expect(onSaveToLibrary).toHaveBeenCalledExactlyOnceWith(ARTIFACT_CARD.id);
  });

  it("offers a raw download and disables saving a card already in the Library", () => {
    const onDownload = vi.fn();
    const items = artifactMenuItems({
      ...menuInput,
      surface: {
        ...PREVIEWS.tiff,
        workspaceId: "ws",
        artifact: {
          artifact_id: "scan",
          artifact_type: "file.tiff",
          schema_version: 1,
        },
        downloadFormats: [],
        inLibrary: true,
      },
      onDownload,
      onSaveToLibrary: vi.fn(),
    });
    expect(items).toMatchObject([
      { label: "Download" },
      { label: "Saved in Library", disabled: true },
    ]);
    items?.find((item) => item.label === "Download")?.onSelect();
    expect(onDownload).toHaveBeenCalledExactlyOnceWith(ARTIFACT_CARD.id, null);
  });

  it("hides Library saving without a callback and hides both actions on stacks", () => {
    const onDownload = vi.fn();
    expect(artifactMenuItems({ ...menuInput, onDownload })).toMatchObject([
      { label: "Download" },
    ]);
    expect(
      artifactMenuItems({
        ...menuInput,
        surface: { ...menuSurface, itemCount: 2 },
        sequence: true,
        onDownload,
        onSaveToLibrary: vi.fn(),
      }),
    ).toBeUndefined();
  });

  for (const kind of Object.keys(PREVIEWS) as ArtifactPreviewKind[]) {
    it(`renders a ${kind} preview inside its exact cells`, () => {
      const html = renderArtifact(PREVIEWS[kind]);
      expectExactBox(html, 10, 8);
      expect(html).toContain('data-card-kind="artifact"');
      expect(html).toContain(`data-artifact-preview="${kind}"`);
      for (const text of PREVIEW_TEXT[kind]) expect(html).toContain(text);
      expect(html).not.toMatch(/canvasCardRail|card-rail|data-rail/i);
    });
  }

  it("keeps its ports on its own edges in the glass stage's wells", () => {
    const html = renderArtifact(PREVIEWS.image);
    for (const port of ARTIFACT_CARD.ports) {
      expectPortPinned(html, port, 10);
      expect(portTag(html, port.id)).toContain('data-port-card-id="photo"');
    }
    expect(stemTag(html, "in")).toContain("width:11.5px");
    expect(stemTag(html, "out")).toContain("width:5.5px");
  });

  it("has no inner strip and names its file in the floating header", () => {
    const html = renderArtifact(PREVIEWS.image);
    expect(html).not.toContain("data-card-strip");
    const header = /<div data-card-header="true"[\s\S]*?<\/div><article/.exec(
      html,
    )?.[0];
    expect(header).toContain(">Photo<");
    expect(header).toContain('<span data-card-meta="true" title="cover.png"');
    expect(header).toContain(">cover.png</span>");
    // No type dot: the title names the type, the filename names the file.
    expect(header).not.toMatch(/class="[^"]*dot/i);
    expect(header).not.toContain("640×480");
    expect(header).not.toContain("Raster image");
  });

  it("keeps the whole type title and ellipsizes a long file name beside it", () => {
    const filename = "887ACF23-B925-4963-9A2F-0C1D2E3F4A5B.jpeg";
    const html = renderArtifact({ ...PREVIEWS.image, filename });
    const header = /<div data-card-header="true"[\s\S]*?<\/div><article/.exec(
      html,
    )?.[0];
    // The title never shrinks: the file name takes what is left and gives way.
    expect(tagWith(header ?? "", "data-card-title", "rest")).toContain(
      'class="title titleFixed"',
    );
    expect(header).toContain(">Photo<");
    const meta = tagWith(header ?? "", "data-card-meta", "true");
    expect(meta).toContain('class="headerMeta micro"');
    expect(meta).toContain(`title="${filename}"`);
    expect(header).toContain(`<span class="ellipsis">${filename}</span>`);
    // An operator's long title still ellipsizes in a narrow card.
    const { html: operator } = renderOperator(operatorSurface());
    expect(tagWith(operator, "data-card-title", "rest")).toContain(
      'class="title operatorTitle"',
    );
  });

  it("falls back to its one measure, or leaves the header slot empty", () => {
    const { filename: _filename, ...unnamed } = PREVIEWS.image;
    const measured = renderArtifact(unnamed);
    expect(measured).toContain('<span data-card-meta="true" title="640×480"');
    const sized = renderArtifact({
      ...unnamed,
      dimensionsLabel: undefined,
      byteSizeLabel: "12 KB",
    });
    expect(sized).toContain('<span data-card-meta="true" title="12 KB"');
    const bare = renderArtifact({ ...unnamed, dimensionsLabel: undefined });
    expect(bare).not.toContain("data-card-meta");
  });

  it("marks a detached card outside the Library as a Project snapshot", () => {
    const held: ArtifactCardSurfaceData = {
      ...PREVIEWS.image,
      artifact: {
        artifact_id: "photo",
        artifact_type: "image.raster",
        schema_version: 1,
      },
      inLibrary: false,
    };
    const header = (html: string) =>
      /<div data-card-header="true"[\s\S]*?<\/div><article/.exec(html)?.[0] ??
      "";

    const snapshot = header(renderArtifact(held));
    expect(snapshot).toMatch(/data-artifact-snapshot="true"[^>]*>Snapshot</);
    expect(snapshot).toContain("not saved to Library");
    // The word sits ahead of the file name, which still ellipsizes.
    expect(snapshot.indexOf("data-artifact-snapshot")).toBeLessThan(
      snapshot.indexOf(">cover.png</span>"),
    );
    // With no file name or measure it still says so on its own.
    const { filename: _filename, ...unnamed } = held;
    expect(
      header(renderArtifact({ ...unnamed, dimensionsLabel: undefined })),
    ).toMatch(/data-card-meta="true"[^>]*><span data-artifact-snapshot="true"/);

    // Following an output, saved in the Library, authored on the canvas, or
    // not yet known to the Library: no mark.
    for (const surface of [
      { ...held, producerLinked: true },
      { ...held, inLibrary: true },
      { ...held, authorable: true },
      { ...held, inLibrary: undefined },
      PREVIEWS.image,
    ]) {
      expect(renderArtifact(surface)).not.toContain("data-artifact-snapshot");
    }
  });

  it("paints a picture edge to edge over the checkerboard, framed by a hairline", () => {
    const html = renderArtifact(PREVIEWS.image);
    expect(html).toContain('data-artifact-preview="image"');
    expect(html).toContain('data-artifact-image-frame="true"');
    expect(html).not.toContain("data-artifact-stack-back");
    expect(html).not.toContain("data-artifact-stack-count");
  });

  it("keeps a TIFF without a picture on its placeholder", () => {
    const html = renderArtifact({
      ...PREVIEWS.tiff,
      imageUrl: null,
    });
    expect(html).toContain('data-artifact-preview="tiff"');
    expect(html).toContain('data-artifact-placeholder="image"');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("data-artifact-image-frame");
  });

  it("fans a sequence's next items behind the plate with one count", () => {
    const html = renderArtifact({
      ...PREVIEWS.image,
      dimensionsLabel: "3 items",
      itemCount: 3,
      stackImageUrls: [
        "https://example.test/2.png",
        "https://example.test/3.png",
      ],
    });
    expect(html).toContain('data-artifact-stack-back="1"');
    expect(html).toContain('data-artifact-stack-back="2"');
    expect(html).toContain('src="https://example.test/2.png"');
    expect(html).toContain('src="https://example.test/3.png"');
    expect(html).toContain('data-artifact-stack-count="3"');
    // The count is said once in the header as bare text (no pill icon or
    // duplicate measure).
    expect(html.match(/>3 items</g)).toHaveLength(1);
    expect(html).not.toContain('data-artifact-stack-count="3"><svg');
    // The backs paint under the plate: before the <article> in the box.
    expect(html.indexOf("data-artifact-stack-back")).toBeLessThan(
      html.indexOf("<article"),
    );
  });

  it("draws no backs behind the focused copy of a stack", () => {
    // The focused plate fills the pane and fits its picture inside the glass,
    // so a back behind it would show through as an enlarged, blurred page.
    const html = renderArtifact(
      {
        ...PREVIEWS.image,
        dimensionsLabel: "3 items",
        itemCount: 3,
        stackImageUrls: [
          "https://example.test/2.png",
          "https://example.test/3.png",
        ],
      },
      { focused: true },
    );
    expect(html).not.toContain("data-artifact-stack-back");
    expect(html).not.toContain('src="https://example.test/2.png"');
  });

  it("makes a sequence's count in the header the button that lays it open", () => {
    const surface = { ...PREVIEWS.image, itemCount: 3, stackImageUrls: [] };
    const html = renderArtifact(surface, { onExpandSequence: () => {} });
    const count = tagWith(html, "data-artifact-stack-count", "3");
    expect(count.startsWith("<button")).toBe(true);
    expect(count).toContain('aria-label="Expand sequence (3 items)"');
    expect(count).toContain('aria-expanded="false"');
    expect(count).toContain('data-sequence-expanded="false"');
    expect(count).not.toContain("disabled");
    // In the header's right slot, in place of the file name, and nowhere on
    // the picture: the header comes before the plate.
    const header = html.slice(
      html.indexOf('data-card-header="true"'),
      html.indexOf("<article"),
    );
    expect(header).toContain('data-artifact-stack-count="3"');
    expect(header).toContain('data-card-meta="true"');
    expect(header).not.toContain(PREVIEWS.image.filename ?? "\u0000");
    const plate = html.slice(html.indexOf("<article"));
    expect(plate).not.toContain("data-artifact-stack-count");
    const open = renderArtifact(surface, {
      onExpandSequence: () => {},
      sequenceExpanded: true,
    });
    expect(tagWith(open, "data-artifact-stack-count", "3")).toContain(
      'aria-expanded="true"',
    );
    // Without the command it stays a quiet label.
    expect(
      tagWith(
        renderArtifact(surface),
        "data-artifact-stack-count",
        "3",
      ).startsWith("<span"),
    ).toBe(true);
  });

  it("disables the count of a stack boxed in too tightly to spread", () => {
    const surface = { ...PREVIEWS.image, itemCount: 3, stackImageUrls: [] };
    const count = tagWith(
      renderArtifact(surface, {
        onExpandSequence: () => {},
        canExpandSequence: false,
      }),
      "data-artifact-stack-count",
      "3",
    );
    expect(count).toContain('disabled=""');
    expect(count).toContain('title="Move card into open space to spread"');
  });

  it("keeps a single card's file name in the header", () => {
    const html = renderArtifact(PREVIEWS.image, { onExpandSequence: () => {} });
    expect(html).not.toContain("data-artifact-stack-count");
    expect(html).toContain(`title="${PREVIEWS.image.filename}"`);
  });

  it("draws one back for a two-item sequence", () => {
    const html = renderArtifact({
      ...PREVIEWS.image,
      itemCount: 2,
      stackImageUrls: ["https://example.test/2.png"],
    });
    expect(html).toContain('data-artifact-stack-back="1"');
    expect(html).not.toContain('data-artifact-stack-back="2"');
  });

  it("reuses stacked backs and page count expansion for a multi-page PDF without ungrouping", () => {
    const pdfSurface: ArtifactCardSurfaceData = {
      ...PREVIEWS.pdf,
      workspaceId: "ws-1",
      artifact: {
        artifact_id: "pdf-1",
        artifact_type: "file.pdf",
        schema_version: 1,
      },
      imageUrl: "https://example.test/pdf/pages/0",
      stackImageUrls: [
        "https://example.test/pdf/pages/1",
        "https://example.test/pdf/pages/2",
      ],
      stackItems: [
        {
          artifactId: "pdf-1:page-0",
          imageUrl: "https://example.test/pdf/pages/0",
          label: "Page 1",
        },
        {
          artifactId: "pdf-1:page-1",
          imageUrl: "https://example.test/pdf/pages/1",
          label: "Page 2",
        },
        {
          artifactId: "pdf-1:page-2",
          imageUrl: "https://example.test/pdf/pages/2",
          label: "Page 3",
        },
      ],
    };
    const html = renderArtifact(pdfSurface, {
      onExpandSequence: () => {},
      onUngroup: () => {},
    });
    expect(html).toContain('data-artifact-stack-back="1"');
    expect(html).toContain('data-artifact-stack-back="2"');
    expect(html).toContain('src="https://example.test/pdf/pages/0"');
    const count = tagWith(html, "data-artifact-stack-count", "3");
    expect(count.startsWith("<button")).toBe(true);
    expect(count).toContain('aria-label="Expand pages (3 pages)"');
    expect(html).toContain("3 pages");

    const menu = artifactMenuItems({
      cardId: "pdf-card",
      surface: pdfSurface,
      sequence: false,
      spreadable: true,
      pageStack: true,
      canExpandSequence: true,
      authoringAction: null,
      onDownload: () => {},
      onSaveToLibrary: () => {},
      onExpandSequence: () => {},
      onUngroup: () => {},
    });
    expect(menu?.map((item) => item.id)).toEqual([
      "download",
      "save-to-library",
      "expand-sequence",
    ]);
    expect(menu?.find((item) => item.id === "expand-sequence")?.label).toBe(
      "Expand pages",
    );
  });

  it("renders a readable error status and retry control when a PDF preview fails", () => {
    const html = renderArtifact({
      ...PREVIEWS.pdf,
      imageUrl: null,
      previewError: {
        message: "This file cannot be displayed.",
        onRetry: () => {},
      },
    });
    expect(html).toContain('role="status"');
    expect(html).toContain("This file cannot be displayed.");
    expect(html).toContain('aria-label="Retry document"');
  });

  it("pins the fanned backs through the corner hole and turns them counter-clockwise", () => {
    const html = renderArtifact({
      ...PREVIEWS.image,
      itemCount: 3,
      stackImageUrls: [],
    });
    const first = tagWith(html, "data-artifact-stack-back", "1");
    const second = tagWith(html, "data-artifact-stack-back", "2");
    // Each back is the plate's own box (4px in, 20px down, 242×176)...
    for (const back of [first, second]) {
      expect(back).toContain("top:20px");
      expect(back).toContain("left:4px");
      expect(back).toContain("width:242px");
      expect(back).toContain("height:176px");
      // ...pivoting on the output hole at (250-22, 200-22) in card space.
      expect(back).toContain("transform-origin:224px 158px");
    }
    // A 242px plate keeps its far corners within 6px / 12px of the plate.
    expect(first).toContain("transform:rotate(-1.42deg)");
    expect(second).toContain("transform:rotate(-2.84deg)");
  });

  it("caps the fan's turn on a narrow card", () => {
    const html = renderArtifact(
      { ...PREVIEWS.image, itemCount: 3 },
      { card: { ...ARTIFACT_CARD, widthCells: 6 } },
    );
    expect(tagWith(html, "data-artifact-stack-back", "1")).toContain(
      "transform:rotate(-1.8deg)",
    );
    expect(tagWith(html, "data-artifact-stack-back", "2")).toContain(
      "transform:rotate(-3.6deg)",
    );
  });

  it("shows its ⋯ menu and grip only while selected and at rest", () => {
    const actions = { onInspect: () => {}, onRemove: () => {} };
    const hovered = renderArtifact(PREVIEWS.file, {
      ...actions,
      hovered: true,
    });
    expect(hovered).not.toContain('data-card-menu="true"');
    expect(hovered).not.toContain("data-card-header-actions");
    expect(hovered).not.toContain("data-cell-resize-grip");
    expect(hovered).toContain('data-card-title="rest"');

    const selected = renderArtifact(PREVIEWS.file, {
      ...actions,
      selected: true,
    });
    expect(selected).not.toContain("data-cell-card-toolbar");
    expect(selected).toContain('data-card-menu="true"');
    expect(selected).toContain('data-card-header-actions="true"');
    expect(selected).toContain('aria-label="Actions for Photo"');
    expect(selected).toContain('data-card-title="selected"');
    expect(selected).toContain('data-cell-resize-grip="se"');

    const dragging = renderArtifact(PREVIEWS.file, {
      ...actions,
      selected: true,
      dragging: true,
    });
    expect(dragging).not.toContain('data-card-menu="true"');
    expect(dragging).not.toContain("data-card-header-actions");
    expect(dragging).not.toContain("data-cell-resize-grip");
    expect(dragging).toContain('data-card-title="selected"');
  });
});

const COLLECTION_SURFACE: CollectionCardSurfaceData = {
  kind: "collection",
  artifactTypeId: "image.raster",
  typeLabel: "Raster image",
  members: [
    {
      id: "m1",
      label: "north.png",
      artifactTypeId: "image.raster",
      typeLabel: "Raster image",
      meta: "2 MB",
    },
    {
      id: "m2",
      label: "south.png",
      artifactTypeId: "image.raster",
      typeLabel: "Raster image",
    },
    {
      id: "m3",
      label: "east.png",
      artifactTypeId: "image.raster",
      typeLabel: "Raster image",
    },
  ],
  showSparePlug: true,
};

const COLLECTION_CARD: CellCardModel = {
  id: "shots",
  title: "Shots",
  subtitle: "collection",
  kind: "collection",
  col: 2,
  row: 2,
  widthCells: 10,
  heightCells: 7,
  ports: COLLECTION_SURFACE.members.map((member, index) => ({
    id: `member:${member.id}`,
    name: member.label,
    direction: "input" as const,
    rowOffset: 2 + index,
    artifactTypeId: member.artifactTypeId,
    shape: "one" as const,
  })),
};

describe("artifact card live preview gating", () => {
  const workspace: Workspace = {
    id: "ws",
    name: "Personal workspace",
    slug: "ws",
    kind: "personal",
    role: "owner",
    capabilities: [],
  };
  const liveTiff: ArtifactCardSurfaceData = {
    ...PREVIEWS.tiff,
    workspaceId: "ws",
    artifact: {
      artifact_id: "scan",
      artifact_type: "file.tiff",
      schema_version: 1,
    },
  };
  const liveMap: ArtifactCardSurfaceData = {
    ...PREVIEWS.map,
    workspaceId: "ws",
    artifact: {
      artifact_id: "parcels",
      artifact_type: "gis.vector",
      schema_version: 1,
    },
  };
  const REGIONS_URL = "https://example.test/regions.json";
  const liveTiffText: ArtifactCardSurfaceData = {
    ...PREVIEWS["tiff-text"],
    workspaceId: "ws",
    artifact: {
      artifact_id: "regions",
      artifact_type: "ocr.tiff_text_regions",
      schema_version: 1,
    },
    tiffText: {
      url: REGIONS_URL,
      recognized: true,
    },
  };

  function renderMapArtifact(
    extra: Partial<ComponentProps<typeof CellArtifactCard>> = {},
  ): string {
    return renderToStaticMarkup(
      <WorkspaceContextScope
        value={{
          workspace,
          workspaces: [workspace],
          refreshWorkspaces: async () => [workspace],
        }}
      >
        <CellArtifactCard
          card={ARTIFACT_CARD}
          surface={liveMap}
          selected={false}
          dragging={false}
          connectedPortIds={new Set(["out"])}
          {...extra}
        />
      </WorkspaceContextScope>,
    );
  }

  it.each([
    ["markdown", "text"],
    ["text", "text"],
    ["table", "table"],
    ["eval-summary", "document"],
    ["html-page", "document"],
  ] as const)(
    "shows a quiet %s skeleton before the queue starts",
    (kind, expected) => {
      const surface = {
        ...PREVIEWS[kind],
        workspaceId: "ws",
        previewText: null,
        artifact: {
          artifact_id: "pending",
          artifact_type: PREVIEWS[kind].artifactTypeId,
          schema_version: 1,
        },
      };

      const html = renderArtifact(surface, { previewMode: "settled" });

      expect(html).toContain('data-preview-skeleton="waiting"');
      expect(html).toContain(`data-preview-skeleton-kind="${expected}"`);
      expect(html).not.toContain("data-plate-shine");
    },
  );

  it("offers pan and zoom without capturing gestures on selected map and scan cards", () => {
    const selected = { selected: true, previewMode: "selected" } as const;
    for (const html of [
      renderMapArtifact(selected),
      renderArtifact(liveTiff, selected),
      renderArtifact(liveTiffText, selected),
    ]) {
      expect(html).toContain('aria-label="Pan and zoom"');
      expect(html).not.toContain('data-cell-interactive-viewport="true"');
      expect(html).not.toContain("data-tiff-viewport");
    }
  });

  it("mounts the live scan and map viewers on a card allowed to go live", () => {
    const tiff = renderArtifact(liveTiff);
    expect(tiff).toContain("data-tiff-viewport");
    const map = renderMapArtifact();
    expect(map).toContain('data-cell-interactive-viewport="true"');
    // The descriptor is still loading in static markup: the loading shine
    // crosses the body while its content is on its way.
    expect(map).toContain('data-plate-shine="true"');
  });

  it("keeps a card the person can neither read nor act on on its static preview", () => {
    const tiff = renderArtifact(liveTiff, { previewMode: "settled" });
    expect(tiff).toContain('data-artifact-preview="tiff"');
    expect(tiff).not.toContain("data-tiff-viewport");
    // Server markup has no loaded picture yet: the static preview starts as a
    // skeleton (its picture is covered in QueuedPlatePreview.test.tsx).
    expect(tiff).toContain('data-preview-skeleton-kind="image"');
    const map = renderMapArtifact({ previewMode: "settled" });
    expect(map).toContain('data-artifact-preview="map"');
    expect(map).not.toContain('data-cell-interactive-viewport="true"');
    expect(map).toContain('data-preview-skeleton-kind="map"');
  });

  it("keeps a regions card off its scan viewer when it cannot be read", () => {
    // A regions card whose scan is known mounted the full tile-served viewer
    // — OpenSeadragon plus its SVG region polygons — at any zoom; the gate
    // now reaches it too.
    const overlay = {
      sourceRef: liveTiff.artifact,
      rasterRef: null,
      page: 0,
      polygons: [],
      bounds: { page: 0, col: 0, row: 0, width: 400, height: 300 },
    };
    const fallback = {
      [REGIONS_URL]: { url: REGIONS_URL, rawPayload: {}, overlay },
    };
    const render = (previewMode: "live" | "settled") =>
      renderToStaticMarkup(
        <SWRConfig value={{ fallback }}>
          <CellArtifactCard
            card={ARTIFACT_CARD}
            surface={liveTiffText}
            selected={false}
            dragging={false}
            connectedPortIds={new Set(["out"])}
            previewMode={previewMode}
          />
        </SWRConfig>,
      );

    const live = render("live");
    const gated = render("settled");

    expect(live).toContain("data-tiff-viewport");
    expect(gated).toContain('data-artifact-preview="tiff-text"');
    expect(gated).not.toContain("data-tiff-viewport");
    // The crop it loads instead is covered in StaticTiffTextPreview.test.tsx.
    expect(gated).toContain('data-preview-skeleton-kind="image"');
  });
});

describe("CellCollectionCard", () => {
  it("puts each member on its own cell row beside its port, then a spare plug", () => {
    const html = renderToStaticMarkup(
      <CellCollectionCard
        card={COLLECTION_CARD}
        surface={COLLECTION_SURFACE}
        selected={false}
        dragging={false}
        onRemoveMember={() => {}}
      />,
    );
    expectExactBox(html, 10, 7);
    expect(html).toContain('data-card-kind="collection"');
    // The count is a header action: hidden at rest, shown once selected.
    expect(html).not.toContain('data-collection-count="3"');
    const selected = renderToStaticMarkup(
      <CellCollectionCard
        card={COLLECTION_CARD}
        surface={COLLECTION_SURFACE}
        selected
        dragging={false}
        onRemoveMember={() => {}}
      />,
    );
    expect(selected).toContain('data-collection-count="3"');
    expect(selected).toContain("3 items");
    COLLECTION_SURFACE.members.forEach((member, index) => {
      expect(html).toMatch(
        new RegExp(
          `data-collection-member="${member.id}"[^>]*top:${(2 + index) * 25 - 21}px;height:25px`,
        ),
      );
      expect(html).toContain(member.label);
      expect(html).toContain(`aria-label="Remove ${member.label}"`);
    });
    for (const port of COLLECTION_CARD.ports) expectPortPinned(html, port, 10);
    expect(html).toMatch(
      /data-collection-spare-plug="true"[^>]*top:104px;height:25px/,
    );
    expect(html).toContain("Drop / wire item");
    expect(html).not.toMatch(/canvasCardRail|card-rail|data-rail/i);
  });

  it("leaves the spare plug out when the surface does not ask for it", () => {
    const html = renderToStaticMarkup(
      <CellCollectionCard
        card={COLLECTION_CARD}
        surface={{ ...COLLECTION_SURFACE, showSparePlug: false }}
      />,
    );
    expect(html).not.toContain("data-collection-spare-plug");
  });

  it("annotates member rows and spare plug rows with artifact drop target attributes", () => {
    const html = renderToStaticMarkup(
      <CellCollectionCard
        card={COLLECTION_CARD}
        surface={{ ...COLLECTION_SURFACE, sparePlugId: "spare-1" }}
      />,
    );
    const firstMember = tagWith(html, "data-collection-member", "m1");
    expect(firstMember).toContain('data-input-node-id="shots"');
    expect(firstMember).toContain('data-input-plug-port="items"');
    expect(firstMember).toContain('data-input-plug-id="m1"');

    const spareRow = tagWith(html, "data-collection-spare-plug", "true");
    expect(spareRow).toContain('data-input-node-id="shots"');
    expect(spareRow).toContain('data-input-plug-port="items"');
    expect(spareRow).toContain('data-input-plug-id="spare-1"');
  });
});

// --- Annotation and agent cards --------------------------------------------

const ANNOTATION_CARD: CellCardModel = {
  id: "zone",
  title: "Ingest zone",
  subtitle: "",
  kind: "annotation",
  col: 4,
  row: 6,
  widthCells: 16,
  heightCells: 12,
  ports: [],
};

const ANNOTATION_COLORS: readonly AnnotationColorToken[] = [
  "slate",
  "blue",
  "emerald",
  "amber",
  "violet",
  "rose",
];

function annotationSurface(
  variant: AnnotationCardSurfaceData["variant"],
  color: AnnotationCardSurfaceData["color"],
  words: { title?: string; bodyText?: string } = {},
): AnnotationCardSurfaceData {
  return {
    kind: "annotation",
    variant,
    color,
    title: variant === "section" ? (words.title ?? "Ingest zone") : "",
    bodyText:
      variant === "note"
        ? (words.bodyText ?? "Everything that reads raw files")
        : "",
    memberIds: [],
    layer: "under-cards",
  };
}

describe("CellAnnotationCard", () => {
  for (const color of ANNOTATION_COLORS) {
    it(`renders a ${color} section for the under-cards layer`, () => {
      const html = renderToStaticMarkup(
        <CellViewportLayer
          layer="under-cards"
          viewport={{ x: 0, y: 0, zoom: 1 }}
        >
          <CellAnnotationCard
            card={ANNOTATION_CARD}
            surface={annotationSurface("section", color)}
            selected={false}
            dragging={false}
          />
        </CellViewportLayer>,
      );
      expect(html).toContain('data-cell-viewport-layer="under-cards"');
      expect(html).toContain('data-annotation-variant="section"');
      expect(html).toContain(`data-annotation-color="${color}"`);
      expect(html).toContain('data-annotation-label="true"');
      expect(html).toContain("Ingest zone");
      expectExactBox(html, 16, 12);
      expect(html).toContain("transform:translate(100px, 150px)");
      expect(html).toMatch(/background-color:light-dark\(color-mix/);
      // A section has no plate and no header: it is tint on the glass.
      expect(html).not.toContain("<article");
      expect(html).not.toContain("data-card-header");
    });
  }

  it("outlines a selected section, offers its resize grip, and invites a name", () => {
    const html = renderToStaticMarkup(
      <CellAnnotationCard
        card={ANNOTATION_CARD}
        surface={annotationSurface("section", "blue", { title: "" })}
        selected
      />,
    );
    expect(html).toContain('data-selected="true"');
    expect(html).toContain('data-cell-resize-grip="se"');
    expect(html).toContain("Untitled graph");
  });

  it("leaves an unnamed section blank until it is selected", () => {
    const html = renderToStaticMarkup(
      <CellAnnotationCard
        card={ANNOTATION_CARD}
        surface={annotationSurface("section", "blue", { title: "" })}
        selected={false}
      />,
    );
    expect(html).not.toContain("Untitled graph");
  });

  for (const color of ANNOTATION_COLORS) {
    it(`renders a ${color} note as bare text, with no plate or fill`, () => {
      const html = renderToStaticMarkup(
        <CellAnnotationCard
          card={ANNOTATION_CARD}
          surface={annotationSurface("note", color)}
          selected={false}
        />,
      );
      expect(html).toContain('data-annotation-variant="note"');
      expect(html).toContain(`data-annotation-color="${color}"`);
      expect(html).toContain('data-annotation-body="true"');
      expect(html).toContain("Everything that reads raw files");
      expectExactBox(html, 16, 12);
      expect(html).not.toContain("<article");
      expect(html).not.toContain("background-color");
      expect(html).not.toContain("border-color");
      expect(html).not.toContain("data-cell-card-toolbar");
    });
  }

  it("shows an empty note as a faint prompt, so it can still be found", () => {
    const html = renderToStaticMarkup(
      <CellAnnotationCard
        card={ANNOTATION_CARD}
        surface={annotationSurface("note", "slate", { bodyText: "" })}
        selected={false}
      />,
    );
    expect(html).toContain("Write a note");
  });

  it("draws a colour the palette does not name as the author wrote it", () => {
    const html = renderToStaticMarkup(
      <CellAnnotationCard
        card={ANNOTATION_CARD}
        surface={annotationSurface("section", "#123456")}
        selected={false}
      />,
    );
    expect(html).toContain('data-annotation-color="#123456"');
    expect(html).toContain("color-mix(in oklab, #123456");
  });

  it("offers colour swatches and a custom colour on a selected note", () => {
    const html = renderToStaticMarkup(
      <CellAnnotationCard
        card={ANNOTATION_CARD}
        surface={annotationSurface("note", "amber")}
        selected
        onColorChange={() => {}}
      />,
    );
    expect(html).toContain('data-cell-card-toolbar="top"');
    for (const color of ANNOTATION_COLORS) {
      expect(html).toContain(`data-annotation-swatch="${color}"`);
    }
    expect(tagWith(html, "data-annotation-swatch", "amber")).toContain(
      'aria-pressed="true"',
    );
    expect(tagWith(html, "data-annotation-swatch", "rose")).not.toContain(
      'aria-pressed="true"',
    );
    expect(html).toContain('type="color"');
  });

  it("leaves swatches out of a selected note without onColorChange", () => {
    const html = renderToStaticMarkup(
      <CellAnnotationCard
        card={ANNOTATION_CARD}
        surface={annotationSurface("note", "amber")}
        selected
      />,
    );
    expect(html).not.toContain("data-annotation-swatch");
  });

  it("opens for typing when the canvas names it, a note for text and a section for a name", () => {
    const note = renderToStaticMarkup(
      <CellAnnotationCard
        card={ANNOTATION_CARD}
        surface={annotationSurface("note", "slate", { bodyText: "" })}
        selected
        onTextChange={() => {}}
        inlineEditingCardId="zone"
        onSetInlineEditingCardId={() => {}}
      />,
    );
    expect(note).toContain('data-annotation-editor="text"');
    expect(note).toContain("<textarea");
    const section = renderToStaticMarkup(
      <CellAnnotationCard
        card={ANNOTATION_CARD}
        surface={annotationSurface("section", "slate", { title: "" })}
        selected
        onTitleChange={() => {}}
        inlineEditingCardId="zone"
        onSetInlineEditingCardId={() => {}}
      />,
    );
    expect(section).toContain('data-annotation-editor="title"');
    expect(section).toContain('aria-label="Graph name"');
    expect(section).toContain("<input");
  });

  it("does not open an editor unless the canvas names the card, or on a read-only canvas", () => {
    const written = renderToStaticMarkup(
      <CellAnnotationCard
        card={ANNOTATION_CARD}
        surface={annotationSurface("note", "slate")}
        selected
        onTextChange={() => {}}
        inlineEditingCardId="another"
        onSetInlineEditingCardId={() => {}}
      />,
    );
    const readOnly = renderToStaticMarkup(
      <CellAnnotationCard
        card={ANNOTATION_CARD}
        surface={annotationSurface("note", "slate", { bodyText: "" })}
        selected
        inlineEditingCardId="zone"
        onSetInlineEditingCardId={() => {}}
      />,
    );
    expect(written).not.toContain("data-annotation-editor");
    expect(readOnly).not.toContain("data-annotation-editor");
  });
});

const AGENT_CARD: CellCardModel = {
  id: "scout",
  title: "Scout",
  subtitle: "Research agent",
  kind: "agent",
  col: 8,
  row: 0,
  widthCells: 12,
  heightCells: 8,
  ports: [
    {
      id: "brief",
      name: "brief",
      direction: "input",
      rowOffset: 2,
      artifactTypeId: "text.plain",
      shape: "one",
    },
    {
      id: "findings",
      name: "findings",
      direction: "output",
      rowOffset: 2,
      artifactTypeId: "text.markdown",
      shape: "many",
    },
  ],
};

function agentSurface(
  agentStatus: AgentCardSurfaceData["agentStatus"],
): AgentCardSurfaceData {
  return {
    kind: "agent",
    modelLabel: "claude-opus-5-5",
    agentStatus,
    linkedToolCount: 3,
    recentToolRows: [
      {
        id: "t1",
        toolName: "web.search",
        status: "done",
        summary: "8 results",
      },
      {
        id: "t2",
        toolName: "table.read",
        status: "running",
        summary: "parcels.csv",
      },
    ],
    lastMessageSnippet: "Two sources disagree on the parcel count.",
  };
}

describe("CellAgentCard", () => {
  const STATUS_TEXT = {
    idle: "Idle",
    thinking: "Thinking",
    streaming: "Streaming",
    error: "Error",
  } as const;

  for (const status of Object.keys(STATUS_TEXT) as Array<
    keyof typeof STATUS_TEXT
  >) {
    it(`renders the ${status} agent inside its exact cells`, () => {
      const html = renderToStaticMarkup(
        <CellAgentCard
          card={AGENT_CARD}
          surface={agentSurface(status)}
          selected
          connectedPortIds={new Set(["brief"])}
        />,
      );
      const rest = renderToStaticMarkup(
        <CellAgentCard
          card={AGENT_CARD}
          surface={agentSurface(status)}
          selected={false}
          connectedPortIds={new Set(["brief"])}
        />,
      );
      // Model and status ride in the header: only while selected.
      expect(rest).not.toContain(`data-agent-status-indicator="${status}"`);
      expect(rest).not.toContain("data-card-header-actions");
      expectExactBox(html, 12, 8);
      expect(html).toContain('data-card-kind="agent"');
      expect(html).toContain(`data-agent-status="${status}"`);
      expect(html).toContain(`data-agent-status-indicator="${status}"`);
      expect(html).toContain(STATUS_TEXT[status]);
      expect(html).toContain("claude-opus-5-5");
      expect(html).toContain('data-agent-tool-count="true"');
      expect(html).toContain("3 tools");
      expect(html).toContain('data-agent-tool-row="t1"');
      expect(html).toContain('data-agent-tool-row="t2"');
      expect(html).toContain('data-tool-status="running"');
      expect(html).toContain("web.search");
      expect(html).toContain('data-agent-message-snippet="true"');
      expect(html).toContain("Two sources disagree");
      for (const port of AGENT_CARD.ports) expectPortPinned(html, port, 12);
      expect(stemTag(html, "brief")).toContain("width:5.5px");
      expect(stemTag(html, "findings")).toContain("width:11.5px");
    });
  }
});

// --- Glass overlays and viewport layers ------------------------------------

function dockedJoin(overrides: Partial<CellDockedJoin> = {}): CellDockedJoin {
  const sourceSequence =
    overrides.sourceSequence ?? overrides.sequence ?? false;
  const targetSequence =
    overrides.targetSequence ?? overrides.sequence ?? false;
  return {
    pipeId: "p1",
    sourceCardId: "a",
    sourcePortId: "out",
    targetCardId: "b",
    targetPortId: "in",
    seamCol: 6,
    row: 2,
    seamPoint: { x: 300, y: 125 },
    color: "var(--artifact-table)",
    enabled: true,
    ...overrides,
    sourceSequence,
    targetSequence,
    sequence: overrides.sequence ?? (sourceSequence || targetSequence),
  };
}

describe("CellDockedBridgeLayer", () => {
  it("bridges a single seam with one strand inside a 30px hit target", () => {
    const html = renderToStaticMarkup(
      <CellDockedBridgeLayer joins={[dockedJoin()]} />,
    );
    const button = tagWith(html, "data-docked-join", "p1");
    expect(button).toContain('type="button"');
    expect(button).toContain('data-docked-sequence="false"');
    expect(button).toContain('data-docked-enabled="true"');
    expect(button).toContain("left:285px");
    expect(button).toContain("top:110px");
    expect(button).toContain("width:30px");
    expect(button).toContain("height:30px");
    expect(html).toContain('viewBox="-15 -15 30 30"');
    expect(html).toContain('data-docked-strands="1"');
    expect(html).toContain('stroke-width="3"');
    expect(count(html, /<line /)).toBe(1);
    expect(html).toContain('stroke-linecap="round"');
    expect(html).toContain('x1="-6" y1="0" x2="6" y2="0"');
    expect(html).not.toContain("stroke-dasharray");
    expect(html).not.toContain("data-docked-coupler");
  });

  it("bridges a list seam with two strands", () => {
    const html = renderToStaticMarkup(
      <CellDockedBridgeLayer
        joins={[dockedJoin({ pipeId: "p2", sequence: true })]}
      />,
    );
    expect(tagWith(html, "data-docked-join", "p2")).toContain(
      'data-docked-sequence="true"',
    );
    expect(html).toContain('data-docked-strands="2"');
    expect(html).toContain('stroke-width="2.1"');
    expect(count(html, /<line /)).toBe(2);
    expect(html).toContain('y1="-2.65"');
    expect(html).toContain('y1="2.65"');
  });

  it("dashes a disabled bridge and rings a selected or hovered one", () => {
    const html = renderToStaticMarkup(
      <CellDockedBridgeLayer
        joins={[
          dockedJoin({ pipeId: "off", enabled: false }),
          dockedJoin({ pipeId: "picked", seamPoint: { x: 300, y: 225 } }),
          dockedJoin({ pipeId: "over", seamPoint: { x: 300, y: 325 } }),
        ]}
        selectedPipeIds={new Set(["picked"])}
        hoveredPipeId="over"
      />,
    );
    expect(tagWith(html, "data-docked-join", "off")).toContain(
      'data-docked-enabled="false"',
    );
    expect(html).toContain('stroke-dasharray="2.5 2"');
    expect(html).toContain("joinDisabled");
    expect(tagWith(html, "data-docked-join", "picked")).toContain(
      'aria-pressed="true"',
    );
    expect(tagWith(html, "data-docked-join", "over")).toContain(
      'data-docked-active="true"',
    );
    expect(tagWith(html, "data-docked-join", "off")).toContain(
      'data-docked-active="false"',
    );
    expect(count(html, /data-docked-coupler="true"/)).toBe(2);
  });

  it("draws nothing for no joins", () => {
    expect(renderToStaticMarkup(<CellDockedBridgeLayer joins={[]} />)).toBe("");
  });

  it("eases a list end into a single end across the seam", () => {
    const html = renderToStaticMarkup(
      <CellDockedBridgeLayer
        joins={[
          dockedJoin({
            pipeId: "into-one",
            sourceSequence: true,
            targetSequence: false,
          }),
          dockedJoin({
            pipeId: "into-many",
            sourceSequence: false,
            targetSequence: true,
            seamPoint: { x: 300, y: 225 },
          }),
        ]}
      />,
    );
    expect(tagWith(html, "data-docked-join", "into-one")).toContain(
      'data-docked-sequence="true"',
    );
    expect(count(html, /<line /)).toBe(0);
    expect(count(html, /data-docked-strands="2"/)).toBe(2);
    // Two strands leave the list output and meet on the single input.
    expect(html).toContain('d="M-6,-2.65 C-4,-2.65 4,0 6,0"');
    expect(html).toContain('d="M-6,2.65 C-4,2.65 4,0 6,0"');
    // And the other way: one strand splits into the list input.
    expect(html).toContain('d="M-6,0 C-4,0 4,-2.65 6,-2.65"');
    expect(html).toContain('d="M-6,0 C-4,0 4,2.65 6,2.65"');
  });
});

const ATTACHMENT: CellPipeAttachment = {
  pipeId: "p9",
  anchor: { x: 400, y: 175 },
  segmentOrientation: "horizontal",
  widthCells: 6,
  heightCells: 1,
  label: "rows",
  conversionLabel: "csv → table",
  color: "var(--artifact-table)",
  enabled: true,
  isDocked: false,
};

describe("CellEdgeSelectorPill", () => {
  it("centres a 6×1-cell grab box with the label, conversion chip and remove", () => {
    const html = renderToStaticMarkup(
      <CellEdgeSelectorPill
        attachment={ATTACHMENT}
        selected
        onRemove={() => {}}
      />,
    );
    const box = tagWith(html, "data-edge-selector-pill", "p9");
    expect(box).toContain('data-edge-selector-orientation="horizontal"');
    expect(box).toContain('data-selected="true"');
    expect(box).toContain("left:325px");
    expect(box).toContain("top:162.5px");
    expect(box).toContain("width:150px");
    expect(box).toContain("height:25px");
    expect(box).toContain('data-hovered="false"');
    expect(html).not.toContain("data-edge-selector-color");
    expect(html).toMatch(/data-edge-selector-label="true"[^>]*>rows</);
    expect(html).toMatch(
      /data-edge-selector-conversion="true"[^>]*>csv → table</,
    );
    // The remove control names the connection, never the port: "Remove
    // rows" reads as deleting the rows themselves.
    expect(html).toContain('aria-label="Remove connection"');
    expect(html).toContain('title="Remove connection"');
    expect(html).not.toContain("Remove rows");
  });

  it("words the remove control for the connection it cuts", () => {
    for (const removeLabel of [
      "Remove connection",
      "Disconnect",
      "Unlink (keep snapshot)",
      "Remove empty preview",
    ]) {
      const html = renderToStaticMarkup(
        <CellEdgeSelectorPill
          attachment={{ ...ATTACHMENT, label: "decisions", removeLabel }}
          onRemove={() => {}}
        />,
      );
      expect(html).toContain(`aria-label="${removeLabel}"`);
      expect(html).toContain(`title="${removeLabel}"`);
      expect(html).not.toContain("Remove decisions");
    }
  });

  it("falls back to a 6×1 box and leaves out absent parts", () => {
    const html = renderToStaticMarkup(
      <CellEdgeSelectorPill
        attachment={{
          ...ATTACHMENT,
          widthCells: 0,
          heightCells: 0,
          conversionLabel: null,
          segmentOrientation: "vertical",
        }}
      />,
    );
    const box = tagWith(html, "data-edge-selector-pill", "p9");
    expect(box).toContain('data-selected="false"');
    expect(box).toContain('data-edge-selector-orientation="vertical"');
    expect(box).toContain("width:150px");
    expect(box).toContain("height:25px");
    expect(html).not.toContain("data-edge-selector-conversion");
    expect(html).not.toContain("Remove connection");
  });

  it("renders a caller's action in its children slot", () => {
    const html = renderToStaticMarkup(
      <CellEdgeSelectorPill attachment={ATTACHMENT}>
        <button type="button" data-test-menu="true">
          menu
        </button>
      </CellEdgeSelectorPill>,
    );
    expect(html).toContain('data-test-menu="true"');
  });

  it("omits the duplicate conversion chip when the pill label already names the conversion", () => {
    const html = renderToStaticMarkup(
      <CellEdgeSelectorPill
        attachment={{
          ...ATTACHMENT,
          label: "csv → table",
          conversionLabel: "csv → table",
        }}
      />,
    );
    expect(html).toContain("csv → table");
    expect(html).not.toContain("data-edge-selector-conversion");
  });
});

describe("CellMarqueeOverlay", () => {
  it("draws nothing without a marquee", () => {
    expect(renderToStaticMarkup(<CellMarqueeOverlay marquee={null} />)).toBe(
      "",
    );
  });

  it("normalizes a drag in any direction into one box", () => {
    const html = renderToStaticMarkup(
      <CellMarqueeOverlay
        marquee={{ start: { x: 320, y: 90 }, current: { x: 120, y: 240 } }}
      />,
    );
    const box = tagWith(html, "data-cell-marquee", "true");
    expect(box).toContain("left:120px");
    expect(box).toContain("top:90px");
    expect(box).toContain("width:200px");
    expect(box).toContain("height:150px");
    expect(box).toContain("marquee");
  });
});

const PEER: CellRemotePeerState = {
  actorId: "ada",
  displayName: "Ada",
  color: "var(--peer-ada)",
  cursor: { x: 410, y: 220 },
  activity: "moving_nodes",
  selectedCardIds: ["merge"],
  draggingCards: { merge: { col: 14, row: 8 }, ghost: { col: 2, row: 18 } },
};

describe("CellRemotePresenceLayer", () => {
  it("draws a peer's cursor and a ghost frame where each dragged card lands", () => {
    const html = renderToStaticMarkup(
      <CellRemotePresenceLayer
        peers={[PEER]}
        cards={[{ ...operatorCard(operatorSurface()), id: "merge" }]}
      />,
    );
    const known = tagWith(html, "data-remote-drag-ghost", "ada:merge");
    expect(known).toContain("transform:translate3d(346px, 196px, 0)");
    expect(known).toContain("width:308px");
    expect(known).toContain("height:408px");
    expect(known).toContain(
      "border-color:color-mix(in srgb, var(--peer-ada) 65%, transparent)",
    );
    expect(known).toContain(
      "background-color:color-mix(in srgb, var(--peer-ada) 6%, transparent)",
    );
    // A card the layer was not told about takes the standard 12 × 6 size.
    const unknown = tagWith(html, "data-remote-drag-ghost", "ada:ghost");
    expect(unknown).toContain("transform:translate3d(46px, 446px, 0)");
    expect(unknown).toContain("width:308px");
    expect(unknown).toContain("height:158px");

    const cursor = tagWith(html, "data-remote-peer-cursor", "ada");
    expect(cursor).toContain("transform:translate3d(410px, 220px, 0)");
    expect(cursor).toContain('data-remote-peer-activity="moving_nodes"');
    expect(html).toMatch(/data-remote-peer-name="true"[^>]*>Ada</);
  });

  it("leaves the cursor out for a peer with no pointer on the canvas", () => {
    const html = renderToStaticMarkup(
      <CellRemotePresenceLayer
        peers={[{ ...PEER, cursor: null, draggingCards: {} }]}
      />,
    );
    expect(html).not.toContain("data-remote-peer-cursor");
    expect(html).not.toContain("data-remote-drag-ghost");
  });
});

describe("CellViewportLayer", () => {
  // Vitest runs a StyleX stub that keeps rule names, not compiled CSS; the
  // `underCards` and `overCards` rules are z-index 3 and 6.
  it("places the under-cards plane between the frosted sheet and the cards", () => {
    const html = renderToStaticMarkup(
      <CellViewportLayer
        layer="under-cards"
        viewport={{ x: 40, y: -20, zoom: 1.5 }}
      />,
    );
    const layer = tagWith(html, "data-cell-viewport-layer", "under-cards");
    expect(layer).toContain("underCards");
    expect(layer).toContain("transform:translate(40px, -20px) scale(1.5)");
  });

  it("places the over-cards plane above the cards and wiring", () => {
    const html = renderToStaticMarkup(
      <CellViewportLayer layer="over-cards">
        <CellMarqueeOverlay
          marquee={{ start: { x: 0, y: 0 }, current: { x: 10, y: 10 } }}
        />
      </CellViewportLayer>,
    );
    const layer = tagWith(html, "data-cell-viewport-layer", "over-cards");
    expect(layer).toContain("overCards");
    expect(layer).toContain("transform:translate(0px, 0px) scale(1)");
    expect(html).toContain('data-cell-marquee="true"');
  });
});

// --- Punched wells ----------------------------------------------------------

/** Where a punched port's 24px hit target sits: 22px inside its card's edge. */
function expectPortPunched(html: string, port: CellPort, widthCells: number) {
  const centreX = port.direction === "input" ? 22 : widthCells * 25 - 22;
  const centreY = (port.rowOffset + 0.5) * 25;
  const tag = portTag(html, port.id);
  expect(tag).toContain('data-port-well="punched"');
  expect(tag).toContain(`left:${centreX - 12}px`);
  expect(tag).toContain(`top:${centreY - 12}px`);
}

/** The punched socket drawn inside a port's button. */
function socketOf(html: string, portId: string): string {
  const start = html.indexOf(`data-port-id="${portId}"`);
  expect(start, portId).toBeGreaterThanOrEqual(0);
  const end = html.indexOf("</button>", start);
  return html.slice(start, end);
}

describe("punched wells", () => {
  it("pins an artifact card's punched output to its bottom-right corner and keeps its input on its row midline", () => {
    const card: CellCardModel = {
      ...ARTIFACT_CARD,
      ports: [
        {
          ...ARTIFACT_CARD.ports[0]!,
          id: CARD_INPUT_HANDLE_ID,
          rowOffset: 2,
        },
        {
          id: ARTIFACT_CARD_OUTPUT_PORT_ID,
          name: "artifact",
          direction: "output",
          rowOffset: artifactCardOutputRow(ARTIFACT_CARD.heightCells),
          artifactTypeId: "image.raster",
          shape: "one",
        },
      ],
    };
    const punched = renderArtifact(PREVIEWS.image, { card, well: "punched" });
    expect(punched).toContain("border-radius:18px");
    const hole = portTag(punched, ARTIFACT_CARD_OUTPUT_PORT_ID);
    expect(hole).toContain('data-port-well="punched"');
    // (250 - 22, 200 - 22), less half the 24px hit target.
    expect(hole).toContain("left:216px");
    expect(hole).toContain("top:166px");
    // The input keeps its row midline, aligned with operator ports.
    expectPortPunched(punched, card.ports[0]!, 10);
    // Recessed, both stay on their row's gutter cells with standard 12px radius.
    const recessed = renderArtifact(PREVIEWS.image, { card });
    expect(recessed).toContain("border-radius:12px");
    for (const port of card.ports) expectPortPinned(recessed, port, 10);
  });

  it("insets punched text/data artifact previews per port side while keeping visual media full-bleed", () => {
    const twoPortCard: CellCardModel = {
      ...ARTIFACT_CARD,
      ports: [
        {
          ...ARTIFACT_CARD.ports[0]!,
          id: CARD_INPUT_HANDLE_ID,
          rowOffset: 2,
        },
        {
          id: ARTIFACT_CARD_OUTPUT_PORT_ID,
          name: "artifact",
          direction: "output",
          rowOffset: artifactCardOutputRow(ARTIFACT_CARD.heightCells),
          artifactTypeId: "scalar.text",
          shape: "one",
        },
      ],
    };
    const outputOnlyCard: CellCardModel = {
      ...ARTIFACT_CARD,
      ports: [twoPortCard.ports[1]!],
    };
    for (const surface of Object.values(PREVIEWS)) {
      const html = renderArtifact(surface, {
        card: twoPortCard,
        well: "punched",
      });
      const preview = tagWith(html, "data-preview-content", "true");
      if (isFullBleedArtifactPreview(surface.previewKind)) {
        expect(preview).not.toContain(`left:${PUNCHED_LABEL_INSET}px`);
        expect(preview).not.toContain(`right:${PUNCHED_LABEL_INSET}px`);
      } else {
        expect(preview).toContain(`left:${PUNCHED_LABEL_INSET}px`);
        expect(preview).toContain(`right:${PUNCHED_LABEL_INSET}px`);
      }
    }
    // Standalone output-only text/data card only insets the right side.
    const standaloneFile = tagWith(
      renderArtifact(PREVIEWS.file, { card: outputOnlyCard, well: "punched" }),
      "data-preview-content",
      "true",
    );
    expect(standaloneFile).not.toContain("left:");
    expect(standaloneFile).toContain(`right:${PUNCHED_LABEL_INSET}px`);
    // In gutter wells, text/data previews fill the plate.
    const recessedFile = tagWith(
      renderArtifact(PREVIEWS.file, { card: twoPortCard }),
      "data-preview-content",
      "true",
    );
    expect(recessedFile).not.toContain("left:");
    expect(recessedFile).not.toContain("right:");
  });

  it("drills every operator port through the plate, with no stem", () => {
    const { html } = renderOperator(operatorSurface(), { well: "punched" });
    expect(tagWith(html, "data-cell-card", "true")).toContain(
      'data-well="punched"',
    );
    for (const port of OPERATOR_PORTS) expectPortPunched(html, port, 12);
    expect(html).not.toContain("data-port-stem");
    // Synthesized plugs are punched too.
    expect(portTag(html, "images:1")).toContain('data-port-well="punched"');
    // The plate is masked as a whole: each hole cuts its fill and everything
    // on it, so the canvas and the pipe under the card show through.
    const plate = /<article[^>]*>/.exec(html)?.[0] ?? "";
    expect(plate).toContain("mask-image:radial-gradient");
    expect(plate).toContain("mask-composite:intersect");
    // The mask would clip the plate's own drop shadow with it, so the shadow
    // lives on a transparent sibling behind the plate instead.
    expect(tagWith(html, "data-plate-shadow", "true")).toContain("plateShadow");
  });

  it("runs a connected pipe into its hole and leaves an open hole empty", () => {
    const { html } = renderOperator(operatorSurface(), { well: "punched" });
    const connected = socketOf(html, "result");
    expect(connected).toContain('data-punched-socket="connected"');
    expect(connected).toContain('data-port-ring="list"');
    // The socket draws only the hole's cut: its shaded wall and lip, the
    // glow and the port's fitting. No floor, no stub, no clip: the stage's
    // pipe runs under the card and shows through the hole cut in the plate.
    expect(connected).toContain('data-cell-well="punched"');
    expect(connected).toContain('data-cell-well-wall="open"');
    expect(connected).not.toContain("data-cell-well-floor");
    expect(connected).not.toContain("data-cell-well-stub");
    expect(connected).not.toContain("clipPath");
    const open = socketOf(html, "report");
    expect(open).toContain('data-punched-socket="open"');
    expect(open).not.toContain("data-cell-well-stub");
    expect(open).toContain('data-port-ring="single"');
    // The glow's layer is drawn unlit, so it fades in rather than mounts.
    expect(open).toContain('data-port-glow="off"');
  });

  it("glows a hot hole without painting a pipe of its own", () => {
    const { html } = renderOperator(operatorSurface(), {
      well: "punched",
      activePortKey: "merge:source",
      connectedPortIds: new Set(),
    });
    const hot = socketOf(html, "source");
    expect(hot).toContain('data-punched-socket="open"');
    expect(hot).not.toContain("data-cell-well-stub");
    expect(hot).toContain('data-port-glow="on"');
    // No tinted disc behind the hole: the hole glows instead.
    expect(portTag(html, "source")).not.toMatch(/class="[^"]*portHot/);
  });

  it("paints its own floor and stub where no stage lies beneath the card", () => {
    // The focus view draws a card a second time with no glass stage under
    // it, so its punched sockets paint the bore as they did before the
    // holes were real: a floored well with the pipe's stub in it.
    const { html } = renderOperator(operatorSurface(), {
      well: "punched",
      focused: true,
    });
    const connected = socketOf(html, "result");
    expect(connected).toContain('data-cell-well-floor="true"');
    expect(connected).toContain('data-cell-well-stub="list"');
    // An output's stub runs out to the card's right edge...
    expect(connected).toMatch(/d="M0,0 L7\.6/);
    // ...clipped to the well's lip (18px corner - 8px padding = 10px).
    expect(connected).toMatch(
      /<clipPath id="(punch-[^"]+bore)"><circle r="10">/,
    );
    expect(connected).toMatch(
      /data-cell-well-stub="list" clip-path="url\(#punch-[^"]+bore\)"/,
    );
    // An open port keeps its floor and ring, with no pipe painted in it.
    const open = socketOf(html, "report");
    expect(open).toContain('data-cell-well-floor="true"');
    expect(open).not.toContain("data-cell-well-stub");
  });

  it("moves port labels, plug rows and the add button in past the holes", () => {
    expect(PUNCHED_LABEL_INSET).toBe(30);
    const { html } = renderOperator(operatorSurface(), { well: "punched" });
    expect(tagWith(html, "data-port-row", "2")).toContain(
      "padding-inline:30px",
    );
    expect(tagWith(html, "data-instance-plug-row", "images:0")).toContain(
      "padding-left:30px",
    );
    expect(tagWith(html, "data-instance-plug-row", "images:1")).toContain(
      "padding-left:30px",
    );
    expect(tagWith(html, "data-instance-plug-add", "images")).toContain(
      "padding-left:30px",
    );
    // The full label remains available in a native tooltip on narrow cards.
    expect(tagWith(html, "data-port-tab", "report")).toContain(
      'title="report"',
    );
  });

  it("draws a liquid card's punched well with the liquid glass paints", () => {
    const { html } = renderOperator(operatorSurface(), {
      well: "punched",
      material: "liquid",
    });
    const connected = socketOf(html, "result");
    expect(connected).toContain("well-wall-liquid");
    expect(connected).toContain("well-meniscus");
    expect(connected).toContain("well-specular");
    // Each socket's paints have ids of their own.
    const ids = [...html.matchAll(/id="(punch-[^"]+-well-edge)"/g)].map(
      (match) => match[1],
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(1);
  });

  it("paints the plate at the look's card fill, or solid without one", () => {
    const liquid = renderOperator(operatorSurface(), {
      material: "liquid",
      cardFill: 0.4,
    }).html;
    expect(liquid).toMatch(
      /<article[^>]*background-color:color-mix\(in srgb, [^;]* 40%, transparent\)/,
    );
    const frost = renderOperator(operatorSurface(), { cardFill: 1 }).html;
    expect(frost).toMatch(/<article[^>]*100%, transparent\)/);
    const solid = renderOperator(operatorSurface()).html;
    expect(solid).not.toMatch(/<article[^>]*background-color/);
  });

  it("leaves the recessed card exactly as it was", () => {
    const { html } = renderOperator(operatorSurface());
    expect(tagWith(html, "data-cell-card", "true")).toContain(
      'data-well="recessed"',
    );
    for (const port of OPERATOR_PORTS) expectPortPinned(html, port, 12);
    expect(html).not.toContain("data-punched-socket");
    expect(html).not.toContain("data-port-well");
    expect(html).not.toContain("padding-inline:34px");
    expect(stemTag(html, "source")).toContain("width:11.5px");
  });

  it("cuts an artifact card's holes clean through its preview, with no collar", () => {
    const html = renderArtifact(PREVIEWS.image, { well: "punched" });
    for (const port of ARTIFACT_CARD.ports) expectPortPunched(html, port, 10);
    expect(html).not.toContain("data-port-stem");
    expect(html).not.toContain("data-punched-collar");
    for (const id of ["in", "out"]) {
      const socket = socketOf(html, id);
      // No floor or stub under the hole, only a thin open wall: the canvas
      // and the stage's pipe show through the cut in the plate.
      expect(socket).toContain('data-cell-well-wall="open"');
      expect(socket).not.toContain("data-cell-well-floor");
      expect(socket).not.toContain("data-cell-well-stub");
    }
    expect(socketOf(html, "out")).toContain('data-punched-socket="connected"');
    expect(socketOf(html, "in")).toContain('data-punched-socket="open"');

    // The plate keeps its border and shadow but paints no fill of its own...
    expect(/<article[^>]*>/.exec(html)?.[0]).toContain(
      "background-color:transparent",
    );
    // ...its fill and the preview sit on a layer the holes are cut out of, in
    // its own box: 5px (4 inset + 1 border) in, 21px (20 + 1) down.
    const interior = tagWith(html, "data-plate-interior", "punched");
    expect(interior).toContain(
      "mask-image:radial-gradient(circle at 17px 41.5px, transparent 9.75px, black 10.25px), radial-gradient(circle at 223px 91.5px, transparent 9.75px, black 10.25px)",
    );
    expect(interior).toContain("mask-composite:intersect");
    expect(html.indexOf("data-plate-interior")).toBeLessThan(
      html.indexOf('data-artifact-preview="image"'),
    );
  });

  it("cuts the corner hole through a punched sequence's backs at the pin", () => {
    const card: CellCardModel = {
      ...ARTIFACT_CARD,
      ports: [
        {
          id: ARTIFACT_CARD_OUTPUT_PORT_ID,
          name: "artifact",
          direction: "output",
          rowOffset: artifactCardOutputRow(ARTIFACT_CARD.heightCells),
          artifactTypeId: "image.raster",
          shape: "many",
        },
      ],
    };
    const surface = { ...PREVIEWS.image, itemCount: 3, stackImageUrls: [] };
    const html = renderArtifact(surface, { card, well: "punched" });
    // The hole is (228, 178) in the card, (224, 158) in a back's own box.
    expect(tagWith(html, "data-artifact-stack-back", "1")).toContain(
      "mask-image:radial-gradient(circle at 224px 158px, transparent 9.75px, black 10.25px)",
    );
    // In the gutter the backs are whole.
    expect(
      tagWith(
        renderArtifact(surface, { card }),
        "data-artifact-stack-back",
        "1",
      ),
    ).not.toContain("mask-image");
  });

  it("runs a collection's member and spare rows between the holes", () => {
    const html = renderToStaticMarkup(
      <CellCollectionCard
        card={COLLECTION_CARD}
        surface={COLLECTION_SURFACE}
        selected={false}
        dragging={false}
        well="punched"
        onRemoveMember={() => {}}
      />,
    );
    for (const port of COLLECTION_CARD.ports) expectPortPunched(html, port, 10);
    for (const member of COLLECTION_SURFACE.members) {
      expect(tagWith(html, "data-collection-member", member.id)).toContain(
        "padding-inline:30px",
      );
    }
    expect(tagWith(html, "data-collection-spare-plug", "true")).toContain(
      "padding-inline:30px",
    );
    // An artifact's preview is cut through an interior layer; every other
    // punched plate, a collection's included, is masked as a whole.
    expect(html).not.toContain("data-plate-interior");
    expect(html).not.toContain("data-cell-well-floor");
    expect(html).not.toContain("data-cell-well-stub");
    const plate = /<article[^>]*>/.exec(html)?.[0] ?? "";
    expect(plate).toContain("mask-image:radial-gradient");
    expect(plate).toContain("mask-composite:intersect");
  });

  it("keeps a punched seam selectable without drawing the pipe", () => {
    const html = renderToStaticMarkup(
      <CellDockedBridgeLayer
        joins={[dockedJoin()]}
        punched
        selectedPipeIds={new Set(["p1"])}
      />,
    );
    const button = tagWith(html, "data-docked-join", "p1");
    expect(button).toContain("width:30px");
    expect(button).toContain('aria-pressed="true"');
    expect(html).toContain('data-docked-coupler="true"');
    expect(html).not.toContain("data-docked-strands");
  });
});

// --- Static source guardrails ----------------------------------------------

const CELL_CANVAS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const LANE_SOURCES = [
  "cell-card-geometry.ts",
  "CellCanvasContext.tsx",
  "cards/CellOperatorCard.tsx",
  "cards/CellArtifactCard.tsx",
  "cards/CellAnnotationAndAgentCards.tsx",
  "cards/CellAnnotationCard.tsx",
  "cards/CellArtifactSequenceSpread.tsx",
  "cell-artifact-stacking.ts",
  "CellGlassOverlays.tsx",
  "punched-port.tsx",
] as const;
const LANE_TESTS = [
  "cell-card-geometry.test.ts",
  "cards/CellRealCards.test.tsx",
  "cards/CellArtifactSequenceSpread.test.tsx",
  "cell-artifact-stacking.test.ts",
] as const;

// Built from parts so this file does not contain the strings it bans.
const XYFLOW_IMPORT = ["@xyflow", "react"].join("/");
const PHONE_TOUCH = ["phone", "Touch"].join("");

function readLaneFile(relative: string): string {
  return readFileSync(path.join(CELL_CANVAS_DIR, relative), "utf8");
}

describe("lane 2 source guardrails", () => {
  for (const file of [...LANE_SOURCES, ...LANE_TESTS]) {
    it(`${file} stays off React Flow, backdrop blur and phone targets`, () => {
      const source = readLaneFile(file);
      expect(source).not.toContain(XYFLOW_IMPORT);
      expect(source).not.toMatch(/backdrop-?filter/i);
      expect(source).not.toContain(PHONE_TOUCH);
      expect(source).not.toMatch(/["']:hover["']\s*:/);
      expect(source).not.toMatch(/from\s+["'][^"']*sandbox\//);
    });
  }

  for (const file of LANE_SOURCES) {
    it(`${file} paints with tokens, not raw hex colours`, () => {
      expect(readLaneFile(file)).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    });
  }
});

// --- Ports that share an id across directions -------------------------------

describe("an operator whose input and output are both named image", () => {
  const IMAGE_PORTS: readonly CellPort[] = [
    {
      id: "image",
      name: "image",
      direction: "input",
      rowOffset: 2,
      artifactTypeId: "image.raster",
      shape: "one",
    },
    {
      id: "image",
      name: "image",
      direction: "output",
      rowOffset: 2,
      artifactTypeId: "image.raster",
      shape: "one",
    },
  ];
  const surface = operatorSurface({
    instancePlugGroups: [],
    configFields: [],
    appendix: null,
  });
  const card = { ...operatorCard(surface), ports: IMAGE_PORTS };

  function render(extra: Partial<ComponentProps<typeof CellOperatorCard>>) {
    return renderToStaticMarkup(
      <CellOperatorCard
        card={card}
        surface={surface}
        selected={false}
        dragging={false}
        {...extra}
      />,
    );
  }
  const imagePort = (html: string, direction: "input" | "output") =>
    tagWith(html, "data-port-direction", direction);

  it("draws both ports, one on each side", () => {
    const html = render({});
    expect(count(html, /data-port-id="image"/)).toBe(2);
    expect(imagePort(html, "input")).toContain('data-port-id="image"');
    expect(imagePort(html, "output")).toContain('data-port-id="image"');
  });

  it("marks each side connected on its own", () => {
    const html = render({ connectedPortIds: new Set(["output:image"]) });
    expect(imagePort(html, "output")).toContain('data-port-connected="true"');
    expect(imagePort(html, "input")).toContain('data-port-connected="false"');
    // A bare id still reads as connected, for callers with one port per name.
    const bare = render({ connectedPortIds: new Set(["image"]) });
    expect(imagePort(bare, "input")).toContain('data-port-connected="true"');
  });

  it("lights only the side a connection drag is over", () => {
    const html = render({ activePortKey: "merge:input:image" });
    expect(imagePort(html, "input")).toContain('data-port-hot="true"');
    expect(imagePort(html, "output")).toContain('data-port-hot="false"');
  });
});

// --- Stack style -----------------------------------------------------------

describe("CellArtifactCard stack style", () => {
  const stacked = { ...PREVIEWS.image, itemCount: 3, stackImageUrls: [] };

  it("fans by default and lays a deck straight when asked", () => {
    const fan = renderArtifact(stacked);
    expect(tagWith(fan, "data-cell-card", "true")).toContain(
      'data-stack-style="fan"',
    );
    expect(tagWith(fan, "data-artifact-stack-back", "1")).toContain(
      "transform:rotate(",
    );

    const deck = renderArtifact(stacked, { stackStyle: "deck" });
    const first = tagWith(deck, "data-artifact-stack-back", "1");
    const second = tagWith(deck, "data-artifact-stack-back", "2");
    expect(first).toContain("transform:translate3d(0px, 6px, 0) scale(0.96)");
    expect(second).toContain("transform:translate3d(0px, 12px, 0) scale(0.92)");
    for (const back of [first, second]) {
      expect(back).toContain("transform-origin:center bottom");
      expect(back).not.toContain("rotate(");
    }
  });

  it("cuts each hole through a deck's backs where the plate's hole lands", () => {
    const html = renderArtifact(stacked, {
      stackStyle: "deck",
      well: "punched",
    });
    const first = tagWith(html, "data-artifact-stack-back", "1");
    // Plate 242×176 at (4, 20). The back scales 0.96 about (125, 196) and
    // drops 6, so both of this card's holes are cut in the back's own box.
    expect(first).toContain("circle at 13.708333333333329px 30.6875px");
    expect(first).toContain(
      "circle at 228.29166666666669px 82.77083333333333px",
    );
    expect(first).toContain("mask-composite:intersect");
  });

  it("cuts a punched stack's input and output holes through every back", () => {
    const card: CellCardModel = {
      ...ARTIFACT_CARD,
      ports: [
        {
          id: CARD_INPUT_HANDLE_ID,
          name: "feed",
          direction: "input",
          rowOffset: 2,
          artifactTypeId: "image.raster",
          shape: "one",
        },
        {
          id: ARTIFACT_CARD_OUTPUT_PORT_ID,
          name: "artifact",
          direction: "output",
          rowOffset: artifactCardOutputRow(ARTIFACT_CARD.heightCells),
          artifactTypeId: "image.raster",
          shape: "many",
        },
      ],
    };
    const surface = { ...PREVIEWS.image, itemCount: 3, stackImageUrls: [] };
    const fan = renderArtifact(surface, { card, well: "punched" });
    const deck = renderArtifact(surface, {
      card,
      well: "punched",
      stackStyle: "deck",
    });
    for (const html of [fan, deck]) {
      for (const slot of ["1", "2"]) {
        const mask = tagWith(html, "data-artifact-stack-back", slot).match(
          /(?:^|[^-])mask-image:([^;"]*)/,
        );
        expect(mask?.[1]?.match(/radial-gradient/g)).toHaveLength(2);
      }
    }
    // The fan turns about the output hole, so that hole stays at the pin
    // and the input hole is the clockwise inverse of the turn.
    const fanBack = tagWith(fan, "data-artifact-stack-back", "1");
    expect(fanBack).toContain(
      "circle at 224px 158px, transparent 9.75px, black 10.25px",
    );
    expect(fanBack).toContain(
      "circle at 20.925483984519794px 37.43055550812852px, transparent 9.75px, black 10.25px",
    );
    expect(tagWith(fan, "data-artifact-stack-back", "2")).toContain(
      "circle at 23.975696159282947px 32.43516466368257px, transparent 9.75px, black 10.25px",
    );
    // The deck scales about the plate's bottom centre, so both holes move
    // and the disc widens by the scale.
    const deckBack = tagWith(deck, "data-artifact-stack-back", "1");
    expect(deckBack).toContain(
      "circle at 13.708333333333329px 30.6875px, transparent 10.15625px",
    );
    expect(deckBack).toContain(
      "circle at 228.29166666666669px 151px, transparent 10.15625px",
    );
  });

  it("does not swing in the backs a stack mounts with", () => {
    const html = renderArtifact(stacked);
    expect(tagWith(html, "data-artifact-stack-back", "1")).toContain(
      'data-stack-back-state="rest"',
    );
  });

  it("lifts its plate as a merge target and readies the dragged card to tuck", () => {
    const fanHover = renderArtifact(PREVIEWS.image, { mergeHover: true });
    expect(tagWith(fanHover, "data-cell-card", "true")).toContain(
      'data-merge-hover="true"',
    );
    expect(fanHover).toContain("transform:rotate(1.4deg) translateY(-2px)");
    const deckHover = renderArtifact(PREVIEWS.image, {
      mergeHover: true,
      stackStyle: "deck",
    });
    expect(deckHover).toContain("transform:translateY(-5px) scale(1.01)");
    const merging = renderArtifact(PREVIEWS.image, { merging: true });
    expect(merging).toContain("transform:rotate(-1.6deg) scale(0.95)");
    const deckMerging = renderArtifact(PREVIEWS.image, {
      merging: true,
      stackStyle: "deck",
    });
    expect(deckMerging).toContain("transform:scale(0.95)");
    // At rest the plate carries no transform.
    expect(renderArtifact(PREVIEWS.image)).not.toMatch(
      /<article[^>]*transform:/,
    );
  });
});

// --- Schema-driven config fields ---------------------------------------------

function renderRichOperator(
  config: Record<string, unknown>,
  options: Parameters<typeof buildOperatorCardsAndSurfaces>[2] = {},
  spec = vectorLayerSpec,
) {
  const id = "node";
  const { cards, surfaces } = buildOperatorCardsAndSurfaces(
    fixtureDocument([fixtureNode(id, spec, config)]),
    richRegistry,
    options,
  );
  const card = cards[0]!;
  const surface = surfaces.get(id);
  if (surface?.kind !== "operator") throw new Error("operator surface");
  const html = renderToStaticMarkup(
    <CellOperatorCard
      card={card}
      surface={surface}
      selected
      dragging={false}
      onConfigChange={() => {}}
      onToggleConfigSection={() => {}}
    />,
  );
  return { html, card, surface };
}

describe("CellOperatorCard schema config fields", () => {
  it("draws a slider with a tabular readout, a colour well with its hex, a segmented choice and a switch", () => {
    const { html } = renderRichOperator({ title: "Roads", opacity: 0.4 });
    // Opacity: the kit's range input and its printed value.
    expect(html).toMatch(/type="range"[^>]*value="0.4"/);
    expect(html).toContain(">0.40</output>");
    // Visible: a dense switch, named by its label.
    expect(html).toMatch(
      /role="switch"[^>]*aria-checked="true"[^>]*aria-labelledby/,
    );
    // Blend: segments with the schema's labels.
    expect(html).toContain('role="radiogroup" aria-label="Blend"');
    expect(html).toContain(">Multiply<");
    // Style › Fill: the swatch and the exact hex beside it.
    expect(html).toContain('type="color" aria-label="Fill"');
    expect(html).toMatch(/aria-label="Fill hex"[^>]*value="#3366ff"/);
  });

  it("draws the `Style` union with its branch picker and only the active branch's fields", () => {
    const simple = renderRichOperator({ title: "Roads" }).html;
    expect(simple).toContain(
      'data-config-union="style" data-config-branch="simple"',
    );
    expect(simple).toContain('aria-label="Style mode"');
    expect(simple).toContain('data-config-field="style.fill"');
    expect(simple).not.toContain('data-config-list="style.categories"');

    const categorized = renderRichOperator({
      title: "Roads",
      style: {
        kind: "categorized_points",
        categories: [{ id: "c1", title: "Roads", color: "#ff0000" }],
      },
    }).html;
    expect(categorized).toContain('data-config-branch="categorized_points"');
    expect(categorized).not.toContain('data-config-field="style.fill"');
    expect(categorized).toContain('data-config-list="style.categories"');
    expect(categorized).toContain('aria-label="Category 1 title"');
    expect(categorized).toContain(">Add category<");
    expect(categorized).toContain('aria-label="Remove category 1"');
  });

  it("places nested rows inside the rows the band was sized for", () => {
    const { html, surface } = renderRichOperator({ title: "Roads" });
    const style = surface.configFields?.find(({ id }) => id === "style");
    expect(style?.denseRows).toBe(3);
    // The union's frame is its header row plus a 2-row shelf of children.
    expect(html).toMatch(
      /data-config-field="style"[^>]*grid-row:[0-9]+ \/ span 3/,
    );
    expect(html).toMatch(
      /data-config-field="style.fill"[^>]*grid-row:1 \/ span 2;grid-column:1 \/ span 1/,
    );
    expect(html).toMatch(
      /data-config-field="style.stroke_width"[^>]*grid-row:1 \/ span 2;grid-column:2 \/ span 1/,
    );
    // Ten rows of band: nothing in it is clipped by the plate.
    expect(html).toMatch(/data-config-band="true"[^>]*height:250px/);
  });

  it("folds untouched advanced fields behind a toggle, and opens them in place", () => {
    const folded = renderRichOperator({ title: "Roads" });
    expect(folded.html).toMatch(
      /aria-expanded="false"[^>]*data-config-section="advanced"[^>]*data-config-advanced="closed"/,
    );
    // The row names the section and counts what it hides; the state is in
    // `aria-expanded`, not in wording that moves around the card.
    expect(folded.html).toContain(">Advanced<");
    expect(folded.html).toContain(
      'title="2 advanced parameters at their default"',
    );
    expect(folded.html).not.toContain('data-config-field="min_zoom"');
    expect(folded.html).not.toContain("data-config-advanced-group");

    const opened = renderRichOperator(
      { title: "Roads" },
      { configSections: { node: { advanced: true } } },
    );
    expect(opened.html).toMatch(
      /aria-expanded="true"[^>]*data-config-section="advanced"[^>]*data-config-advanced="open"/,
    );
    expect(opened.html).toContain(">Advanced<");
    expect(opened.html).not.toContain(">Hide advanced<");
    // The disclosure keeps the head of its group: the tray of advanced fields
    // starts on the row straight below it, and covers exactly its own rows.
    expect(opened.html).toMatch(
      /data-config-field=":advanced"[^>]*grid-row:10 \/ span 1/,
    );
    expect(opened.html).toMatch(
      /data-config-advanced-group="advanced"[^>]*grid-row:11 \/ span 2/,
    );
    const band = opened.html.slice(opened.html.indexOf("data-config-band"));
    expect(band.indexOf('data-config-field="min_zoom"')).toBeGreaterThan(
      band.indexOf('data-config-field=":advanced"'),
    );
    // Two more shelves, counted into the plate: nothing is clipped at the bottom.
    expect(opened.html).toMatch(/data-config-band="true"[^>]*height:300px/);
    expect(opened.card.heightCells).toBe(folded.card.heightCells + 2);
  });

  it("keeps an advanced field the person changed under the closed toggle", () => {
    const { html } = renderRichOperator({ title: "Roads", min_zoom: 6 });
    const band = html.slice(html.indexOf("data-config-band"));
    expect(band).toContain('aria-expanded="false"');
    expect(band).toContain('title="1 advanced parameter at their default"');
    // Visible without opening, framed as part of the section it belongs to.
    expect(band.indexOf('data-config-field="min_zoom"')).toBeGreaterThan(
      band.indexOf('data-config-field=":advanced"'),
    );
    expect(band).toContain('data-config-advanced-group="advanced"');
    expect(band).not.toContain('data-config-field="max_zoom"');
  });

  it("puts the API key behind a header key button instead of in the band", () => {
    const { html } = renderRichOperator(
      { base_url: "https://api.example.test" },
      {},
      askModelSpec,
    );
    expect(html).toContain('data-card-credentials="true"');
    expect(html).toContain(
      'aria-label="Credentials for Ask a model: needs attention"',
    );
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('data-config-field="api_key"');
  });

  it("shows no key button on a card without secret inputs", () => {
    const { html } = renderRichOperator({ title: "Roads" });
    expect(html).not.toContain("data-card-credentials");
  });
});

const ocrContract = { id: "ocr.document", version: 1 };

function ocrEnginePort(
  name: string,
  direction: Port["direction"],
  title: string,
  features?: readonly string[],
): Port {
  return servicePortFixture({
    name,
    title,
    direction,
    required: true,
    service_contracts: [ocrContract],
    service_features: features ? [{ contract: ocrContract, features }] : [],
  });
}

function ocrProvider(
  id: string,
  title: string,
  features: readonly string[],
  extras: Partial<NodeSpec> = {},
): NodeSpec {
  return nodeSpecFixture({
    operator_id: id,
    title,
    description: `${title} reads a page.`,
    plugin_slug: "ocr",
    outputs: [ocrEnginePort("engine", "output", title, features)],
    ...extras,
  });
}

const documentOcrSpec = nodeSpecFixture({
  operator_id: "ocr.read_document",
  title: "Document OCR",
  plugin_slug: "ocr",
  inputs: [ocrEnginePort("engine", "input", "OCR engine")],
  outputs: [
    artifactPortFixture({
      name: "blocks",
      title: "Text blocks",
      direction: "output",
      required: false,
      requires_service_feature: { input_port: "engine", feature: "blocks" },
    }),
    artifactPortFixture({
      name: "boxes",
      title: "Boxes on the page",
      direction: "output",
      required: false,
      requires_service_feature: { input_port: "engine", feature: "regions" },
    }),
  ],
});

const mistralOcrSpec = ocrProvider("mistral.ocr", "Mistral OCR", [
  "blocks",
  "regions",
]);
const reductoOcrSpec = ocrProvider("reducto.ocr", "Reducto", ["blocks"]);
const hiddenOcrSpec = ocrProvider(
  "hidden.ocr",
  "Hidden OCR",
  ["blocks", "regions"],
  { catalog_visible: false },
);
const drawBoxesSpec = nodeSpecFixture({
  operator_id: "test.draw_boxes",
  title: "Draw boxes",
  plugin_slug: "ocr",
  inputs: [
    artifactPortFixture({
      name: "regions",
      title: "Boxes",
      direction: "input",
      required: true,
    }),
  ],
});

function ocrRegistry(nodes: readonly NodeSpec[]): NodeRegistry {
  return {
    areas: [],
    tasks: [],
    packs: [],
    plugins: [
      {
        slug: "ocr",
        title: "OCR",
        origin: "builtin",
        entry_kind: "plugin",
      },
    ],
    artifact_types: [],
    artifact_conversions: [],
    nodes: [...nodes],
  };
}

function ocrEdge(
  id: string,
  fromNode: string,
  fromPort: string,
  toNode: string,
  toPort: string,
) {
  return {
    id,
    from_node: fromNode,
    from_port: fromPort,
    to_node: toNode,
    to_port: toPort,
    collection_mode: "direct" as const,
    conversion_path: [],
    enabled: true,
  };
}

function ocrScene(
  specs: readonly NodeSpec[],
  edges: ReturnType<typeof ocrEdge>[] = [],
  engineSettingsHref?: string,
) {
  return buildOperatorCardsAndSurfaces(
    fixtureDocument(
      specs.map((spec) => fixtureNode(spec.operator_id, spec)),
      edges,
    ),
    ocrRegistry(specs),
    engineSettingsHref ? { engineSettingsHref } : undefined,
  );
}

function operatorOf(
  built: ReturnType<typeof buildOperatorCardsAndSurfaces>,
  id: string,
) {
  const card = built.cards.find((candidate) => candidate.id === id);
  const surface = built.surfaces.get(id);
  if (!card || surface?.kind !== "operator") {
    throw new Error(`missing operator card ${id}`);
  }
  return { card, surface };
}

function paintOperator(
  card: CellCardModel,
  surface: OperatorCardSurfaceData,
  extra: Partial<ComponentProps<typeof CellOperatorCard>> = {},
) {
  return renderToStaticMarkup(
    <CellOperatorCard
      card={card}
      surface={surface}
      selected={false}
      dragging={false}
      onRun={() => {}}
      {...extra}
    />,
  );
}

describe("engine picker and pre-run output dimming", () => {
  it("offers a pick control when a workspace engine can fill the port", () => {
    const built = ocrScene(
      [documentOcrSpec, mistralOcrSpec],
      [],
      "/workspaces/demo/projects?settings=packs",
    );
    const { card, surface } = operatorOf(built, "ocr.read_document");
    expect(surface.servicePortPrompts?.engine).toEqual({
      mode: "pick",
      label: "Pick OCR engine",
    });
    const withHandler = paintOperator(card, surface, {
      onPickServiceEngine: () => {},
    });
    expect(withHandler).toContain('data-pick-engine="engine"');
    expect(withHandler).toContain('aria-label="Pick OCR engine"');
    expect(withHandler).toMatch(
      /<button[^>]*data-pick-engine="engine"[^>]*>[^]*?OCR engine[^]*?data-port-required="engine"[^]*?<\/button>/,
    );
    const open = paintOperator(card, surface, {
      onPickServiceEngine: () => {},
      openServicePortId: "engine",
    });
    expect(open).toContain('aria-expanded="true"');
    expect(withHandler).not.toContain('data-port-tab="engine"');
    expect(withHandler).toContain('data-port-required="engine"');
    const withoutHandler = paintOperator(card, surface);
    expect(withoutHandler).not.toContain("data-pick-engine");
    expect(withoutHandler).toContain('data-port-tab="engine"');
    expect(withoutHandler).toContain("OCR engine");
  });

  it("says no engine is enabled, and links owners to tool packs", () => {
    const linked = ocrScene(
      [documentOcrSpec, hiddenOcrSpec],
      [],
      "/workspaces/demo/projects?settings=packs",
    );
    const owner = operatorOf(linked, "ocr.read_document");
    expect(owner.surface.servicePortPrompts?.engine).toEqual({
      mode: "empty",
      label: "No engine enabled",
      title: "No engine enabled in this workspace",
      settingsHref: "/workspaces/demo/projects?settings=packs",
    });
    const ownerHtml = paintOperator(owner.card, owner.surface);
    expect(ownerHtml).toContain('data-service-port-empty="engine"');
    expect(ownerHtml).not.toContain('data-port-tab="engine"');
    expect(ownerHtml).toContain('data-port-required="engine"');
    expect(ownerHtml).toContain("No engine enabled");
    expect(ownerHtml).toContain('title="No engine enabled in this workspace"');
    expect(ownerHtml).toContain(
      'href="/workspaces/demo/projects?settings=packs"',
    );

    const quiet = ocrScene([documentOcrSpec, hiddenOcrSpec]);
    const member = operatorOf(quiet, "ocr.read_document");
    const memberHtml = paintOperator(member.card, member.surface);
    expect(memberHtml).toContain('data-service-port-empty="engine"');
    expect(memberHtml).not.toContain("<a ");
  });

  it("dims an output the connected engine does not produce, before a run", () => {
    const reducto = ocrScene(
      [reductoOcrSpec, documentOcrSpec, drawBoxesSpec],
      [
        ocrEdge("svc", "reducto.ocr", "engine", "ocr.read_document", "engine"),
        ocrEdge(
          "boxes",
          "ocr.read_document",
          "boxes",
          "test.draw_boxes",
          "regions",
        ),
      ],
    );
    const ocr = operatorOf(reducto, "ocr.read_document");
    const boxes = ocr.card.ports.find((port) => port.id === "boxes");
    const blocks = ocr.card.ports.find((port) => port.id === "blocks");
    expect(boxes?.mutedCaption).toBe("Not produced by Reducto");
    expect(blocks?.mutedCaption).toBeUndefined();
    expect(ocr.surface.servicePortPrompts).toBeUndefined();
    const ocrHtml = paintOperator(ocr.card, ocr.surface);
    expect(ocrHtml).toContain('data-port-muted="true"');
    expect(ocrHtml).toContain('data-port-caption="Not produced by Reducto"');
    expect(ocrHtml).toContain(') · Not produced by Reducto"');

    const draw = operatorOf(reducto, "test.draw_boxes");
    expect(
      draw.card.ports.find((port) => port.id === "regions")?.mutedCaption,
    ).toBe("Boxes are not produced by Reducto");

    const mistral = ocrScene(
      [mistralOcrSpec, documentOcrSpec],
      [ocrEdge("svc", "mistral.ocr", "engine", "ocr.read_document", "engine")],
    );
    const restored = operatorOf(mistral, "ocr.read_document");
    expect(
      restored.card.ports.find((port) => port.id === "boxes")?.mutedCaption,
    ).toBeUndefined();
    expect(paintOperator(restored.card, restored.surface)).not.toContain(
      "data-port-muted",
    );

    const unplugged = ocrScene([reductoOcrSpec, documentOcrSpec]);
    const open = operatorOf(unplugged, "ocr.read_document");
    expect(
      open.card.ports.find((port) => port.id === "boxes")?.mutedCaption,
    ).toBeUndefined();
    expect(open.surface.servicePortPrompts?.engine?.mode).toBe("pick");
  });

  it("dims exclusive sibling inputs and input-gated outputs until their lane is connected", () => {
    const transliterateSpec = nodeSpecFixture({
      operator_id: "text.transliterate_cyrillic",
      title: "Transliterate Cyrillic",
      plugin_slug: "ocr",
      inputs: [
        artifactPortFixture({
          name: "text",
          title: "Text",
          direction: "input",
          required: false,
          exclusive_group: "source",
        }),
        artifactPortFixture({
          name: "recognized",
          title: "Recognized text",
          direction: "input",
          required: false,
          exclusive_group: "source",
        }),
      ],
      outputs: [
        artifactPortFixture({
          name: "text",
          title: "Latin text",
          direction: "output",
          required: false,
          requires_input: "text",
        }),
        artifactPortFixture({
          name: "recognized",
          title: "Latin detections",
          direction: "output",
          required: false,
          requires_input: "recognized",
        }),
      ],
    });
    const sourceSpec = nodeSpecFixture({
      operator_id: "test.source",
      title: "Source",
      plugin_slug: "ocr",
      outputs: [
        artifactPortFixture({
          name: "out",
          title: "Markdown",
          direction: "output",
        }),
      ],
    });

    const idle = ocrScene([sourceSpec, transliterateSpec]);
    const idleCard = operatorOf(idle, "text.transliterate_cyrillic");
    expect(
      idleCard.card.ports.find(
        (port) => port.direction === "output" && port.id === "text",
      )?.mutedCaption,
    ).toBe("Connect Text");
    expect(
      idleCard.card.ports.find(
        (port) => port.direction === "output" && port.id === "recognized",
      )?.mutedCaption,
    ).toBe("Connect Recognized text");

    const wired = ocrScene(
      [sourceSpec, transliterateSpec],
      [
        ocrEdge(
          "e1",
          "test.source",
          "out",
          "text.transliterate_cyrillic",
          "text",
        ),
      ],
    );
    const wiredCard = operatorOf(wired, "text.transliterate_cyrillic");
    expect(
      wiredCard.card.ports.find(
        (port) => port.direction === "output" && port.id === "text",
      )?.mutedCaption,
    ).toBeUndefined();
    expect(
      wiredCard.card.ports.find(
        (port) => port.direction === "output" && port.id === "recognized",
      )?.mutedCaption,
    ).toBe("Connect Recognized text");
    expect(
      wiredCard.card.ports.find(
        (port) => port.direction === "input" && port.id === "recognized",
      )?.mutedCaption,
    ).toBe("Using Text");
    const html = paintOperator(wiredCard.card, wiredCard.surface);
    expect(html).toContain('data-port-caption="Using Text"');
    expect(html).toContain('data-port-caption="Connect Recognized text"');
  });

  it("marks the auto-managed Decisions port on table.apply_decisions cards", () => {
    const decisionSpec: NodeSpec = nodeSpecFixture({
      operator_id: "table.apply_decisions",
      title: "Review decisions",
      description: "Apply keyed human decisions onto source rows.",
      config_schema: { type: "object", properties: {} },
      inputs: [
        artifactPortFixture({
          name: "items",
          title: "Items",
          direction: "input",
          required: true,
          artifact_type: { id: "table.data", schema_version: 1 },
        }),
        artifactPortFixture({
          name: "decisions",
          title: "Decisions",
          direction: "input",
          required: false,
          artifact_type: { id: "table.data", schema_version: 1 },
        }),
      ],
      outputs: [
        artifactPortFixture({
          name: "resolved",
          title: "Resolved table",
          direction: "output",
          required: true,
          artifact_type: { id: "table.data", schema_version: 1 },
        }),
      ],
    });
    const registry: NodeRegistry = {
      areas: [],
      artifact_conversions: [],
      artifact_types: [],
      nodes: [decisionSpec],
      packs: [],
      plugins: [],
      tasks: [],
    };
    const baseNode = fixtureNode("review-1", decisionSpec, {});
    const unconnected = buildOperatorCardsAndSurfaces(
      {
        name: "Test",
        nodes: [baseNode],
        edges: [],
        origins: [],
        agents: [],
      },
      registry,
    );
    const unconnectedPort = unconnected.cards[0]?.ports.find(
      (port) => port.direction === "input" && port.id === "decisions",
    );
    expect(unconnectedPort?.helperCaption).toBe("auto");
    expect(unconnectedPort?.helperTitle).toBe("Auto-created on first save");
    const unconnectedSurface = unconnected.surfaces.get("review-1");
    if (!unconnected.cards[0] || unconnectedSurface?.kind !== "operator") {
      throw new Error("expected operator card");
    }
    expect(paintOperator(unconnected.cards[0], unconnectedSurface)).toContain(
      'data-port-helper="auto"',
    );

    const saved = buildOperatorCardsAndSurfaces(
      {
        name: "Test",
        nodes: [baseNode],
        edges: [],
        origins: [
          {
            id: "origin-dec",
            to_node: "review-1",
            to_port: "decisions",
            to_plug: null,
            value: {
              artifact_id: "dec-1",
              artifact_type: "table.data",
              schema_version: 1,
            },
            source_card_ids: null,
            collection_mode: "direct",
            conversion_path: [],
          },
        ],
        agents: [],
      },
      registry,
    );
    const savedPort = saved.cards[0]?.ports.find(
      (port) => port.direction === "input" && port.id === "decisions",
    );
    expect(savedPort?.helperCaption).toBe("saved");
    expect(savedPort?.helperTitle).toBe("Auto-managed in Review");
  });
});
