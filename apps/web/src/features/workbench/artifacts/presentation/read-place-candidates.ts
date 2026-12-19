/**
 * The one read of a place lookup's answer, for the pinned pane and the one-off
 * lookup alike.
 */

import { type ArtifactRef } from "@/lib/api";
import {
  fetchArtifactJsonPayload,
  getArtifactTablePage,
} from "@/lib/api/artifacts";

import { artifactTypeKey } from "../artifact-type-key";
import {
  EMPTY_PLACE_CANDIDATES,
  parsePlaceCandidates,
  parseTablePlaceCandidates,
  type ParsedPlaceCandidates,
  type TablePageLike,
  type TablePlaceCandidatesOptions,
} from "./place-candidates-model";
import { GEO_PLACE_CANDIDATES, TABLE_DATA } from "./selection-tools";

// The table page route takes at most 100 rows, and rows × columns (25 by
// default) × characters per cell must stay within 2,000,000.
const ROW_LIMIT = 100;
const MAX_CELL_CHARACTERS = 512;

/** A lookup's answer, with the table page it was read from when it was one. */
export interface PlaceCandidatesAnswer {
  readonly candidates: ParsedPlaceCandidates;
  /** The page read, so other column roles can be applied without a fetch. */
  readonly tablePage: TablePageLike | null;
}

/** `options` name what a table page does not carry; the older type has it all. */
export async function readPlaceCandidatesArtifact(
  workspaceId: string,
  ref: ArtifactRef,
  options: TablePlaceCandidatesOptions,
  signal?: AbortSignal,
): Promise<ParsedPlaceCandidates> {
  const answer = await readPlaceCandidatesAnswer(
    workspaceId,
    ref,
    options,
    signal,
  );
  return answer.candidates;
}

/** `readPlaceCandidatesArtifact`, keeping the table page it parsed. */
export async function readPlaceCandidatesAnswer(
  workspaceId: string,
  ref: ArtifactRef,
  options: TablePlaceCandidatesOptions,
  signal?: AbortSignal,
): Promise<PlaceCandidatesAnswer> {
  const typeKey = artifactTypeKey({
    id: ref.artifact_type,
    schema_version: ref.schema_version,
  });
  if (typeKey === artifactTypeKey(GEO_PLACE_CANDIDATES)) {
    return {
      candidates: parsePlaceCandidates(
        await fetchArtifactJsonPayload(workspaceId, ref.artifact_id, signal),
      ),
      tablePage: null,
    };
  }
  if (typeKey !== artifactTypeKey(TABLE_DATA))
    return { candidates: EMPTY_PLACE_CANDIDATES, tablePage: null };
  const page = await getArtifactTablePage(
    workspaceId,
    ref.artifact_id,
    0,
    ROW_LIMIT,
    [],
    MAX_CELL_CHARACTERS,
    signal,
  );
  return {
    candidates: parseTablePlaceCandidates(page, options),
    tablePage: page,
  };
}
