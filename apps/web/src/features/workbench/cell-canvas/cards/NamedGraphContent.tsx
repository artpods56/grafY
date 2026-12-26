"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  EyeOff,
  Focus,
  Link2,
  Palette,
  Pencil,
  Play,
  Sparkles,
  Trash2,
  TriangleAlert,
  Ungroup,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { ColorWell } from "@/components/ui/color-field";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { artifactTypeColor } from "@/features/workbench/config-ui/nodes.css";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { zoomInk } from "@/lib/stylex/zoom-ink";

import {
  ANNOTATION_PALETTE,
  annotationHexFromToken,
} from "../annotation-palette";
import { annotationColorVars } from "../cell-card-geometry";
import type {
  AnnotationColorValue,
  GraphFrameSurfaceData,
} from "../cell-contracts";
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
  surface: GraphFrameSurfaceData;
  graph?: NamedGraphPresentation;
  editable: boolean;
  dropTarget: boolean;
  /** The open name field, or null while the name is only read. */
  editor: React.ReactNode;
  onStartRename?: () => void;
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
}: {
  name: string;
  color: AnnotationColorValue;
  onChange: (hex: string) => void;
}) {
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
            onValueChange={(hex: string) => onChange(hex)}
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

/** Why no call can run the Graph, with a way to each step that is in the way. */
function CallabilityMenu({
  name,
  callability,
  onShowStep,
}: {
  name: string;
  callability: GraphFrameSurfaceData["callability"];
  onShowStep?: (nodeId: string) => void;
}) {
  const reasons = callability.map(
    (note) => `${note.stepTitle}: ${note.reason}`,
  );
  return (
    <Menu>
      <MenuTrigger
        render={
          <IconButton
            size="xs"
            data-graph-action="callability"
            xstyle={s.warning}
            label={t("canvas.graph.notCallable", { name })}
            title={reasons.join("\n")}
          />
        }
      >
        <TriangleAlert size={14} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="end" xstyle={s.reasons}>
        <MenuGroup>
          <MenuGroupLabel xstyle={s.sentence}>
            {t("canvas.graph.notCallable.why")}
          </MenuGroupLabel>
          {callability.map((note, index) => (
            <MenuItem
              key={`${note.kind}:${note.nodeId}:${index}`}
              data-callability-issue={note.kind}
              disabled={!onShowStep}
              onClick={() => onShowStep?.(note.nodeId)}
            >
              <span {...stylex.props(s.reason)}>
                <span {...stylex.props(s.reasonStep)}>{note.stepTitle}</span>
                <span>{note.reason}</span>
              </span>
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuContent>
    </Menu>
  );
}

/** What is asked for less often than running a Graph or looking into it. */
function GraphMoreMenu({
  name,
  graph,
  editable,
  onStartRename,
}: {
  name: string;
  graph: NamedGraphPresentation;
  editable: boolean;
  onStartRename?: () => void;
}) {
  // The name field takes the focus itself, so the menu must not take it back.
  const renaming = React.useRef(false);
  const refusal = graph.deleteRefusal ?? null;
  const canRemove = editable && (graph.onDissolve || graph.onDelete);
  if (!graph.onHide && !canRemove && !onStartRename && !graph.onTidyUp)
    return null;
  return (
    <Menu>
      <MenuTrigger
        render={
          <IconButton
            size="xs"
            data-graph-action="more"
            label={t("canvas.graph.more", { name })}
          />
        }
      >
        <Ellipsis size={14} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent
        align="end"
        finalFocus={() => {
          const keepsFocus = renaming.current;
          renaming.current = false;
          return !keepsFocus;
        }}
      >
        {onStartRename ? (
          <MenuItem
            data-graph-action="rename"
            icon={<Pencil size={13} />}
            onClick={() => {
              renaming.current = true;
              onStartRename();
            }}
          >
            {t("canvas.graph.rename")}
          </MenuItem>
        ) : null}
        {editable && graph.onTidyUp ? (
          <MenuItem
            data-graph-action="tidy-up"
            icon={<Sparkles size={13} />}
            onClick={graph.onTidyUp}
          >
            {t("canvas.graph.tidyUp")}
          </MenuItem>
        ) : null}
        {graph.onHide ? (
          <MenuItem
            data-graph-action="hide"
            icon={<EyeOff size={13} />}
            onClick={graph.onHide}
          >
            {t("canvas.graph.hide")}
          </MenuItem>
        ) : null}
        {canRemove ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              {refusal ? (
                <MenuGroupLabel xstyle={s.sentence}>{refusal}</MenuGroupLabel>
              ) : null}
              {graph.onDissolve ? (
                <MenuItem
                  data-graph-action="dissolve"
                  icon={<Ungroup size={13} />}
                  disabled={refusal !== null}
                  onClick={graph.onDissolve}
                >
                  {t("canvas.graph.dissolve")}
                </MenuItem>
              ) : null}
              {graph.onDelete ? (
                <MenuItem
                  danger
                  data-graph-action="delete"
                  icon={<Trash2 size={13} />}
                  disabled={refusal !== null}
                  onClick={graph.onDelete}
                >
                  {t("canvas.graph.delete")}
                </MenuItem>
              ) : null}
            </MenuGroup>
          </>
        ) : null}
      </MenuContent>
    </Menu>
  );
}

function GraphHeader({
  card,
  graph,
  surface,
  editable,
  editor,
  hovered,
  selected,
  onStartRename,
}: Props) {
  const { name, color, callerCount, callability } = surface;
  const compact = card.widthCells * CELL_SIZE < 315;
  return (
    <div {...stylex.props(s.header, compact && s.compactHeader)}>
      {graph ? <FoldToggle name={name} graph={graph} /> : null}
      <div
        data-graph-name="true"
        title={name}
        {...stylex.props(s.name, editor ? s.nameField : zoomInk.title)}
      >
        {editor ?? name}
      </div>
      {editor ? null : (
        <>
          {callerCount > 0 ? (
            <span
              data-graph-callers={callerCount}
              {...stylex.props(s.callers, zoomInk.micro)}
            >
              {t("canvas.graph.usedIn", { count: callerCount })}
            </span>
          ) : null}
          {callability.length > 0 ? (
            <span {...actionEvents} {...stylex.props(s.toggle, zoomInk.mark)}>
              <CallabilityMenu
                name={name}
                callability={callability}
                onShowStep={graph?.onShowStep}
              />
            </span>
          ) : null}
          {graph ? (
            <GraphActions
              name={name}
              color={color}
              graph={graph}
              editable={editable}
              compact={compact}
              quiet={!selected && !hovered}
              onStartRename={onStartRename}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

function FoldToggle({
  name,
  graph,
}: {
  name: string;
  graph: NamedGraphPresentation;
}) {
  const Toggle = graph.collapsed ? ChevronRight : ChevronDown;
  return (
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
  );
}

function GraphActions({
  name,
  color,
  graph,
  editable,
  compact,
  quiet,
  onStartRename,
}: {
  name: string;
  color: AnnotationColorValue;
  graph: NamedGraphPresentation;
  editable: boolean;
  compact: boolean;
  /** Neither held nor hovered: the actions wait until someone looks for them. */
  quiet: boolean;
  onStartRename?: () => void;
}) {
  const isolate = graph.isolated ? "Exit isolation" : "Isolate";
  // A capsule is narrow and always shows its actions, so the name needs the room.
  const iconsOnly = compact || graph.collapsed;
  const hidden = quiet && !graph.collapsed && !graph.active && !graph.isolated;
  return (
    <div
      {...actionEvents}
      role="group"
      aria-label={`Actions for ${name}`}
      {...stylex.props(
        s.actions,
        compact && s.compactActions,
        zoomInk.micro,
        hidden && s.quiet,
      )}
    >
      <Button
        data-graph-action="run"
        size="xs"
        variant="ghost"
        xstyle={s.action}
        aria-label={`Run ${name}`}
        title={iconsOnly ? `Run ${name}` : undefined}
        disabled={!graph.canRun}
        onClick={graph.onRun}
      >
        <Play size={12} aria-hidden="true" />
        {!iconsOnly && "Run"}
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
        {!iconsOnly && isolate}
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
      {editable && graph.onColorChange ? (
        <GraphColourMenu
          name={name}
          color={color}
          onChange={graph.onColorChange}
        />
      ) : null}
      <GraphMoreMenu
        name={name}
        graph={graph}
        editable={editable}
        onStartRename={onStartRename}
      />
    </div>
  );
}

/**
 * What a call of the Graph takes and hands back, and any other wire that crosses
 * the frame. A capsule's ports are never drop targets.
 */
function GraphPort({
  card,
  port,
  material,
  pipe,
  well,
  graph,
}: Pick<Props, "card" | "material" | "pipe" | "well"> & {
  graph: NamedGraphPresentation;
  port: CellPort;
}) {
  const input = port.direction === "input";
  const type = graph.portTypeLabel(port);
  const label = `${input ? "Input" : "Output"} · ${port.name} · ${port.helperCaption ?? type}`;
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
        <span {...stylex.props(s.truncate, s.type)}>
          {port.helperCaption ?? type}
        </span>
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

function CapsuleSummary({
  graph,
  card,
  material,
  pipe,
  well,
}: Omit<Props, "graph"> & { graph: NamedGraphPresentation }) {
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
    surface,
    selected,
    dropTarget,
    corners = "rounded",
    well,
    material = "frost",
    cardFill,
  } = props;
  const { fill, border } = annotationColorVars(surface.color);
  const folded = graph?.collapsed === true;
  const active = selected || dropTarget || graph?.active || graph?.isolated;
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
            backgroundColor: folded ? capsule : zone,
            boxShadow: `inset 0 0 0 ${dropTarget ? 2 : 1}px ${line}`,
            ...(folded && well === "punched"
              ? punchedHoleMask(card, card.ports, { x: 0, y: 0 })
              : null),
          },
          s.plate,
        )}
      />
      <GraphHeader {...props} />
      {folded && graph ? <CapsuleSummary {...props} graph={graph} /> : null}
      {!folded && surface.memberIds.length === 0 ? (
        <p {...stylex.props(s.empty, zoomInk.micro)}>
          {t("canvas.graph.empty")}
        </p>
      ) : null}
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
    flex: "0 1 auto",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    lineHeight: "21px",
    height: "21px",
    fontWeight: 600,
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    overflow: "hidden",
  },
  nameField: { flex: 1 },
  callers: {
    flexShrink: 0,
    marginLeft: "4px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    lineHeight: "21px",
    whiteSpace: "nowrap",
  },
  warning: { color: tokens.colorWarning },
  reasons: { maxWidth: "340px" },
  sentence: {
    paddingBlock: "5px",
    paddingInline: "8px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.35,
  },
  reason: {
    display: "flex",
    flexDirection: "column",
    whiteSpace: "normal",
  },
  reasonStep: { fontWeight: 600 },
  empty: {
    position: "absolute",
    insetInline: "16px",
    top: "50%",
    margin: 0,
    textAlign: "center",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    pointerEvents: "none",
  },
  actions: {
    marginLeft: "auto",
    display: "flex",
    alignItems: "center",
    gap: "2px",
  },
  compactActions: {
    position: "absolute",
    top: "26px",
    left: 0,
    marginLeft: 0,
  },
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
