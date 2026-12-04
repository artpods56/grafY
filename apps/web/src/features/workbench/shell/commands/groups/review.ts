import {
  ArrowLeft,
  BookOpenCheck,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";

import type { CommandSpec } from "../types";

/**
 * Review mode (§8.2 Keys, §6.2 Mode and panels). `mode.review` (Alt+R)
 * toggles Canvas and Review from anywhere in the Project frame. The reader's
 * own keys (J/→, K/←, Esc) are dispatched by `ReviewMode` while it is open, so
 * they never reach the canvas; they are listed here for the shortcuts dialog.
 * `canvas.review` (R) is the selection's Review, in `selection.ts`.
 */
export const reviewCommands = [
  {
    id: "mode.review",
    labelKey: "mode.review",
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
] as const satisfies readonly CommandSpec[];
