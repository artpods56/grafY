"use client";

import * as stylex from "@stylexjs/stylex";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

/** What a Project with no Graph in it shows where the canvas would be. */
const styles = stylex.create({
  panel: {
    position: "absolute",
    zIndex: 20,
    inset: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
    padding: "24px",
    textAlign: "center",
    backgroundColor: tokens.colorBg,
    color: tokens.colorText,
  },
  title: { fontSize: "15px", fontWeight: 600 },
});

export interface EmptyProjectPanelProps {
  /** Whether the Project room takes commands now. */
  canAdd: boolean;
  onAddGraph: () => void;
}

export function EmptyProjectPanel({
  canAdd,
  onAddGraph,
}: EmptyProjectPanelProps) {
  return (
    <div role="status" {...stylex.props(styles.panel)}>
      <p {...stylex.props(styles.title)}>{t("canvas.emptyProject")}</p>
      <Button
        type="button"
        variant="primary"
        size="sm"
        disabled={!canAdd}
        title={canAdd ? undefined : t("canvas.emptyProject.paused")}
        xstyle={phoneTouch.rail}
        onClick={onAddGraph}
      >
        <Plus size={13} />
        {t("canvas.create")}
      </Button>
    </div>
  );
}
