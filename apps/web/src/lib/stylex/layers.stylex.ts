import * as stylex from "@stylexjs/stylex";

/**
 * The shell's z-order contract, lowest first.
 *
 * Base UI portals every popup to `body`, so z-index alone orders them. Menus,
 * selects and tooltips open from inside dialogs, Settings and the focus view,
 * so popups sit above modal.
 *
 * Core canvas values are not listed here and do not move: the focus view and the
 * pipe inspector (60), contextual discovery (40, or 85 at 620px and below), the
 * Library tree menu (100), and the feedback picker (2147483000).
 */
export const layers = stylex.defineConsts({
  /** The starter, the canvas dock and the zoom control. */
  canvasChrome: 10,
  /**
   * The docked panel: above the canvas it sits beside, under the activity bar
   * it slides out from behind, so its contents never paint over the bar.
   */
  dockedPanel: 15,
  /** Bars and the room banner. */
  frame: 20,
  /** The medium-tier overlay panel, sheets, the run strip, the selection action bar. */
  overlayPanel: 30,
  /** The notice host. */
  notices: 40,
  /** The kit Dialog and Settings; equal to the focus view's fixed 60. */
  modal: 60,
  /** The feedback button drawn above a modal backdrop. */
  feedbackAboveModal: 70,
  /** The kit Menu, Select, Popover and Tooltip. */
  popups: 80,
  /** The two existing overrides that must clear a dialog's own popups. */
  popupsAboveDialog: 110,
});
