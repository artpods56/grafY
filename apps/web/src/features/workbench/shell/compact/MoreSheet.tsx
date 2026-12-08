"use client";

import * as React from "react";

import { Sheet } from "@/components/ui/sheet";
import { t } from "@/lib/i18n";

import type { CommandId } from "../commands/registry";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";
import { CommandRows, SheetRowList } from "./SheetRows";

export interface MoreSheetProps {
  /** The commands to list; null while closed. */
  readonly ids: readonly CommandId[] | null;
  readonly onClose: () => void;
  readonly commands: WorkbenchCommands;
}

/**
 * The More sheet (§4 F21): the selection's other commands, icon 20 and label
 * 14 in 48px rows. A disabled one shows why on a second line. Delete sits
 * last, under a line.
 */
export function MoreSheet({ ids, onClose, commands }: MoreSheetProps) {
  // The last list stays while the sheet slides away.
  const [shown, setShown] = React.useState(ids);
  if (ids !== null && ids !== shown) setShown(ids);
  const rows = (shown ?? []).flatMap((id) =>
    id === "canvas.delete" ? [null, id] : [id],
  );
  return (
    <Sheet
      open={ids !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("selection.more")}
      closeLabel={t("app.dialog.close")}
    >
      <SheetRowList>
        <CommandRows
          ids={rows}
          commands={commands}
          onRun={(id) => {
            onClose();
            commands.run(id);
          }}
        />
      </SheetRowList>
    </Sheet>
  );
}
