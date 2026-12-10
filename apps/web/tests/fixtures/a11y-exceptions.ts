import type { A11yException } from "./a11y";

/**
 * Accepted violations, each tied to an element and a reason. A new violation of
 * the same rule elsewhere still fails. Remove an entry when its cause is fixed.
 */

/** WCAG 2.5.3 Label in Name, on controls whose visible text is a live value. */
const LABEL_IN_NAME = "label-content-name-mismatch";

export const AVATAR_INITIALS: A11yException = {
  rule: LABEL_IN_NAME,
  selector: 'button[aria-label="Account menu"]',
  reason:
    "The visible text is the user's initials in a decorative avatar. Naming the button by the initials would read worse than 'Account menu', and no one dictates initials.",
};

export const ZOOM_RESET: A11yException = {
  rule: LABEL_IN_NAME,
  selector: 'button[aria-label="Zoom to 100%"]',
  reason:
    "The button shows the current zoom ('98%') but its action is 'Zoom to 100%', a name unit tests and the keymap share. Follow-up: name it '98%, zoom to 100%'.",
};

/** Exceptions for the app shell, the workbench chrome included. */
export const SHELL_EXCEPTIONS: readonly A11yException[] = [
  AVATAR_INITIALS,
  ZOOM_RESET,
];
