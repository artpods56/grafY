"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ArrowRightFromLine,
  ArrowRightToLine,
  ChevronRight,
  Plus,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { WorkbenchModal } from "../authoring/WorkbenchModal";
import type { CellConnectionEnds } from "./cell-canvas-interaction-reducer";
import { cellPortKey, type CellCardModel, type CellPort } from "./cell-model";
import type { PortChooserSource } from "./cell-port-chooser";

/**
 * Wiring without a drag. On a phone a fitted graph puts 8px ports 13px apart,
 * and a pipe to a card off screen needs the drag to pan as well: this lists a
 * card's ports by name, then every port on other cards a pipe from the chosen
 * one could join, as rows a thumb can hit. Picking one commits it through the
 * canvas's `onConnect`, the same call a drag ends in. Where the canvas can
 * ask for a node — a drag released on empty canvas does — each port also
 * offers a new node that fits it, so no port is a dead end.
 */
const s = stylex.create({
  section: {
    display: "grid",
    gap: tokens.space1,
    marginBottom: tokens.space3,
  },
  sectionLabel: {
    margin: 0,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
  },
  list: {
    display: "grid",
    gap: tokens.space1,
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // A row may wrap a long name, so it keeps its own 44px floor at every size.
  row: {
    width: "100%",
    minHeight: "44px",
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingBlock: tokens.space1,
    paddingInline: tokens.space2,
    borderRadius: tokens.radiusMd,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    backgroundColor: {
      default: tokens.colorSurface,
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: tokens.colorText,
    font: "inherit",
    fontSize: tokens.fontSizeMd,
    textAlign: "start",
    cursor: { default: "pointer", ":disabled": "default" },
    opacity: { default: 1, ":disabled": 0.55 },
  },
  rowIcon: { flexShrink: 0, color: tokens.colorMuted },
  addRowIcon: { flexShrink: 0, color: tokens.colorAccent },
  rowText: {
    flexGrow: 1,
    minWidth: 0,
    display: "grid",
    gap: "1px",
  },
  rowName: { overflowWrap: "anywhere", fontWeight: 500 },
  rowMeta: { color: tokens.colorSubtle, fontSize: tokens.fontSizeXs },
  rowCount: {
    flexShrink: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
  },
  empty: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.5,
  },
  footer: {
    flexGrow: 1,
    display: "flex",
    justifyContent: "flex-end",
    gap: tokens.space2,
  },
});

export interface CellPortChooserProps {
  card: CellCardModel;
  sources: readonly PortChooserSource[];
  /**
   * The port a finger tapped, as `cellPortKey` names it: the chooser opens on
   * its matches, and Back still lists the card's other ports.
   */
  initialPortKey?: string | null;
  onConnect: (ends: CellConnectionEnds) => void;
  /**
   * Opens the canvas's node discovery for a port, as a drag released on empty
   * canvas does. Without it the chooser only joins ports already laid out.
   */
  onAddNode?: (port: CellPort) => void;
  onClose: () => void;
}

function portMeta(port: CellPort, connected: boolean): string {
  const parts: string[] = [port.direction === "input" ? "Input" : "Output"];
  if (port.kind === "service") parts.push("service");
  else if (port.shape === "many") parts.push("list");
  if (port.direction === "input" && port.required) parts.push("required");
  if (connected) parts.push("has a pipe");
  return parts.join(" · ");
}

function AddNodeRow({
  port,
  onAddNode,
}: {
  port: CellPort;
  onAddNode: (port: CellPort) => void;
}) {
  const fills = port.direction === "input" ? "feeds it" : "takes it";
  return (
    <section {...stylex.props(s.section)}>
      <h3 {...stylex.props(s.sectionLabel)}>New node</h3>
      <ul {...stylex.props(s.list)}>
        <li>
          <button
            type="button"
            data-port-chooser-add-node={port.id}
            onClick={() => onAddNode(port)}
            {...stylex.props(s.row)}
          >
            <Plus
              size={14}
              aria-hidden="true"
              {...stylex.props(s.addRowIcon)}
            />
            <span {...stylex.props(s.rowText)}>
              <span {...stylex.props(s.rowName)}>Add a matching node…</span>
              <span {...stylex.props(s.rowMeta)}>
                Pick a node that {fills}, placed beside this card
              </span>
            </span>
            <ChevronRight
              size={14}
              aria-hidden="true"
              {...stylex.props(s.rowIcon)}
            />
          </button>
        </li>
      </ul>
    </section>
  );
}

function PortRow({
  port,
  meta,
  trailing,
  disabled,
  label,
  onSelect,
}: {
  port: CellPort;
  meta: string;
  trailing?: React.ReactNode;
  disabled?: boolean;
  label: string;
  onSelect: () => void;
}) {
  const Icon =
    port.direction === "input" ? ArrowRightToLine : ArrowRightFromLine;
  return (
    <li>
      <button
        type="button"
        data-port-chooser-row={port.id}
        aria-label={label}
        disabled={disabled}
        onClick={onSelect}
        {...stylex.props(s.row)}
      >
        <Icon size={14} aria-hidden="true" {...stylex.props(s.rowIcon)} />
        <span {...stylex.props(s.rowText)}>
          <span {...stylex.props(s.rowName)}>{port.name}</span>
          <span {...stylex.props(s.rowMeta)}>{meta}</span>
        </span>
        {trailing}
      </button>
    </li>
  );
}

export function CellPortChooser({
  card,
  sources,
  initialPortKey = null,
  onConnect,
  onAddNode,
  onClose,
}: CellPortChooserProps) {
  const keyOf = (port: CellPort) => cellPortKey(port.direction, port.id);
  // One port skips the first step; Back then has nowhere to go.
  const onlySource = sources.length === 1 ? sources[0] : undefined;
  const only = onlySource ? keyOf(onlySource.port) : null;
  const [chosenKey, setChosenKey] = React.useState<string | null>(
    initialPortKey ?? only,
  );
  const chosen =
    sources.find((source) => keyOf(source.port) === chosenKey) ?? null;

  const footer = (
    <div {...stylex.props(s.footer)}>
      {chosen && !only ? (
        <Button
          type="button"
          variant="ghost"
          xstyle={phoneTouch.on}
          onClick={() => setChosenKey(null)}
        >
          Back
        </Button>
      ) : null}
      <Button
        type="button"
        variant="secondary"
        xstyle={phoneTouch.on}
        onClick={onClose}
      >
        Cancel
      </Button>
    </div>
  );

  if (!chosen) {
    const groups = [
      { label: "Inputs", direction: "input" as const },
      { label: "Outputs", direction: "output" as const },
    ];
    return (
      <WorkbenchModal
        open
        onOpenChange={(open) => (open ? undefined : onClose())}
        size="compact"
        title={`Connect ${card.title}`}
        description="Choose a port, then where its pipe goes."
        footer={footer}
      >
        {sources.length === 0 ? (
          <p {...stylex.props(s.empty)}>This card has no ports.</p>
        ) : null}
        {groups.map(({ label, direction }) => {
          const ports = sources.filter(
            (source) => source.port.direction === direction,
          );
          if (ports.length === 0) return null;
          return (
            <section key={direction} {...stylex.props(s.section)}>
              <h3 {...stylex.props(s.sectionLabel)}>{label}</h3>
              <ul {...stylex.props(s.list)}>
                {ports.map((source) => {
                  // A pipe already laid is listed, but is not a new match.
                  const laid = source.cards.reduce(
                    (sum, entry) =>
                      sum + entry.targets.filter((t) => t.piped).length,
                    0,
                  );
                  const count = source.targetCount - laid;
                  const countLabel =
                    count > 0
                      ? `${count} ${count === 1 ? "match" : "matches"}`
                      : laid > 0
                        ? "All connected"
                        : "No match";
                  // With a new node on offer, every port leads somewhere.
                  const open = count > 0 || Boolean(onAddNode);
                  return (
                    <PortRow
                      key={keyOf(source.port)}
                      port={source.port}
                      meta={portMeta(source.port, source.connected)}
                      label={`${source.port.name}, ${direction}, ${countLabel}`}
                      disabled={!open}
                      onSelect={() => setChosenKey(keyOf(source.port))}
                      trailing={
                        <>
                          <span {...stylex.props(s.rowCount)}>
                            {countLabel}
                          </span>
                          {open ? (
                            <ChevronRight
                              size={14}
                              aria-hidden="true"
                              {...stylex.props(s.rowIcon)}
                            />
                          ) : null}
                        </>
                      }
                    />
                  );
                })}
              </ul>
            </section>
          );
        })}
      </WorkbenchModal>
    );
  }

  const output = chosen.port.direction === "output";
  return (
    <WorkbenchModal
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      size="compact"
      title={`Connect ${chosen.port.name}`}
      description={
        output
          ? `Send ${card.title}'s ${chosen.port.name} to…`
          : `Feed ${card.title}'s ${chosen.port.name} from…`
      }
      footer={footer}
    >
      {chosen.cards.length === 0 ? (
        <p {...stylex.props(s.empty)}>
          {onAddNode
            ? `No port on this canvas fits ${chosen.port.name} yet.`
            : `No port on this canvas fits ${chosen.port.name}. Add a node that ${output ? "takes" : "feeds"} it, then connect again.`}
        </p>
      ) : null}
      {/* With nothing to join, the new node comes first; otherwise after. */}
      {onAddNode && chosen.cards.length === 0 ? (
        <AddNodeRow port={chosen.port} onAddNode={onAddNode} />
      ) : null}
      {chosen.cards.map(({ card: other, targets }) => (
        <section key={other.id} {...stylex.props(s.section)}>
          <h3 {...stylex.props(s.sectionLabel)}>{other.title}</h3>
          <ul {...stylex.props(s.list)}>
            {targets.map((target) => (
              <PortRow
                key={keyOf(target.port)}
                port={target.port}
                meta={
                  target.piped
                    ? `${portMeta(target.port, false)} · already connected`
                    : portMeta(target.port, target.connected)
                }
                label={
                  target.piped
                    ? `${other.title} ${target.port.direction} ${target.port.name}, already connected`
                    : `Connect to ${other.title} ${target.port.direction} ${target.port.name}`
                }
                disabled={target.piped}
                onSelect={() => onConnect(target.ends)}
              />
            ))}
          </ul>
        </section>
      ))}
      {onAddNode && chosen.cards.length > 0 ? (
        <AddNodeRow port={chosen.port} onAddNode={onAddNode} />
      ) : null}
    </WorkbenchModal>
  );
}
