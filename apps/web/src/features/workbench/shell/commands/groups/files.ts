import {
  Crosshair,
  Download,
  ExternalLink,
  FolderInput,
  ListPlus,
  Pencil,
  SquarePlus,
  Trash2,
} from "lucide-react";

import type { CommandSpec } from "../types";

/**
 * The Files panel's row commands (§6.2, §9.1): its *In this project* rows and
 * the Library rows. They act on a row, not on the canvas selection, so the
 * panel runs them through its own context; the ids keep one name and one
 * label for each across the panel, the Library page and the shortcuts dialog.
 * `files.useInStep` also acts on a held file or list card (§6.3).
 */
export const fileCommands = [
  {
    // Use {n} files in a step (§9.4): a held file or list card, a Library
    // selection or a Files row.
    id: "files.useInStep",
    labelKey: "files.action.useInStep",
    icon: ListPlus,
    surfaces: ["sel"],
    group: "selection",
  },
  {
    // Same handler as the Steps panel's `output.place`, under its own id.
    id: "files.place",
    labelKey: "files.action.place",
    icon: SquarePlus,
    surfaces: [],
    group: "panels",
  },
  {
    id: "files.showUses",
    labelKey: "files.action.showUses",
    icon: Crosshair,
    surfaces: [],
    group: "panels",
  },
  {
    // F2 inside the Library tree; the tree owns the key, so no global chord.
    id: "files.rename",
    labelKey: "files.action.rename",
    icon: Pencil,
    surfaces: [],
    group: "panels",
  },
  {
    id: "files.open",
    labelKey: "files.action.openOriginal",
    icon: ExternalLink,
    surfaces: [],
    group: "panels",
  },
  {
    id: "files.download",
    labelKey: "files.action.download",
    icon: Download,
    surfaces: [],
    group: "panels",
  },
  {
    id: "files.move",
    labelKey: "files.action.moveToFolder",
    icon: FolderInput,
    surfaces: [],
    group: "panels",
  },
  {
    id: "files.delete",
    labelKey: "files.action.delete",
    icon: Trash2,
    surfaces: [],
    group: "panels",
    danger: true,
  },
] as const satisfies readonly CommandSpec[];
