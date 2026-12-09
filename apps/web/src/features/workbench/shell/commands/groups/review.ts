import {
  ArrowLeft,
  BookOpenCheck,
  Check,
  Pencil,
  Save,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";

import type { CommandSpec } from "../types";

/**
 * View mode (§8.2 Keys, §6.2 Mode and panels). `mode.review` (Alt+R)
 * toggles Canvas and View from anywhere in the Project frame. The id stays
 * `mode.review` so the shortcut bindings keep working. The reader's
 * own keys (J/→, K/←, X, E, ⌘S, ⌘↵ while editing, Esc) are dispatched by
 * `ReviewMode` while it is open, so
 * they never reach the canvas; they are listed here for the shortcuts dialog.
 * `canvas.review` (R) is the selection's Review, in `selection.ts`.
 */
export const reviewCommands = [
  {
    id: "mode.review",
    labelKey: "mode.view",
    icon: BookOpenCheck,
    shortcut: { code: "KeyR", alt: true },
    surfaces: ["kbd"],
    group: "review",
  },
  {
    id: "review.next",
    labelKey: "review.next.page",
    icon: ChevronRight,
    shortcut: { key: "j", alsoKeys: ["ArrowRight"] },
    surfaces: [],
    group: "review",
  },
  {
    id: "review.prev",
    labelKey: "review.prev.page",
    icon: ChevronLeft,
    shortcut: { key: "k", alsoKeys: ["ArrowLeft"] },
    surfaces: [],
    group: "review",
  },
  {
    id: "review.close",
    labelKey: "review.back",
    icon: ArrowLeft,
    shortcut: { key: "Escape" },
    surfaces: [],
    group: "review",
  },
  {
    id: "review.check",
    labelKey: "review.check",
    icon: Check,
    shortcut: { key: "x" },
    surfaces: [],
    group: "review",
  },
  {
    id: "review.edit",
    labelKey: "review.edit",
    icon: Pencil,
    shortcut: { key: "e" },
    surfaces: [],
    group: "review",
  },
  {
    id: "review.save",
    labelKey: "review.save",
    icon: Save,
    shortcut: { key: "s", mod: true },
    surfaces: [],
    group: "review",
  },
  {
    id: "review.saveNext",
    labelKey: "review.saveNext",
    icon: Save,
    shortcut: { key: "Enter", mod: true },
    surfaces: [],
    group: "review",
  },
] as const satisfies readonly CommandSpec[];
