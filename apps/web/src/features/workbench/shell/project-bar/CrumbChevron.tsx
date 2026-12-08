import * as stylex from "@stylexjs/stylex";
import { ChevronRight } from "lucide-react";

import { projectBarStyles as s } from "./project-bar.styles";

/** The chevron left of each crumb: `›` at rest, turned down while its menu is open. */
export function CrumbChevron({ open }: { open: boolean }) {
  return (
    <ChevronRight
      size={14}
      aria-hidden="true"
      {...stylex.props(s.crumbChevron, open && s.crumbChevronOpen)}
    />
  );
}
