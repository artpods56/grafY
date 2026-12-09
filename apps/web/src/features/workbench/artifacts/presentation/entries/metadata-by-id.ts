import {
  ARTIFACT_PRESENTATION_METADATA,
  type ArtifactPresentationMetadata,
} from "../metadata";

/** The metadata record with this id. Entries spread it so the policy is not copied. */
export function presentationMetadata(id: string): ArtifactPresentationMetadata {
  const found = ARTIFACT_PRESENTATION_METADATA.find((entry) => entry.id === id);
  if (!found) throw new Error(`Missing presentation metadata "${id}"`);
  return found;
}
