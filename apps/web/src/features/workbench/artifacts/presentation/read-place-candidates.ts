/**
 * The one read of a place lookup's answer, for the pinned pane and the one-off
 * lookup alike.
 */

import {
  fetchArtifactJsonPayload,
  getArtifactTablePage,
  type ArtifactRef,
} from "@/lib/api";

import { artifactTypeKey } from "../artifact-type-key";
import {
  EMPTY_PLACE_CANDIDATES,
  parsePlaceCandidates,
  parseTablePlaceCandidates,
  type ParsedPlaceCandidates,
  type TablePlaceCandidatesOptions,
} from "./place-candidates-model";
import { GEO_PLACE_CANDIDATES, TABLE_DATA } from "./selection-tools";

// The table page route takes at most 100 rows, and rows × columns (25 by
// default) × characters per cell must stay within 2,000,000.
const ROW_LIMIT = 100;
const MAX_CELL_CHARACTERS = 512;

/** `options` name what a table page does not carry; the older type has it all. */
export async function readPlaceCandidatesArtifact(
  workspaceId: string,
  ref: ArtifactRef,
  options: TablePlaceCandidatesOptions,
  signal?: AbortSignal,
): Promise<ParsedPlaceCandidates> {
  const typeKey = artifactTypeKey({
    id: ref.artifact_type,
    schema_version: ref.schema_version,
  });
  if (typeKey === artifactTypeKey(GEO_PLACE_CANDIDATES)) {
    return parsePlaceCandidates(
      await fetchArtifactJsonPayload(workspaceId, ref.artifact_id, signal),
    );
  }
  if (typeKey !== artifactTypeKey(TABLE_DATA)) return EMPTY_PLACE_CANDIDATES;
  const page = await getArtifactTablePage(
    workspaceId,
    ref.artifact_id,
    0,
    ROW_LIMIT,
    [],
    MAX_CELL_CHARACTERS,
    signal,
  );
  return parseTablePlaceCandidates(page, options);
}
