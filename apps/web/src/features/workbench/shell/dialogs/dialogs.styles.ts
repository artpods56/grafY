import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

/** The small frame dialogs: a message or one field, then a row of actions. */
export const frameDialogStyles = stylex.create({
  form: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space4,
  },
  message: {
    textWrap: "pretty",
    overflowWrap: "anywhere",
    margin: 0,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorText,
    lineHeight: 1.5,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: tokens.space2,
  },
  linkRow: {
    display: "flex",
    gap: tokens.space2,
    alignItems: "center",
  },
  linkInput: {
    flex: 1,
    minWidth: 0,
  },
});
