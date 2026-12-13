/**
 * How wide a pane must be before the review bar moves up into its header.
 *
 * The figures are the widths, in px, of what shares that one 36px row, measured
 * at the kit's `xs` step and 11px type and rounded up. The row reserves room for
 * every control the bar can show (Save, Reset, Candidates), not only the ones
 * shown now, so approving the first row does not push the bar back down a row.
 */
const HEADER_FRAME = 16 + 4 * 8; // padding, and the gaps and rule between parts
const TITLE = 140; // the step's title, which ellipsizes past this
const WINDOW_CONTROLS = 3 * 28; // Follow, maximize, ⋯
const TABLE_TOOLS = 3 * 26; // Show on canvas, columns, download
const LIVE_TOOL = 150; // the Graph step run on the active row
const OPEN_MAP_BESIDE = 130;

const FILTER = 124; // the select at its sm step, "Pending (112)"
const SEARCH = 124;
const PAGER = 92;
const READ_GAPS = 3 * 4;

const NOTE = 26;
const RESET = 26;
const CANDIDATES = 56;
const REJECT = 76;
const APPROVE = 120;
const SAVE = 170; // "12 unsaved" and "Save & update"
const DECIDE_GAPS = 6 * 4;

export interface ReviewBarFoldInput {
  /** The phone frame: its 44px targets do not fit a 36px header. */
  readonly compact: boolean;
  /** Without edit rights the bar has no decision buttons. */
  readonly canEdit: boolean;
  /** The header carries "Open map beside". */
  readonly openMapBeside: boolean;
}

/**
 * The narrowest pane that holds the title, the review bar and the header's own
 * tools on one row, or `null` when the bar always keeps its own row.
 */
export function reviewBarFoldWidth({
  compact,
  canEdit,
  openMapBeside,
}: ReviewBarFoldInput): number | null {
  if (compact) return null;
  const header =
    HEADER_FRAME +
    TITLE +
    WINDOW_CONTROLS +
    TABLE_TOOLS +
    LIVE_TOOL +
    (openMapBeside ? OPEN_MAP_BESIDE : 0);
  const read = FILTER + SEARCH + PAGER + READ_GAPS;
  const decide = canEdit
    ? NOTE + RESET + CANDIDATES + REJECT + APPROVE + SAVE + DECIDE_GAPS
    : NOTE + CANDIDATES;
  return header + read + decide;
}
