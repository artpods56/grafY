"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";
import {
  fieldDisplayTitle,
  visibleSchemaFields,
  type SchemaField,
} from "./config-schema";
import { portMarkStyle } from "./handle-style";
import { artifactTypeColor } from "./nodes.css";
import {
  portArtifactType,
  portHasInstancePlugs,
  portIsService,
} from "../authoring/types";

export function portKey(port: Port): string {
  return `${port.direction}:${port.name}`;
}

export function artifactTitleFor(registry: NodeRegistry, port: Port): string {
  if (portIsService(port)) {
    const contracts = port.service_contracts ?? [];
    if (!contracts.length) return "Service";
    return contracts
      .map((key) => {
        const match = registry.service_contracts?.find(
          (contract) =>
            contract.id === key.id && contract.version === key.version,
        );
        return match?.title ?? `${key.id}@${key.version}`;
      })
      .join(", ");
  }
  const artifactType = portArtifactType(port);
  if (!artifactType) return "Any artifact";
  return (
    registry.artifact_types.find(
      (artifact) =>
        artifact.key.id === artifactType.id &&
        artifact.key.schema_version === artifactType.schema_version,
    )?.title ?? artifactType.id
  );
}

export function fieldTypeLabel(field: SchemaField): string {
  switch (field.type) {
    case "number-tuple":
      return `${field.items.length}-number tuple`;
    case "string-list":
      return "text list";
    case "primitive-list":
      return "value list";
    case "object":
      return "settings group";
    case "discriminated-union":
      return "mode";
    case "object-list":
      return "item list";
  }
  if (field.widget === "color") return "color";
  if (field.widget === "slider") return "range";
  if (field.widget === "switch") return "toggle";
  if (field.enumValues?.length) return "choice";
  if (field.format === "textarea" || field.widget === "textarea") {
    return "multiline text";
  }
  return field.type;
}

/** Type text for the folded preview. Raw schema primitives stay in the details. */
function previewFieldType(field: SchemaField): string | null {
  const label = fieldTypeLabel(field);
  if (label === "string" || label === "boolean" || label === "integer") {
    return null;
  }
  return label;
}

/**
 * Preview geometry shared by the plate and the canvas-ghost wire.
 * The ghost's socket is positioned with {@link catalogPreviewSocketCenter},
 * and these are the same numbers the rail uses, so the hole and the wire
 * meet.
 */
export const CATALOG_PREVIEW_WIDTH = 300;
/** The name row above the plate. */
export const CATALOG_PREVIEW_HEADER_HEIGHT = 24;
/** The plate's border. The socket centre is measured from the outer edge. */
export const CATALOG_PREVIEW_PLATE_BORDER = 1;
/** Padding inside the plate before the first port row. */
export const CATALOG_PREVIEW_RAIL_PADDING = 2;
/** One port row. */
export const CATALOG_PREVIEW_ROW_HEIGHT = 36;
/**
 * Socket centre, in from the plate's outer edge. The same inset as a punched
 * port on a canvas card.
 */
export const CATALOG_PREVIEW_SOCKET_INSET = 22;
/** Clear of that well, so the pill sits beside the hole. */
export const CATALOG_PREVIEW_LABEL_INSET = 36;

export type CatalogPreviewVariant = "inspector" | "canvas-ghost";

/**
 * The preview is a node as it sits on the canvas: its name above the plate
 * and port names inside the plate's edges. The inspector draws each port's
 * ring out on a stem. The canvas ghost draws the card's inside-plate socket
 * instead, passed in so this slice does not import the canvas.
 */
const s = stylex.create({
  previewNode: {
    position: "relative",
    display: "grid",
    width: CATALOG_PREVIEW_WIDTH,
    flexShrink: 0,
    overflow: "visible",
    color: tokens.colorText,
  },
  previewHeader: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    height: CATALOG_PREVIEW_HEADER_HEIGHT,
    paddingInline: "2px",
  },
  previewTitle: {
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    letterSpacing: "-0.01em",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  previewPlate: {
    position: "relative",
    overflow: "visible",
    borderWidth: CATALOG_PREVIEW_PLATE_BORDER,
    borderStyle: "solid",
    borderColor: tokens.colorBorderStrong,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorChrome,
    boxShadow: tokens.shadowNodeActive,
  },
  previewRail: {
    display: "grid",
    paddingBlock: CATALOG_PREVIEW_RAIL_PADDING,
  },
  previewRailRow: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
    alignItems: "stretch",
    height: CATALOG_PREVIEW_ROW_HEIGHT,
  },
  previewPortSlot: {
    position: "relative",
    minWidth: 0,
    display: "flex",
    alignItems: "center",
  },
  previewPortSlotOut: {
    justifyContent: "flex-end",
  },
  previewPortSlotGhostIn: {
    paddingLeft: CATALOG_PREVIEW_LABEL_INSET,
  },
  previewPortSlotGhostOut: {
    paddingRight: CATALOG_PREVIEW_LABEL_INSET,
  },
  previewTab: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    maxWidth: "calc(100% - 8px)",
    height: "22px",
    paddingInline: "10px 8px",
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: "transparent",
    color: tokens.colorMuted,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
  },
  previewTabButton: {
    cursor: "pointer",
    backgroundColor: { default: "transparent", ":hover": tokens.colorHover },
    color: { default: tokens.colorMuted, ":hover": tokens.colorText },
    outlineColor: tokens.colorAccent,
    outlineStyle: "solid",
    outlineOffset: "2px",
    outlineWidth: { default: 0, ":focus-visible": "2px" },
  },
  previewTabSelected: {
    backgroundColor: tokens.colorAccentSoft,
    color: tokens.colorText,
  },
  // Flush with the plate's edge: square on the side the port comes out of.
  previewTabIn: { borderRadius: "0 4px 4px 0" },
  previewTabOut: {
    flexDirection: "row-reverse",
    paddingInline: "8px 10px",
    borderRadius: "4px 0 0 4px",
  },
  // The collapsed canvas card's pill: a hole in the plate, the name beside it.
  previewTabGhost: {
    height: "18px",
    paddingInline: "7px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorHover,
    color: tokens.colorText,
  },
  previewSocket: {
    position: "absolute",
    zIndex: 1,
    transform: "translate(-50%, -50%)",
    pointerEvents: "none",
  },
  previewTabLabel: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  previewTabShape: {
    flexShrink: 0,
    color: tokens.colorSubtle,
  },
  // The row sits inside the plate's 1px border: the ring's centre is 23px
  // outside the plate, its stem runs back to the plate's edge.
  previewStem: {
    position: "absolute",
    top: "50%",
    width: "23px",
    height: "1px",
    marginTop: "-0.5px",
    opacity: 0.5,
    pointerEvents: "none",
  },
  previewStemIn: { left: "-24px" },
  previewStemOut: { right: "-24px" },
  previewHandle: {
    position: "absolute",
    top: "50%",
    width: "10px",
    height: "10px",
    marginTop: "-5px",
    boxSizing: "border-box",
    borderWidth: 2,
    borderStyle: "solid",
    borderRadius: "9999px",
    backgroundColor: tokens.colorSurface,
    pointerEvents: "none",
  },
  previewHandleIn: {
    left: "-29px",
  },
  previewHandleOut: {
    right: "-29px",
  },
  previewEmptyPort: {
    paddingInline: "12px",
    color: tokens.colorSubtle,
    fontSize: "10px",
    fontWeight: 700,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
  },
  previewBody: {
    display: "grid",
    gap: "6px",
    padding: "6px 14px 14px",
  },
  previewField: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "10px",
    minHeight: "22px",
    padding: "5px 8px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: "5px",
    backgroundColor: tokens.colorSurfaceMuted,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
  },
  previewFieldMeta: {
    flexShrink: 0,
    color: tokens.colorSubtle,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: "9px",
  },
  previewBodyEmpty: {
    minHeight: "18px",
  },
});

function catalogPreviewPortIndex(
  ports: readonly { name: string }[],
  portName: string | undefined,
): number {
  if (!portName) return 0;
  const index = ports.findIndex((port) => port.name === portName);
  return index < 0 ? 0 : index;
}

/** Centre of the inside-plate socket for port row `index`, in preview coordinates. */
export function catalogPreviewSocketCenter(
  index: number,
  side: "input" | "output",
): { x: number; y: number } {
  return {
    x:
      side === "input"
        ? CATALOG_PREVIEW_SOCKET_INSET
        : CATALOG_PREVIEW_WIDTH - CATALOG_PREVIEW_SOCKET_INSET,
    y:
      CATALOG_PREVIEW_HEADER_HEIGHT +
      CATALOG_PREVIEW_PLATE_BORDER +
      CATALOG_PREVIEW_RAIL_PADDING +
      index * CATALOG_PREVIEW_ROW_HEIGHT +
      CATALOG_PREVIEW_ROW_HEIGHT / 2,
  };
}

export function catalogPreviewInputHandleOffset(
  spec: NodeSpec,
  portName: string | undefined,
): { x: number; y: number } {
  return catalogPreviewSocketCenter(
    catalogPreviewPortIndex(spec.inputs, portName),
    "input",
  );
}

export function catalogPreviewOutputHandleOffset(
  spec: NodeSpec,
  portName: string | undefined,
): { x: number; y: number } {
  return catalogPreviewSocketCenter(
    catalogPreviewPortIndex(spec.outputs, portName),
    "output",
  );
}

interface CatalogNodePreviewProps {
  spec: NodeSpec;
  registry: NodeRegistry;
  fields: readonly SchemaField[];
  selectedPortKey?: string | null;
  onSelectPort?: (port: Port) => void;
  /** Inspector keeps the stem and ring. The canvas ghost uses inside-plate sockets. */
  variant?: CatalogPreviewVariant;
  /**
   * Draws the ghost's socket. Supplied by the canvas so this module does not
   * import it. Ignored in the inspector.
   */
  renderPortSocket?: (port: Port, accent: string) => React.ReactNode;
}

function PreviewPort({
  port,
  direction,
  registry,
  emptyLabel,
  selected,
  onSelect,
  variant,
}: {
  port: Port | undefined;
  direction: "input" | "output";
  registry: NodeRegistry;
  emptyLabel: string | null;
  selected: boolean;
  onSelect?: (port: Port) => void;
  variant: CatalogPreviewVariant;
}) {
  const output = direction === "output";
  const ghost = variant === "canvas-ghost";
  if (!port) {
    return (
      <div
        {...stylex.props(
          s.previewPortSlot,
          output ? s.previewPortSlotOut : null,
          ghost &&
            (output ? s.previewPortSlotGhostOut : s.previewPortSlotGhostIn),
        )}
      >
        {emptyLabel ? (
          <span {...stylex.props(s.previewEmptyPort)}>{emptyLabel}</span>
        ) : null}
      </div>
    );
  }

  const artifactType = portArtifactType(port);
  const color = artifactType
    ? artifactTypeColor(artifactType.id, tokens.colorAccent)
    : tokens.colorAccent;
  const multiple = port.shape === "many" || portHasInstancePlugs(port);
  const title = `${artifactTitleFor(registry, port)} · ${multiple ? "sequence" : "single value"}`;
  const tab = (
    <>
      <span {...stylex.props(s.previewTabLabel)}>
        {port.title ?? port.name}
      </span>
      {port.direction === "input" && port.required ? (
        <span {...stylex.props(s.previewTabShape)}>*</span>
      ) : null}
      {port.shape === "many" ? (
        <span {...stylex.props(s.previewTabShape)}>· many</span>
      ) : null}
    </>
  );
  const tabStyle = ghost
    ? [s.previewTab, s.previewTabGhost, selected ? s.previewTabSelected : null]
    : [
        s.previewTab,
        output ? s.previewTabOut : s.previewTabIn,
        selected ? s.previewTabSelected : null,
      ];

  return (
    <div
      title={title}
      {...stylex.props(
        s.previewPortSlot,
        output ? s.previewPortSlotOut : null,
        ghost &&
          (output ? s.previewPortSlotGhostOut : s.previewPortSlotGhostIn),
      )}
    >
      {onSelect && !ghost ? (
        <Button
          variant="ghost"
          size="xs"
          pressed={selected}
          aria-label={`Show nodes that work with ${port.title ?? port.name}`}
          xstyle={[...tabStyle, s.previewTabButton]}
          onClick={() => onSelect(port)}
        >
          {tab}
        </Button>
      ) : (
        <span {...stylex.props(...tabStyle)}>{tab}</span>
      )}
      {ghost ? null : (
        <>
          <span
            aria-hidden="true"
            {...stylex.props(
              s.previewStem,
              output ? s.previewStemOut : s.previewStemIn,
            )}
            style={{ backgroundColor: color }}
          />
          <span
            aria-hidden="true"
            {...stylex.props(
              s.previewHandle,
              output ? s.previewHandleOut : s.previewHandleIn,
            )}
            style={portMarkStyle(color, multiple)}
          />
        </>
      )}
    </div>
  );
}

function portAccent(port: Port): string {
  const artifactType = portArtifactType(port);
  return artifactType
    ? artifactTypeColor(artifactType.id, tokens.colorAccent)
    : tokens.colorAccent;
}

export function CatalogNodePreview({
  spec,
  registry,
  fields,
  selectedPortKey,
  onSelectPort,
  variant = "inspector",
  renderPortSocket,
}: CatalogNodePreviewProps) {
  const ghost = variant === "canvas-ghost";
  // What a fresh card shows: defaults decide conditional fields, and advanced
  // ones wait behind the card's options toggle. The canvas ghost is only the
  // plate and its ports.
  const visibleFields = ghost
    ? []
    : visibleSchemaFields(
        fields.filter((field) => !field.advanced),
        { config: {} },
      ).slice(0, 4);
  const rowCount = Math.max(spec.inputs.length, spec.outputs.length, 1);
  const inputCountLabel = `${spec.inputs.length} ${spec.inputs.length === 1 ? "input" : "inputs"}`;
  const outputCountLabel = `${spec.outputs.length} ${spec.outputs.length === 1 ? "output" : "outputs"}`;
  const sockets = ghost ? [...spec.inputs, ...spec.outputs] : [];

  return (
    <article
      aria-label={`${spec.title}: ${inputCountLabel}, ${outputCountLabel}`}
      data-preview-variant={variant}
      {...stylex.props(s.previewNode)}
    >
      <header {...stylex.props(s.previewHeader)}>
        <span {...stylex.props(s.previewTitle)}>{spec.title}</span>
      </header>
      <div {...stylex.props(s.previewPlate)}>
        <div {...stylex.props(s.previewRail)}>
          {Array.from({ length: rowCount }, (_, index) => (
            <div
              key={`preview-rail-${index}`}
              {...stylex.props(s.previewRailRow)}
            >
              <PreviewPort
                port={spec.inputs[index]}
                direction="input"
                registry={registry}
                variant={variant}
                selected={Boolean(
                  spec.inputs[index] &&
                  selectedPortKey === portKey(spec.inputs[index]!),
                )}
                onSelect={onSelectPort}
                emptyLabel={
                  ghost || index !== 0 || spec.inputs.length > 0
                    ? null
                    : "Start"
                }
              />
              <PreviewPort
                port={spec.outputs[index]}
                direction="output"
                registry={registry}
                variant={variant}
                selected={Boolean(
                  spec.outputs[index] &&
                  selectedPortKey === portKey(spec.outputs[index]!),
                )}
                onSelect={onSelectPort}
                emptyLabel={
                  ghost || index !== 0 || spec.outputs.length > 0 ? null : "End"
                }
              />
            </div>
          ))}
        </div>
        {visibleFields.length ? (
          <div {...stylex.props(s.previewBody)}>
            {visibleFields.map((field) => {
              const typeLabel = previewFieldType(field);
              return (
                <div key={field.name} {...stylex.props(s.previewField)}>
                  <span>{fieldDisplayTitle(field)}</span>
                  {typeLabel ? (
                    <span {...stylex.props(s.previewFieldMeta)}>
                      {typeLabel}
                    </span>
                  ) : null}
                </div>
              );
            })}
            {fields.length > visibleFields.length ? (
              <div {...stylex.props(s.previewField)}>
                <span>+{fields.length - visibleFields.length} more</span>
              </div>
            ) : null}
          </div>
        ) : ghost ? null : (
          <div {...stylex.props(s.previewBodyEmpty)} />
        )}
      </div>
      {sockets.map((port) => {
        const offset =
          port.direction === "output"
            ? catalogPreviewOutputHandleOffset(spec, port.name)
            : catalogPreviewInputHandleOffset(spec, port.name);
        return (
          <span
            key={portKey(port)}
            data-preview-socket={port.name}
            data-preview-socket-side={port.direction}
            aria-hidden="true"
            {...stylex.props(s.previewSocket)}
            style={{ left: offset.x, top: offset.y }}
          >
            {renderPortSocket?.(port, portAccent(port))}
          </span>
        );
      })}
    </article>
  );
}
