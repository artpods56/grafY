"use client";

import * as stylex from "@stylexjs/stylex";
import { Cable, Layers, LayoutGrid } from "lucide-react";

import { Button } from "@/components/ui/button";

import {
  canvasChromeProps,
  fitClearanceProps,
} from "../canvas-host/canvas-dom-contract";
import { toolbarStyles as s } from "./toolbar.styles";

export interface SelectionBarProps {
  /** Every selected card: nodes, artifact cards and agents. */
  selectedNodeCount: number;
  /** Whether this person may edit the open Graph now. */
  authoringEnabled: boolean;

  /**
   * Whether the catalog has the collection operator. With it, Collect makes a
   * collection; without it, Collect puts artifacts in an ordered sequence.
   */
  collectionMode: boolean;
  /** Selected cards a collection can gather (collection mode). */
  collectionSourceCount: number;
  collectionDisabledReason: string | null;
  /** Whether the selection can become a sequence (sequence mode). */
  collectsIntoSequence: boolean;
  /** Whether the selected artifacts' values are all known (sequence mode). */
  sequenceValuesKnown: boolean;
  /** Selected artifact cards with a known value (sequence mode). */
  sequenceArtifactCount: number;
  groupingDisabledReason: string | null;
  onCollect: () => void;

  /** The one selected card whose ports Connect names, on a phone. */
  connectCardId: string | null;
  onConnect: (cardId: string) => void;

  /** Selected foreground cards; Tidy up shows from two. */
  selectedForegroundCount: number;
  canTidySelection: boolean;
  onTidySelection: () => void;
}

/**
 * The bar at the top centre of the canvas that acts on a multi-selection:
 * Collect, Connect and Tidy up. It draws nothing when none of them applies.
 */
export function SelectionBar({
  selectedNodeCount,
  authoringEnabled,
  collectionMode,
  collectionSourceCount,
  collectionDisabledReason,
  collectsIntoSequence,
  sequenceValuesKnown,
  sequenceArtifactCount,
  groupingDisabledReason,
  onCollect,
  connectCardId,
  onConnect,
  selectedForegroundCount,
  canTidySelection,
  onTidySelection,
}: SelectionBarProps) {
  const showCollect = collectionMode
    ? collectionSourceCount > 1
    : collectsIntoSequence;
  const showTidy = selectedForegroundCount > 1;
  if (!showCollect && !showTidy && !connectCardId) return null;

  return (
    <div
      {...canvasChromeProps}
      {...fitClearanceProps}
      {...stylex.props(s.selectionToolbar, s.cellSelectionToolbar)}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <span {...stylex.props(s.selectionLabel)}>
        {selectedNodeCount} selected
      </span>
      <span aria-hidden="true" {...stylex.props(s.selectionDivider)} />
      {collectionMode ? (
        collectionSourceCount > 1 ? (
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={!authoringEnabled || Boolean(collectionDisabledReason)}
            title={
              collectionDisabledReason ??
              `Collect ${collectionSourceCount} selected artifacts into one collection`
            }
            xstyle={s.dockTouch}
            onClick={onCollect}
          >
            <Layers size={13} />
            Collect
          </Button>
        ) : null
      ) : collectsIntoSequence ? (
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={
            !sequenceValuesKnown ||
            !authoringEnabled ||
            Boolean(groupingDisabledReason)
          }
          title={
            groupingDisabledReason ??
            (sequenceValuesKnown
              ? sequenceArtifactCount === 1
                ? "Put this artifact in a sequence"
                : `Collect ${sequenceArtifactCount} selected artifacts into an ordered sequence`
              : "Select artifacts of the same type to collect")
          }
          xstyle={s.dockTouch}
          onClick={onCollect}
        >
          <Layers size={13} />
          Collect
        </Button>
      ) : null}
      {connectCardId ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          title="Connect a port on this card by name"
          xstyle={s.dockTouch}
          onClick={() => onConnect(connectCardId)}
        >
          <Cable size={13} />
          Connect
        </Button>
      ) : null}
      {showTidy ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!canTidySelection}
          title="Resize and arrange the selected cards left to right"
          xstyle={s.dockTouch}
          onClick={onTidySelection}
        >
          <LayoutGrid size={13} />
          Tidy up
        </Button>
      ) : null}
    </div>
  );
}
