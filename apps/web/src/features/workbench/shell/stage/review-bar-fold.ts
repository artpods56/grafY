/**
 * How wide a pane must be before the review bar moves up into its header.
 *
 * The figures are the widths, in px, of what shares that one 36px row, measured
 * in the browser at the kit's `xs` step and 11px type and rounded up. The row
 * reserves room for every control the bar can show in its state (Reset, the
 * rule before Save, Save with a three-digit count), not only the ones shown
 * now, so deciding the first row does not push the bar back down a row. Up there the row filter opens in a
 * popover, so typing in it never changes the row's width either.
 *
 * A filtered meter ("Verified 120") is up to 20px wider than the pending one
 * ("124/236"); the title gives that back, ellipsizing from `TITLE` down to the
 * 64px `PaneShell` keeps for it.
 */
// Padding, the gaps between the six parts, and the rules either side of the tools.
const HEADER_FRAME = 16 + 5 * 8 + 2;
const TITLE = 72; // the step's title, which ellipsizes past this
const WINDOW_CONTROLS = 54; // maximize, ⋯
const TABLE_TOOLS = 70; // Show on canvas, columns, download
const LIVE_TOOL = 150; // the Graph step to run on the active row
const OPEN_MAP_BESIDE = 128;

const BAR_FRAME = 4; // the gap between the bar's halves
const PROGRESS = 124; // meter and "124/236"
const PROGRESS_COMPLETE = 140; // meter and "✓ Complete"
const DIVIDER = 1; // between the meter and the queue
const SEARCH = 22; // the icon; the field opens in a popover
const PAGER = 92;
const READ_GAPS = 3 * 4;

const NOTE = 22;
const RESET = 22;
const CANDIDATES = 44;
const REJECT = 72; // "✕ Reject" (shortcut lives in the hover tooltip)
const APPROVE = 83; // "✓ Approve" (shortcut lives in the hover tooltip)
const SAVE_RULE = 9; // the rule between the row's decisions and Save
const SAVE = 132; // "● Save & update 123", secondary
const SAVE_COMPLETE = 134; // the same in the primary's heavier type
const GAP = 4;

export interface ReviewBarFoldInput {
  /** The phone frame: its 44px targets do not fit a 36px header. */
  readonly compact: boolean;
  /** Without edit rights the bar has no decision buttons. */
  readonly canEdit: boolean;
  /** The header carries "Open map beside". */
  readonly openMapBeside: boolean;
  /** Every row is decided: the bar is the meter and Save, nothing per row. */
  readonly reviewComplete: boolean;
  /** Rows pick among candidates, so the bar may show the Candidates button. */
  readonly candidates: boolean;
  /** The header offers a Graph step to run on the active row, or one runs. */
  readonly liveTool: boolean;
}

/**
 * The narrowest pane that holds the title, the review bar and the header's own
 * tools on one row, or `null` when the bar always keeps its own row.
 */
export function reviewBarFoldWidth({
  compact,
  canEdit,
  openMapBeside,
  reviewComplete,
  candidates,
  liveTool,
}: ReviewBarFoldInput): number | null {
  if (compact) return null;
  const header =
    HEADER_FRAME +
    TITLE +
    WINDOW_CONTROLS +
    TABLE_TOOLS +
    (liveTool ? LIVE_TOOL : 0) +
    (openMapBeside ? OPEN_MAP_BESIDE : 0);
  if (reviewComplete) {
    return (
      header +
      BAR_FRAME +
      PROGRESS_COMPLETE +
      (canEdit ? GAP + SAVE_COMPLETE : 0)
    );
  }
  const read = PROGRESS + DIVIDER + SEARCH + PAGER + READ_GAPS;
  const rowTools = NOTE + (candidates ? GAP + CANDIDATES : 0);
  // Reset, Reject, Approve, the rule and Save each sit one gap on.
  const decide = canEdit
    ? rowTools + RESET + REJECT + APPROVE + SAVE_RULE + SAVE + 5 * GAP
    : rowTools;
  return header + BAR_FRAME + read + decide;
}
