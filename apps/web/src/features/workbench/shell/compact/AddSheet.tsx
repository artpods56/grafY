"use client";

import * as React from "react";
import { Library } from "lucide-react";

import { Sheet } from "@/components/ui/sheet";
import { t } from "@/lib/i18n";

import type { CommandId } from "../commands/registry";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";
import {
  CommandRows,
  SheetRow,
  SheetRowList,
  SheetSeparator,
} from "./SheetRows";

const ADD_FIRST: readonly CommandId[] = [
  "canvas.addStep",
  "canvas.addFiles",
  "canvas.addGisLayer",
];
const ADD_NOTES: readonly CommandId[] = [
  "canvas.addNote",
  "canvas.addSection",
  "canvas.writeValue",
];

export interface AddSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly commands: WorkbenchCommands;
  /** Opens the Files panel at the Library. */
  readonly onChooseFromLibrary: () => void;
}

/**
 * The Add sheet behind the compact ＋ tab (§4 F11): the canvas dock's adds on
 * a phone. Add step · Add files · Add map layer · Choose from Library · Note ·
 * Section · Write text or a table…. A row closes the sheet before it runs,
 * so the picker or editor it opens is not under the sheet.
 */
export function AddSheet({
  open,
  onOpenChange,
  commands,
  onChooseFromLibrary,
}: AddSheetProps) {
  const run = (id: CommandId) => {
    onOpenChange(false);
    commands.run(id);
  };
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("canvas.add.title")}
      closeLabel={t("app.dialog.close")}
    >
      <SheetRowList>
        <CommandRows ids={ADD_FIRST} commands={commands} onRun={run} />
        <SheetRow
          icon={<Library size={20} />}
          label={t("canvas.empty.fromLibrary")}
          onSelect={() => {
            onOpenChange(false);
            onChooseFromLibrary();
          }}
        />
        <SheetSeparator />
        <CommandRows ids={ADD_NOTES} commands={commands} onRun={run} />
      </SheetRowList>
    </Sheet>
  );
}
