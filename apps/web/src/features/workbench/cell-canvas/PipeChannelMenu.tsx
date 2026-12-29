"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuTrigger,
} from "@/components/ui/menu";
import { t } from "@/lib/i18n";

import { findPipeEndPort, type CellGraph } from "./cell-model";

export interface PipeChannelOption {
  readonly id: string;
  readonly title: string;
  readonly port: string;
}

/** Branches in their visual top-to-bottom order, named without document ids. */
export function pipeChannelOptions(
  pipeIds: readonly string[],
  graph: CellGraph,
): PipeChannelOption[] {
  const wanted = new Set(pipeIds);
  const cards = new Map(graph.cards.map((card) => [card.id, card]));
  const candidates = graph.pipes.filter(
    (pipe) =>
      wanted.has(pipe.id) && pipe.enabled !== false && !pipe.incompatible,
  );
  candidates.sort((left, right) => {
    const a = cards.get(left.targetCardId);
    const b = cards.get(right.targetCardId);
    return (
      (a?.row ?? Infinity) - (b?.row ?? Infinity) ||
      (a?.col ?? Infinity) - (b?.col ?? Infinity) ||
      left.id.localeCompare(right.id)
    );
  });

  const targetIdsByTitle = new Map<string, string[]>();
  for (const pipe of candidates) {
    const card = cards.get(pipe.targetCardId);
    if (!card) continue;
    const ids = targetIdsByTitle.get(card.title) ?? [];
    if (!ids.includes(card.id)) ids.push(card.id);
    targetIdsByTitle.set(card.title, ids);
  }

  return candidates.flatMap((pipe): PipeChannelOption[] => {
    const card = cards.get(pipe.targetCardId);
    if (!card) return [];
    const port = findPipeEndPort(card.ports, pipe.targetPortId, "input");
    if (!port) return [];
    const peers = targetIdsByTitle.get(card.title) ?? [];
    const ordinal = peers.indexOf(card.id) + 1;
    const title = peers.length > 1 ? `${card.title} ${ordinal}` : card.title;
    return [{ id: pipe.id, title, port: port.name }];
  });
}

const s = stylex.create({
  trigger: {
    position: "fixed",
    width: "1px",
    height: "1px",
    opacity: 0,
    pointerEvents: "none",
  },
});

export function PipeChannelMenu({
  point,
  pipeIds,
  graph,
  mutedPipeIds,
  onPick,
  onPreview,
  onClose,
}: {
  point: { x: number; y: number };
  pipeIds: readonly string[];
  graph: CellGraph;
  mutedPipeIds: ReadonlySet<string>;
  onPick: (id: string) => void;
  onPreview: (id: string | null) => void;
  onClose: () => void;
}) {
  const options = React.useMemo(
    () => pipeChannelOptions(pipeIds, graph),
    [graph, pipeIds],
  );
  const anchor = React.useMemo(
    () => ({
      getBoundingClientRect: () =>
        DOMRect.fromRect({ x: point.x, y: point.y, width: 0, height: 0 }),
    }),
    [point.x, point.y],
  );
  const closedRef = React.useRef(false);

  const close = React.useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    onPreview(null);
    onClose();
  }, [onClose, onPreview]);

  // A collaborator can remove a branch while the menu is open.
  const stale =
    options.length !== pipeIds.length ||
    pipeIds.some((id) => mutedPipeIds.has(id));
  React.useEffect(() => {
    if (stale) close();
  }, [stale, close]);
  if (stale) return null;

  return (
    <Menu open onOpenChange={(open) => (open ? undefined : close())}>
      <MenuTrigger
        aria-hidden="true"
        tabIndex={-1}
        {...stylex.props(s.trigger)}
      />
      <MenuContent
        anchor={anchor}
        side="bottom"
        align="end"
        sideOffset={6}
        aria-label={t("canvas.channel.choose")}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <MenuGroup>
          <MenuLabel>
            {t("canvas.channel.count", { count: options.length })}
          </MenuLabel>
          {options.map((option) => (
            <MenuItem
              key={option.id}
              hint={option.port}
              title={`${option.title} · ${option.port}`}
              onFocus={() => onPreview(option.id)}
              onPointerEnter={() => onPreview(option.id)}
              onPointerLeave={() => onPreview(null)}
              onClick={() => {
                onPick(option.id);
                close();
              }}
            >
              {option.title}
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuContent>
    </Menu>
  );
}
