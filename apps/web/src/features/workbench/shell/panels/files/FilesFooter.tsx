import * as stylex from "@stylexjs/stylex";

import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

const s = stylex.create({
  footer: {
    flexShrink: 0,
    paddingBlock: "6px",
    paddingInline: tokens.space3,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  offline: { color: tokens.colorWarning },
});

/**
 * The foot of *In this project* (§9.1 States): the upload's progress while one
 * runs, "No connection" while offline, else how many files the Project uses.
 * The selection footer ("{n} selected · Use in a step…") arrives with 12b.
 */
export function FilesFooter({
  count,
  uploading,
  offline,
}: {
  readonly count: number;
  readonly uploading: string | null;
  readonly offline: boolean;
}) {
  return (
    <footer
      role="status"
      data-files-footer=""
      {...stylex.props(s.footer, offline ? s.offline : null)}
    >
      {offline
        ? t("files.offline")
        : (uploading ?? t("files.count", { count }))}
    </footer>
  );
}
