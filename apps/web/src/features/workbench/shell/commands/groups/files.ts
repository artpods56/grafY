import {
  Crosshair,
  Download,
  ExternalLink,
  FolderInput,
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
 * `files.useInStep` arrives with its dialog (12b).
 */
export const fileCommands = [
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
