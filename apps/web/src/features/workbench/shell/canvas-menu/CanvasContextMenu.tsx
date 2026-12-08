"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { StickyNote } from "lucide-react";

import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuTrigger,
  MenuTrigger,
} from "@/components/ui/menu";
import { t } from "@/lib/i18n";

import type { XYPosition } from "../../authoring/types";
import { commandSpec, type CommandId } from "../commands/registry";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";
import type { CanvasMenuRequest } from "./canvas-menu-target";

export const NOTE_ITEMS: readonly CommandId[] = [
  "canvas.addNote",
  "canvas.addRectangle",
  "canvas.addEllipse",
  "canvas.writeValue",
];

/** The pane menu below the add items, in order; a `null` is a separator. */
export const PANE_ITEMS: readonly (CommandId | null)[] = [
  null,
  "canvas.selectAll",
  "canvas.tidyUp",
  "canvas.fit",
  "project.copyLink",
  "graph.back",
  null,
  "dev.layoutSettings",
  "dev.canvasLab",
];

/** The commands a card or selection menu lists: §6.3's primary set, then the rest. */
export function selectionMenuIds(commands: WorkbenchCommands): CommandId[] {
  const { primary, more } = commands.layout;
  const ids = [...primary, ...more];
  if (
    commands.states["canvas.addNextStep"].visible &&
    !ids.includes("canvas.addNextStep")
  ) {
    ids.unshift("canvas.addNextStep");
  }
  if (commands.states["canvas.show"].visible && !ids.includes("canvas.show")) {
    ids.push("canvas.show");
  }
  // Delete goes last, under a line, wherever §6.3 placed it.
  const withoutDelete = ids.filter((id) => id !== "canvas.delete");
  return ids.includes("canvas.delete")
    ? [...withoutDelete, "canvas.delete"]
    : withoutDelete;
}

/**
 * The canvas right-click menu (§4 F13), drawn from the command registry: on
 * the empty canvas it adds things where it was opened; on a card, a pipe or a
 * selection it lists the same commands as the dock's selection section. At
 * most one submenu level.
 */
export function CanvasContextMenu({
  request,
  commands,
  at,
  onClose,
}: {
  request: CanvasMenuRequest | null;
  commands: WorkbenchCommands;
  /** The world point the menu was opened at: "here" for the add items. */
  at: XYPosition | null;
  onClose: () => void;
}) {
  // The last request stays on screen while the menu animates out.
  const [shown, setShown] = React.useState(request);
  if (request !== null && request !== shown) setShown(request);
  const [backdropMounted, setBackdropMounted] = React.useState(
    request !== null,
  );
  if (request !== null && !backdropMounted) setBackdropMounted(true);

  // Base UI's modal Menu mounts a full-viewport inert backdrop in a body portal
  // while open and during its exit transition. Prevent the browser's own menu
  // when a right-click lands on that backdrop.
  React.useEffect(() => {
    if (!backdropMounted) return;
    const onDocumentContextMenu = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        event.target.hasAttribute("data-base-ui-inert")
      ) {
        event.preventDefault();
      }
    };
    document.addEventListener("contextmenu", onDocumentContextMenu, true);
    return () => {
      document.removeEventListener("contextmenu", onDocumentContextMenu, true);
    };
  }, [backdropMounted]);

  const target = shown?.target ?? null;
  const point = shown?.point ?? null;
  const anchor = React.useMemo(
    () =>
      point
        ? {
            getBoundingClientRect: () =>
              DOMRect.fromRect({ x: point.x, y: point.y, width: 0, height: 0 }),
          }
        : null,
    [point],
  );
  const here = at ?? undefined;
  const runHere = (id: CommandId) => commands.run(id, { at: here });

  return (
    <Menu
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setBackdropMounted(false);
      }}
    >
      {/*
        Base UI gives a root menu its place in the menu tree through a trigger;
        without one, a submenu opening reads as a sibling opening and closes
        the menu. This one is invisible and never pressed. The menu is placed
        by the click itself (the positioner's anchor), not by the trigger,
        which Base UI keeps measuring from its first opening.
      */}
      <MenuTrigger
        aria-hidden="true"
        tabIndex={-1}
        {...stylex.props(s.anchor)}
      />
      <MenuContent
        anchor={anchor}
        side="bottom"
        align="start"
        sideOffset={2}
        aria-label={t("canvas.menu")}
        onContextMenu={(event) => event.preventDefault()}
        finalFocus={() => {
          const back = shown?.returnFocus;
          return back?.isConnected ? back : false;
        }}
      >
        {target?.kind === "pane" ? (
          <>
            <CommandItem
              id="canvas.addStep"
              commands={commands}
              label={t("canvas.addStepHere")}
              onRun={() => runHere("canvas.addStep")}
            />
            <MenuSubmenu
              disabled={!NOTE_ITEMS.some((id) => commands.states[id].enabled)}
            >
              <MenuSubmenuTrigger
                icon={<StickyNote size={13} aria-hidden="true" />}
              >
                {t("canvas.menu.notes")}
              </MenuSubmenuTrigger>
              <MenuContent
                side="inline-end"
                align="start"
                sideOffset={-2}
                alignOffset={-5}
              >
                {NOTE_ITEMS.map((id) => (
                  <CommandItem
                    key={id}
                    id={id}
                    commands={commands}
                    onRun={() => runHere(id)}
                  />
                ))}
              </MenuContent>
            </MenuSubmenu>
            <ItemList ids={PANE_ITEMS} commands={commands} />
          </>
        ) : target ? (
          <>
            {target.kind === "selection" ? (
              <MenuGroup>
                <MenuLabel>
                  {t("selection.count", {
                    count:
                      commands.context.selection.cardCount ||
                      commands.context.selection.pipeCount,
                  })}
                </MenuLabel>
              </MenuGroup>
            ) : null}
            <ItemList
              ids={selectionMenuIds(commands).flatMap((id) =>
                id === "canvas.delete" ? [null, id] : [id],
              )}
              commands={commands}
            />
          </>
        ) : null}
      </MenuContent>
    </Menu>
  );
}

/** Commands in order, dropping hidden ones and separators with nothing between. */
function ItemList({
  ids,
  commands,
}: {
  ids: readonly (CommandId | null)[];
  commands: WorkbenchCommands;
}) {
  const visible = ids.filter(
    (id) => id === null || commands.states[id].visible,
  );
  const rows: (CommandId | null)[] = [];
  for (const id of visible) {
    if (id === null && (rows.length === 0 || rows.at(-1) === null)) continue;
    rows.push(id);
  }
  while (rows.at(-1) === null) rows.pop();
  return (
    <>
      {rows.map((id, index) =>
        id === null ? (
          <MenuSeparator key={`separator-${index}`} />
        ) : (
          <CommandItem key={id} id={id} commands={commands} />
        ),
      )}
    </>
  );
}

function CommandItem({
  id,
  commands,
  label,
  onRun,
}: {
  id: CommandId;
  commands: WorkbenchCommands;
  label?: string;
  onRun?: () => void;
}) {
  const state = commands.states[id];
  if (!state.visible) return null;
  const spec = commandSpec(id);
  const Icon = spec.icon;
  return (
    <MenuItem
      disabled={!state.enabled}
      title={commands.reason(id)}
      danger={spec.danger}
      icon={<Icon size={13} aria-hidden="true" />}
      onClick={onRun ?? (() => commands.run(id))}
    >
      {label ?? commands.label(id)}
    </MenuItem>
  );
}

const s = stylex.create({
  anchor: {
    position: "fixed",
    top: 0,
    left: 0,
    width: 0,
    height: 0,
    padding: 0,
    borderWidth: 0,
    opacity: 0,
    pointerEvents: "none",
  },
});
