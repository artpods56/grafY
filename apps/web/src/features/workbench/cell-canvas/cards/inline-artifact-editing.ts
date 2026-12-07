import type { ArtifactRef } from "@/lib/api";

export interface InlineArtifactProps {
  cardTitle: string;
  workspaceId: string;
  artifact: ArtifactRef;
  plateHeight: number;
  selected: boolean;
  canEditInline: boolean;
  editing?: boolean;
  punched?: boolean;
  onEditingChange?: (editing: boolean) => void;
  onSaveArtifact?: (nextRef: ArtifactRef) => void;
}
