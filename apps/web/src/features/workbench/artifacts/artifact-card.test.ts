import { describe, expect, it } from "vitest";

import type { ArtifactRef, ArtifactTypeSpec } from "@/lib/api";

import {
  artifactCardContract,
  artifactCardContractTooltip,
  artifactCardValue,
  canMergeIntoCard,
  cardArtifactRefs,
  collectArtifactCardRefs,
  isGeoJsonFileArtifact,
  isGeoMapArtifact,
  isImageArtifact,
  mergedArtifactCardValue,
  moveArtifactCardRef,
  originCarriesCardArtifacts,
  originBelongsToCard,
  presentsArtifacts,
  type ArtifactCardValue,
} from "./artifact-card";

function ref(
  id: string,
  artifactType = "file.jpg",
  schemaVersion = 1,
): ArtifactRef {
  return {
    artifact_id: id,
    artifact_type: artifactType,
    schema_version: schemaVersion,
  };
}

describe("artifact card value", () => {
  it("reads one artifact as a single-item card", () => {
    const single = ref("11111111-1111-1111-1111-111111111111");

    expect(cardArtifactRefs(single)).toEqual([single]);
    expect(artifactCardContract(single, null)).toBe("file.jpg@1");
  });

  it("names the card's contract with the catalog title", () => {
    const single = ref("aaaa");
    const catalog = [
      {
        key: { id: "file.jpg", schema_version: 1 },
        title: "Image file",
      },
    ] as ArtifactTypeSpec[];

    expect(artifactCardContract(single, catalog)).toBe("Image file");
    expect(artifactCardContract(single, null)).toBe("file.jpg@1");
  });

  it("keeps the full type identity in the card's tooltip", () => {
    const single = ref("aaaa");
    const sequence = artifactCardValue([ref("aaaa"), ref("bbbb")]);

    expect(artifactCardContractTooltip(single)).toBe("file.jpg@1");
    expect(artifactCardContractTooltip(sequence)).toBe("List of file.jpg@1");
    expect(artifactCardContractTooltip(null)).toBe("");
  });

  it("reads a sequence as the ordered run it presents", () => {
    const value = artifactCardValue([ref("aaaa"), ref("bbbb")]);

    expect(value).not.toBeNull();
    expect(cardArtifactRefs(value).map((item) => item.artifact_id)).toEqual([
      "aaaa",
      "bbbb",
    ]);
    expect(artifactCardContract(value, null)).toBe("List of file.jpg@1");
  });

  it("preserves a sequence with one remaining item", () => {
    const original = artifactCardValue([ref("first"), ref("second")]);
    const next = artifactCardValue([ref("first")], original);
    expect(next).toMatchObject({ item_refs: [ref("first")] });
    expect(artifactCardContract(next, null)).toBe("List of file.jpg@1");
  });

  it("refuses one card for two artifact types", () => {
    expect(
      artifactCardValue([ref("aaaa"), ref("bbbb", "table.csv")]),
    ).toBeNull();
  });

  it("collects selected cards in canvas reading order and keeps each artifact once", () => {
    const firstSequence = artifactCardValue([ref("first"), ref("second")]);
    if (!firstSequence) throw new Error("Expected a same-type sequence");
    const refs = collectArtifactCardRefs([
      { position: { x: 400, y: 200 }, value: ref("fourth") },
      { position: { x: 300, y: 0 }, value: ref("second") },
      {
        position: { x: 0, y: 0 },
        value: firstSequence,
      },
      { position: { x: 0, y: 200 }, value: ref("third") },
    ]);

    expect(refs?.map((item) => item.artifact_id)).toEqual([
      "first",
      "second",
      "third",
      "fourth",
    ]);
  });

  it("refuses a selected group with mixed types", () => {
    expect(
      collectArtifactCardRefs([
        { position: { x: 0, y: 0 }, value: ref("image") },
        { position: { x: 200, y: 0 }, value: ref("table", "table.data") },
      ]),
    ).toBeNull();
  });

  it("keeps one artifact when the selection names it twice", () => {
    expect(
      collectArtifactCardRefs([
        { position: { x: 0, y: 0 }, value: ref("same") },
        { position: { x: 200, y: 0 }, value: ref("same") },
      ])?.map((item) => item.artifact_id),
    ).toEqual(["same"]);
  });

  it("collects a single artifact so it can be a sequence of one", () => {
    expect(
      collectArtifactCardRefs([
        { position: { x: 0, y: 0 }, value: ref("only") },
      ])?.map((item) => item.artifact_id),
    ).toEqual(["only"]);
    expect(
      artifactCardValue([ref("only")], null, { asSequence: true }),
    ).toMatchObject({
      item_refs: [ref("only")],
    });
  });

  it("keeps one sequence identity across a reorder", () => {
    const original = artifactCardValue([ref("aaaa"), ref("bbbb"), ref("cccc")]);
    const reordered = artifactCardValue(
      moveArtifactCardRef(cardArtifactRefs(original), 2, -2),
      original,
    );

    expect(cardArtifactRefs(reordered).map((item) => item.artifact_id)).toEqual(
      ["cccc", "aaaa", "bbbb"],
    );
    expect(reordered).toMatchObject({
      sequence_id: (original as never as { sequence_id: string }).sequence_id,
    });
  });

  it("clamps a reorder at the ends of the run", () => {
    const refs = [ref("aaaa"), ref("bbbb")];

    expect(
      moveArtifactCardRef(refs, 0, -4).map((item) => item.artifact_id),
    ).toEqual(["aaaa", "bbbb"]);
    expect(
      moveArtifactCardRef(refs, 1, 4).map((item) => item.artifact_id),
    ).toEqual(["aaaa", "bbbb"]);
  });

  it("appends a dropped card's artifacts once, in drop order", () => {
    const target = artifactCardValue([ref("aaaa"), ref("bbbb")]);
    const merged = mergedArtifactCardValue(target, ref("cccc"));

    expect(cardArtifactRefs(merged).map((item) => item.artifact_id)).toEqual([
      "aaaa",
      "bbbb",
      "cccc",
    ]);
    expect(mergedArtifactCardValue(target, ref("aaaa"))).toBeNull();
  });

  it("tells a card that carries artifacts from a viewer that does not", () => {
    expect(presentsArtifacts(ref("aaaa"))).toBe(true);
    expect(presentsArtifacts(null)).toBe(false);
    expect(presentsArtifacts(undefined)).toBe(false);
  });

  it("knows an origin carries what a card presents", () => {
    const card = artifactCardValue([ref("aaaa"), ref("bbbb")]);

    expect(originCarriesCardArtifacts(ref("aaaa"), card)).toBe(true);
    expect(originCarriesCardArtifacts(ref("bbbb"), card)).toBe(true);
    expect(originCarriesCardArtifacts(ref("cccc"), card)).toBe(false);
    expect(originCarriesCardArtifacts(ref("aaaa"), null)).toBe(false);
    const partlyDifferent: ArtifactCardValue = {
      artifact_type: "file.jpg",
      schema_version: 1,
      item_refs: [ref("aaaa"), ref("cccc")],
      ordered: true,
      index_key: "order_index",
    };

    expect(originCarriesCardArtifacts(partlyDifferent, card)).toBe(false);
  });

  it("paints an artifact by its declared type when no content type is known", () => {
    expect(isImageArtifact(ref("aaaa", "file.jpeg"))).toBe(true);
    expect(isImageArtifact(ref("aaaa", "file.tiff"))).toBe(true);
    // A preprocessed virtual raster paints a picture through the scan routes.
    expect(isImageArtifact(ref("aaaa", "image.virtual_raster"))).toBe(true);
    expect(isImageArtifact(ref("aaaa", "file.csv"))).toBe(false);
    expect(isImageArtifact(ref("aaaa", "file.csv"), "image/png")).toBe(true);
    expect(isImageArtifact(ref("aaaa", "geo.map_document"))).toBe(false);
    expect(
      isImageArtifact(
        ref("aaaa", "geo.map_document"),
        "image/tiff; application=geotiff",
      ),
    ).toBe(false);
  });

  it("recognizes a GeoJSON file without changing its file identity", () => {
    const file = ref("upload", "file.geojson");

    expect(isGeoJsonFileArtifact(file)).toBe(true);
    expect(isGeoMapArtifact(file)).toBe(false);
  });

  it.each([
    ["file.geojson", 2],
    ["file.json", 1],
    ["geo.feature_collection", 1],
  ] as const)("excludes %s@%i from GeoJSON file previews", (type, version) => {
    const artifact = ref("other", type, version);

    expect(isGeoJsonFileArtifact(artifact)).toBe(false);
  });

  it("recognizes version 1 GIS artifacts as map cards", () => {
    expect(isGeoMapArtifact(ref("a1", "geo.map_layer"))).toBe(true);
    expect(isGeoMapArtifact(ref("a2", "geo.map_document"))).toBe(true);
    expect(isGeoMapArtifact(ref("a3", "geo.feature_collection"))).toBe(true);
    // The retired raster-scan artifact type paints nothing: its TIFF opens in
    // the TIFF viewer, whose own toggle asks the map for tiles.
    expect(isGeoMapArtifact(ref("a4", "geo.raster_scan"))).toBe(false);
    expect(isGeoMapArtifact(ref("a5", "geo.map_layer", 2))).toBe(false);
    expect(isGeoMapArtifact(ref("a6", "file.tiff"))).toBe(false);
    expect(isGeoMapArtifact(ref("a7", "table.data"))).toBe(false);
  });

  it("will not merge cards of different artifact types", () => {
    expect(
      canMergeIntoCard(
        artifactCardValue([ref("aaaa")]),
        ref("zzzz", "scalar.text"),
      ),
    ).toBe(false);
    expect(
      canMergeIntoCard(artifactCardValue([ref("aaaa")]), ref("zzzz")),
    ).toBe(true);
  });
});

describe("card instance ownership", () => {
  it("keeps identical artifact copies independent", () => {
    const origin = { source_card_ids: ["copy-b"], value: ref("same") };
    expect(originBelongsToCard(origin, "copy-a", ref("same"))).toBe(false);
    expect(originBelongsToCard(origin, "copy-b", ref("same"))).toBe(true);
  });

  it("still resolves legacy origins by value", () => {
    expect(
      originBelongsToCard({ value: ref("same") }, "old-card", ref("same")),
    ).toBe(true);
  });
});
