"use client";

import * as React from "react";

import { Sheet } from "@/components/ui/sheet";
import { t } from "@/lib/i18n";

import type { XYPosition } from "../../authoring/types";
import type { CommandId } from "../commands/registry";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";
import {
  CommandRows,
  SheetGroupLabel,
  SheetRowList,
} from "../compact/SheetRows";
import type { CanvasMenuRequest } from "./canvas-menu-target";
import { NOTE_ITEMS, PANE_ITEMS, selectionMenuIds } from "./CanvasContextMenu";

/** The pane's rows: the adds (no submenu on touch), then the pane menu. */
const PANE_ROWS: readonly (CommandId | null)[] = [
  "canvas.addStep",
  "canvas.addGisLayer",
  null,
  ...NOTE_ITEMS,
  ...PANE_ITEMS,
];

/**
 * The canvas menu opened by touch (§4 F13): the same registry commands as
 * the right-click menu, as an action sheet of 48px rows with no submenu. A
 * long press on the empty canvas adds where it was pressed; on a card, a pipe
 * or a selection it lists the selection's commands.
 */
export function CanvasActionSheet({
  request,
  commands,
  at,
  onClose,
}: {
  request: CanvasMenuRequest | null;
  commands: WorkbenchCommands;
  /** The world point the sheet was opened at: "here" for the adds. */
  at: XYPosition | null;
  onClose: () => void;
}) {
  // The last request stays while the sheet slides away.
  const [shown, setShown] = React.useState(request);
  if (request !== null && request !== shown) setShown(request);
  const target = shown?.target ?? null;
  const here = at ?? undefined;
  const run = (id: CommandId) => {
    onClose();
    const placesHere =
      id === "canvas.addStep" ||
      id === "canvas.addGisLayer" ||
      NOTE_ITEMS.includes(id);
    commands.run(id, placesHere ? { at: here } : {});
  };
  const ids: readonly (CommandId | null)[] =
    target === null
      ? []
      : target.kind === "pane"
        ? PANE_ROWS
        : selectionMenuIds(commands).flatMap((id) =>
            id === "canvas.delete" ? [null, id] : [id],
          );

  return (
    <Sheet
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("canvas.menu")}
      closeLabel={t("app.dialog.close")}
    >
      <SheetRowList>
        {target?.kind === "selection" ? (
          <SheetGroupLabel>
            {t("selection.count", {
              count:
                commands.context.selection.cardCount ||
                commands.context.selection.pipeCount,
            })}
          </SheetGroupLabel>
        ) : null}
        <CommandRows ids={ids} commands={commands} onRun={run} />
      </SheetRowList>
    </Sheet>
  );
}
