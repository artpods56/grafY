"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

const s = stylex.create({
  section: {
    minWidth: 0,
    paddingBottom: tokens.space2,
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    minHeight: "32px",
    paddingInlineEnd: tokens.space1,
  },
  heading: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
  },
  toggle: {
    flex: 1,
    minWidth: 0,
    justifyContent: "flex-start",
    paddingInline: tokens.space1,
    color: tokens.colorTextEmphasis,
    fontWeight: 600,
  },
  staticHeading: { paddingInlineStart: tokens.space2 },
  chevron: { flexShrink: 0, color: tokens.colorMuted },
  open: { transform: "rotate(90deg)" },
  count: {
    color: tokens.colorMuted,
    fontWeight: 400,
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
  },
});

export function ProjectDataGroup({
  kind,
  count,
  filtering,
  action,
  children,
}: {
  kind: "sources" | "results";
  count: number;
  filtering: boolean;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [collapsed, setCollapsed] = React.useState(false);
  const title =
    kind === "sources"
      ? t("files.section.sources")
      : t("files.section.results");
  const content = React.useId();
  // Search temporarily reveals every match, including results in other graphs.
  const canFold = !filtering && count > 0;
  const open = !canFold || !collapsed;
  const heading = (
    <>
      <span>{title}</span>
      {count > 0 ? <span {...stylex.props(s.count)}> {count}</span> : null}
    </>
  );

  return (
    <section
      data-project-group={kind}
      aria-label={title}
      {...stylex.props(s.section)}
    >
      <div {...stylex.props(s.header)}>
        <h3 {...stylex.props(s.heading, !canFold && s.staticHeading)}>
          {canFold ? (
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={open}
              aria-controls={content}
              aria-label={`${title} ${count}`}
              onClick={() => setCollapsed(!collapsed)}
              xstyle={[s.toggle, phoneTouch.on]}
            >
              <ChevronRight
                size={13}
                aria-hidden="true"
                {...stylex.props(s.chevron, open && s.open)}
              />
              {heading}
            </Button>
          ) : (
            heading
          )}
        </h3>
        {action}
      </div>
      <div id={content} hidden={!open}>
        {children}
      </div>
    </section>
  );
}
