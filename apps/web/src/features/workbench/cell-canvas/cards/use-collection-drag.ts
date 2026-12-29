import * as React from "react";

import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import type { CollectionCardMemberSpec } from "../cell-contracts";
import { stopCardDrag } from "./CellOperatorCard";
import { reduceCollectionDrag } from "./collection-drag";

const MEMBER_TYPE = "application/x-grafy-collection-member";

function dropTarget(event: React.DragEvent, index: number) {
  const rect = event.currentTarget.getBoundingClientRect();
  const above = event.clientY < rect.top + rect.height / 2;
  return { index, side: above ? "above" : "below" } as const;
}

export function useCollectionDrag(
  members: readonly CollectionCardMemberSpec[],
  enabled: boolean,
) {
  // The target handles the drop, but the source row owns focus and its plug ID.
  const moveSource = React.useRef<(to: number) => void>(null);
  const [drag, dispatch] = useEffectReducer(
    reduceCollectionDrag,
    { kind: "idle" },
    ({ to }) => moveSource.current?.(to),
    { flush: "sync" },
  );
  const active =
    enabled && drag.kind === "dragging" && members[drag.from]?.id === drag.id
      ? drag
      : null;

  // A remote removal may detach the source before the browser fires dragend.
  React.useEffect(() => {
    if (drag.kind === "dragging" && !active) dispatch({ type: "end" });
  }, [active, drag.kind, dispatch]);

  function handleProps(
    member: CollectionCardMemberSpec,
    from: number,
  ): React.HTMLAttributes<HTMLSpanElement> | undefined {
    if (!enabled) return;
    return {
      draggable: true,
      title: `${member.label} · Drag to reorder`,
      onPointerDown(event) {
        if (event.pointerType === "mouse" && event.button === 0)
          stopCardDrag(event);
      },
      onDragStart(event) {
        event.stopPropagation();
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(MEMBER_TYPE, member.id);
        dispatch({ type: "start", id: member.id, from });
      },
      // Native dragend also covers Escape and drops outside this collection.
      onDragEnd() {
        dispatch({ type: "end" });
      },
    };
  }

  function rowProps(
    index: number,
  ): React.HTMLAttributes<HTMLDivElement> | undefined {
    if (!active) return;
    return {
      onDragOver(event) {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        dispatch({ type: "over", target: dropTarget(event, index) });
      },
      onDragLeave(event) {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        dispatch({ type: "leave", index });
      },
      onDrop(event) {
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: "drop", target: dropTarget(event, index) });
      },
    };
  }
  return { active, handleProps, rowProps, moveSource };
}
