"use client";

import type { ArtifactRef } from "@/lib/api";

import type { ArtifactViewerInteractionContext } from "../../artifacts/artifact-interactions";
import { InlineTableEditor } from "../../artifacts/artifact-renderers/table/inline-table-editor";

type Props = {
  workspaceId: string;
  artifact: ArtifactRef;
  plateHeight: number;
  selected: boolean;
  focused?: boolean;
  interactive?: boolean;
  interaction?: ArtifactViewerInteractionContext;
  canEditInline: boolean;
  editing?: boolean;
  onEditingChange: (editing: boolean) => void;
  onSaveArtifact: (nextRef: ArtifactRef) => void;
};

export function InlineTableArtifact({
  workspaceId,
  artifact,
  plateHeight,
  selected,
  focused,
  interactive = true,
  interaction,
  canEditInline,
  editing = false,
  onEditingChange,
  onSaveArtifact,
}: Props) {
  return (
    <InlineTableEditor
      workspaceId={workspaceId}
      artifact={artifact}
      surface="canvas"
      plateHeight={plateHeight}
      selected={selected}
      focused={focused}
      interactive={interactive}
      interaction={interaction}
      canEdit={canEditInline}
      editing={editing}
      onEditingChange={onEditingChange}
      onSaveArtifact={onSaveArtifact}
    />
  );
}
