"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Menu, MenuTrigger } from "@/components/ui/menu";
import { t } from "@/lib/i18n";
import { GraphMenu } from "./GraphMenu";
import { viewBarStyles as s } from "./project-bar.styles";
import type { GraphMenuModel } from "./use-graph-menu";

export type WorkbenchMode = "canvas" | "view";

/** Keep both destinations in place when the first view is saved. */
export function ModeSwitch({
  mode,
  onChange,
  graphMenu,
  viewsMenu,
  dirtyReason,
}: {
  readonly mode: WorkbenchMode;
  readonly onChange: (mode: WorkbenchMode) => void;
  readonly graphMenu?: GraphMenuModel | null;
  readonly viewsMenu?: React.ReactNode;
  readonly dirtyReason?: string | null;
}) {
  const canvas = mode === "canvas";
  const views = (
    <Button
      variant="ghost"
      size="sm"
      pressed={!canvas}
      data-view-picker=""
      xstyle={[s.tab, !canvas && s.activeTab]}
      onClick={viewsMenu ? undefined : () => onChange("view")}
    >
      {t("mode.views.label")}
      {viewsMenu ? <ChevronDown size={13} aria-hidden="true" /> : null}
    </Button>
  );
  return (
    <div role="group" aria-label={t("mode.label")} {...stylex.props(s.modes)}>
      <span {...stylex.props(s.mode, canvas && s.current)}>
        <Button
          variant="ghost"
          size="sm"
          pressed={canvas}
          data-view-canvas=""
          disabled={Boolean(dirtyReason)}
          title={dirtyReason ?? undefined}
          onClick={() => onChange("canvas")}
          xstyle={[s.tab, graphMenu && s.splitTab, canvas && s.activeTab]}
        >
          {t("mode.canvas")}
        </Button>
        {graphMenu ? <GraphMenu menu={graphMenu} inline /> : null}
      </span>
      <span {...stylex.props(s.mode, !canvas && s.current)}>
        {viewsMenu ? (
          <Menu>
            <MenuTrigger render={views} />
            {viewsMenu}
          </Menu>
        ) : (
          views
        )}
      </span>
    </div>
  );
}
