"use client";

import * as stylex from "@stylexjs/stylex";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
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
  body: {
    fontSize: "13px",
    lineHeight: 1.5,
    maxWidth: "380px",
    color: tokens.colorMuted,
  },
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
      <p {...stylex.props(styles.title)}>This Project holds no Graphs.</p>
      <p {...stylex.props(styles.body)}>
        A Graph is the canvas of nodes you compute with. Add one to start
        building here.
      </p>
      <Button
        type="button"
        variant="primary"
        size="sm"
        disabled={!canAdd}
        title={
          canAdd
            ? "Add a Graph to this Project"
            : "Editing is paused until the Project room is ready."
        }
        xstyle={phoneTouch.rail}
        onClick={onAddGraph}
      >
        <Plus size={13} />
        Add a Graph
      </Button>
    </div>
  );
}
