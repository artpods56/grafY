"use client";

import {
  FileText,
  Image as ImageIcon,
  Layers,
  Map as MapIcon,
  Table2,
} from "lucide-react";

/**
 * An unframed icon matched to an artifact type's family, shared by the Steps
 * panel's output rows and the Stage's source picker, so the same artifact
 * wears the same mark wherever it is listed.
 */
export function ArtifactTypeIcon({
  artifactType,
  isList = false,
  size = 13,
}: {
  readonly artifactType: string;
  readonly isList?: boolean;
  readonly size?: number;
}) {
  const lowered = artifactType.toLowerCase();
  if (
    lowered.includes("image") ||
    lowered.includes("jpeg") ||
    lowered.includes("png") ||
    lowered.includes("webp")
  ) {
    return <ImageIcon size={size} />;
  }
  if (
    lowered.includes("table") ||
    lowered.includes("csv") ||
    lowered.includes("sheet")
  ) {
    return <Table2 size={size} />;
  }
  if (
    lowered.includes("geo") ||
    lowered.includes("map") ||
    lowered.includes("feature")
  ) {
    return <MapIcon size={size} />;
  }
  if (isList) return <Layers size={size} />;
  return <FileText size={size} />;
}
