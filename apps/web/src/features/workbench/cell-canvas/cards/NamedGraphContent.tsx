"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ChevronDown,
  ChevronRight,
  Focus,
  Link2,
  Palette,
  Play,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { ColorWell } from "@/components/ui/color-field";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@/components/ui/menu";
import { artifactTypeColor } from "@/features/workbench/config-ui/nodes.css";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { zoomInk } from "@/lib/stylex/zoom-ink";

import {
  ANNOTATION_PALETTE,
  annotationHexFromToken,
} from "../annotation-palette";
import { annotationColorVars } from "../cell-card-geometry";
import type { AnnotationColorValue } from "../cell-contracts";
import {
  cardPlateFill,
  cellCornerRadius,
  RECESSED_OUTER_RADIUS,
} from "../cell-glass-stage";
import {
  CELL_SIZE,
  cellPortKey,
  PUNCH_OUTER_RADIUS,
  PUNCHED_PORT_INSET,
  punchedPortCardCentre,
  type CellPort,
} from "../cell-model";
import type { NamedGraphPresentation } from "../named-graph-presentation";
import { PunchedPortSocket } from "../punched-port";
import { CellOutputPreview } from "./CellOutputPreview";
import {
  punchedHoleMask,
  stopCardDrag,
  styled,
  type CellCardBaseProps,
} from "./CellOperatorCard";

interface Props extends Pick<
  CellCardBaseProps,
  | "card"
  | "selected"
  | "hovered"
  | "corners"
  | "well"
  | "material"
  | "pipe"
  | "cardFill"
> {
  graph: NamedGraphPresentation;
  name: string;
  color: AnnotationColorValue;
  editor: React.ReactNode;
  onColorChange?: (id: string, color: string) => void;
}

function stop(event: React.SyntheticEvent) {
  event.stopPropagation();
}

const actionEvents = {
  onPointerDown: stopCardDrag,
  onClick: stop,
  onDoubleClick: stop,
  onKeyDown: stop,
  onKeyPress: stop,
  onKeyUp: stop,
};

function GraphColourMenu({
  name,
  color,
  onChange,
}: Pick<Props, "name" | "color"> & { onChange: (hex: string) => void }) {
  const well = React.useRef<HTMLInputElement>(null);
  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <IconButton
              size="xs"
              data-graph-action="colour"
              label={`Change colour of ${name}`}
            />
          }
        >
          <Palette size={13} aria-hidden="true" />
        </MenuTrigger>
        <MenuContent align="end">
          <MenuRadioGroup
            value={annotationHexFromToken(color)}
            onValueChange={onChange}
          >
            {ANNOTATION_PALETTE.map(([token, hex]) => (
              <MenuRadioItem
                key={token}
                value={hex}
                data-annotation-swatch={token}
                icon={
                  <span
                    {...styled(
                      { backgroundColor: annotationColorVars(token).text },
                      s.sample,
                    )}
                  />
                }
              >
                {token.charAt(0).toUpperCase() + token.slice(1)}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          <MenuItem onClick={() => well.current?.click()}>
            Custom colour…
          </MenuItem>
        </MenuContent>
      </Menu>
      {/* The native picker must outlive the menu it was opened from. */}
      <span hidden>
        <ColorWell
          ref={well}
          size="dense"
          label="Custom colour"
          value={annotationHexFromToken(color)}
          onChange={onChange}
        />
      </span>
    </>
  );
}

function GraphHeader({
  card,
  graph,
  name,
  editor,
  color,
  onColorChange,
  hovered,
  selected,
}: Props) {
  const compact = card.widthCells * CELL_SIZE < 315;
  const showActions =
    graph.collapsed || graph.active || graph.isolated || selected || hovered;
  const isolate = graph.isolated ? "Exit isolation" : "Isolate";
  const Toggle = graph.collapsed ? ChevronRight : ChevronDown;
  return (
    <div {...stylex.props(s.header, compact && s.compactHeader)}>
      <span {...actionEvents} {...stylex.props(s.toggle, zoomInk.mark)}>
        <IconButton
          data-graph-action="collapse"
          size="xs"
          label={`${graph.collapsed ? "Expand" : "Collapse"} ${name}`}
          aria-expanded={!graph.collapsed}
          onClick={graph.onToggleCollapsed}
        >
          <Toggle size={15} aria-hidden="true" />
        </IconButton>
      </span>
      <div
        data-annotation-label="true"
        title={name}
        {...stylex.props(s.name, !editor && zoomInk.title)}
      >
        {editor ?? name}
      </div>
      {!editor ? (
        <div
          {...actionEvents}
          role="group"
          aria-label={`Actions for ${name}`}
          {...stylex.props(
            s.actions,
            compact && s.compactActions,
            zoomInk.micro,
            !showActions && s.quiet,
          )}
        >
          <Button
            data-graph-action="run"
            size="xs"
            variant="ghost"
            xstyle={s.action}
            aria-label={`Run ${name}`}
            title={compact ? `Run ${name}` : undefined}
            disabled={!graph.canRun}
            onClick={graph.onRun}
          >
            <Play size={12} aria-hidden="true" />
            {!compact && "Run"}
          </Button>
          <Button
            data-graph-action="isolate"
            size="xs"
            variant="ghost"
            xstyle={s.action}
            aria-label={
              graph.isolated ? `Exit isolation for ${name}` : `Isolate ${name}`
            }
            title={isolate}
            onClick={graph.onToggleIsolate}
          >
            <Focus size={13} aria-hidden="true" />
            {!compact && isolate}
          </Button>
          <IconButton
            data-graph-action="copy"
            size="xs"
            label={`Copy link to ${name}`}
            disabled={!graph.canCopyLink}
            onClick={graph.onCopyLink}
          >
            <Link2 size={13} aria-hidden="true" />
          </IconButton>
          {onColorChange ? (
            <GraphColourMenu
              name={name}
              color={color}
              onChange={(hex) => onColorChange(card.id, hex)}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Boundary ports describe existing wires. They are never drop targets. */
function GraphPort({
  card,
  port,
  material,
  pipe,
  well,
  graph,
}: Pick<Props, "card" | "material" | "pipe" | "well" | "graph"> & {
  port: CellPort;
}) {
  const input = port.direction === "input";
  const type = graph.portTypeLabel(port);
  const label = `${input ? "Input" : "Output"} · ${port.name} · ${type}`;
  const color =
    port.kind === "service"
      ? tokens.colorAccent
      : artifactTypeColor(port.artifactTypeId, tokens.colorMuted);
  const punched = well === "punched";
  const inset = punched ? PUNCHED_PORT_INSET + PUNCH_OUTER_RADIUS + 6 : 16;
  const top = port.rowOffset * CELL_SIZE;
  const socket = punched ? punchedPortCardCentre(card, port) : null;
  const stem = CELL_SIZE / 2 - RECESSED_OUTER_RADIUS;
  return (
    <>
      <div
        role="group"
        data-graph-port={port.id}
        data-port-direction={port.direction}
        aria-label={label}
        title={`${label} (${port.artifactTypeId})`}
        {...styled(
          {
            top,
            height: CELL_SIZE,
            [input ? "left" : "right"]: inset,
            width: `calc(50% - ${inset + 5}px)`,
          },
          s.port,
          !input && s.output,
          zoomInk.micro,
        )}
      >
        <span {...stylex.props(s.truncate)}>{port.name}</span>
        <span {...stylex.props(s.truncate, s.type)}>{type}</span>
      </div>
      {socket ? (
        <span {...styled({ left: socket.x, top: socket.y }, s.socket)}>
          <PunchedPortSocket
            side={input ? "left" : "right"}
            color={color}
            sequence={port.shape === "many"}
            connected
            hot={false}
            material={material}
            pipe={pipe}
          />
        </span>
      ) : (
        // In the gutter the stage owns the whole well up to its lip.
        <span
          aria-hidden="true"
          data-port-stem={port.id}
          {...styled(
            {
              [input ? "left" : "right"]: -stem,
              top: top + CELL_SIZE / 2 - 0.5,
              width: stem,
              backgroundColor: color,
            },
            s.stem,
          )}
        />
      )}
    </>
  );
}

function CapsuleSummary({ graph, card, material, pipe, well }: Props) {
  const { completed, steps, failed, working, result, resultOutput } =
    graph.summary;
  return (
    <>
      <div
        role="status"
        data-graph-progress="true"
        {...stylex.props(s.status, zoomInk.micro)}
      >
        {steps
          ? `${completed} of ${steps} ${steps === 1 ? "step" : "steps"} complete`
          : "No steps"}
        {working > 0 && <span>{working} running</span>}
        {failed > 0 && <span {...stylex.props(s.failed)}>{failed} failed</span>}
      </div>
      {card.ports.map((port) => (
        <GraphPort
          key={cellPortKey(port.direction, port.id)}
          card={card}
          graph={graph}
          port={port}
          material={material}
          pipe={pipe}
          well={well}
        />
      ))}
      <div
        {...stylex.props(s.result, s.truncate, zoomInk.micro)}
        data-graph-result="true"
        title={result ?? undefined}
      >
        {result ? (
          <>
            <span {...stylex.props(s.resultLabel)}>Result</span>
            {resultOutput ? (
              <CellOutputPreview
                inline
                output={resultOutput}
                fallback={result}
              />
            ) : (
              result
            )}
          </>
        ) : completed > 0 ? (
          "Expand to inspect results"
        ) : (
          "No results yet"
        )}
      </div>
    </>
  );
}

export function NamedGraphContent(props: Props) {
  const {
    card,
    graph,
    color,
    selected,
    corners = "rounded",
    well,
    material = "frost",
    cardFill,
  } = props;
  const { fill, border } = annotationColorVars(color);
  const active = selected || graph.active || graph.isolated;
  const line = active
    ? border
    : `color-mix(in srgb, ${border} 45%, transparent)`;
  const zone = active ? fill : `color-mix(in srgb, ${fill} 55%, transparent)`;
  const capsule = cardPlateFill(material, cardFill) ?? tokens.colorChrome;
  return (
    <>
      <div
        aria-hidden="true"
        {...styled(
          {
            borderRadius: cellCornerRadius(corners),
            backgroundColor: graph.collapsed ? capsule : zone,
            boxShadow: `inset 0 0 0 1px ${line}`,
            ...(graph.collapsed && well === "punched"
              ? punchedHoleMask(card, card.ports, { x: 0, y: 0 })
              : null),
          },
          s.plate,
        )}
      />
      <GraphHeader {...props} />
      {graph.collapsed && <CapsuleSummary {...props} />}
    </>
  );
}

const s = stylex.create({
  plate: { position: "absolute", inset: 0, pointerEvents: "none" },
  header: {
    pointerEvents: "auto",
    position: "absolute",
    insetInline: "10px",
    top: 0,
    height: "42px",
    display: "flex",
    alignItems: "center",
    gap: "4px",
  },
  compactHeader: { height: "26px" },
  toggle: { display: "inline-flex", flexShrink: 0 },
  name: {
    minWidth: 0,
    flex: 1,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    lineHeight: "21px",
    height: "21px",
    fontWeight: 600,
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    overflow: "hidden",
  },
  actions: { display: "flex", alignItems: "center", gap: "2px" },
  compactActions: { position: "absolute", top: "26px", left: 0 },
  quiet: {
    opacity: { default: 0, ":focus-within": 1 },
    pointerEvents: { default: "none", ":focus-within": "auto" },
  },
  action: { paddingInline: "5px", gap: "4px" },
  sample: { width: "12px", height: "12px", borderRadius: tokens.radiusSm },
  status: {
    position: "absolute",
    insetInline: "16px",
    top: "39px",
    display: "flex",
    alignItems: "center",
    gap: "12px",
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorMuted,
    lineHeight: "16px",
    paddingBottom: "7px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  failed: { color: tokens.colorDanger },
  port: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    position: "absolute",
    fontWeight: 500,
    fontSize: tokens.fontSizeXs,
    lineHeight: "12px",
  },
  output: { textAlign: "right" },
  type: {
    color: tokens.colorMuted,
    fontWeight: 400,
    fontSize: "10px",
    lineHeight: "11px",
  },
  truncate: {
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    overflow: "hidden",
  },
  socket: {
    position: "absolute",
    transform: "translate(-50%, -50%)",
    pointerEvents: "none",
  },
  stem: { position: "absolute", height: "1px", pointerEvents: "none" },
  result: {
    position: "absolute",
    insetInline: "16px",
    bottom: "1px",
    lineHeight: "23px",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorText,
  },
  resultLabel: { color: tokens.colorMuted, marginRight: "8px" },
});
