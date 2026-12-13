import { describe, expect, it } from "vitest";

import {
  EMPTY_PLACE_CANDIDATES,
  findPlaceCandidateRow,
  isRateLimitError,
  numberPlaceCandidateRows,
  parsePlaceCandidates,
  placeCandidateRowsToPins,
  type PlaceCandidateRow,
} from "./place-candidates-model";

/** A `geo.place_candidates@1` body as the gis plugin writes one. */
function payload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    source: "GeoNames",
    query: "Городище",
    near: { lon: 24.9375, lat: 50.5142 },
    candidates: [
      {
        id: "geonames:706486",
        label: "Городище",
        lon: 24.9375,
        lat: 50.5142,
        distance_km: 0.4,
        matched_by: ["name", "near"],
        detail: "Ukraine, Ivano-Frankivs'k",
        attributes: { country_code: "UA", population: 1200 },
      },
      {
        id: "geonames:691543",
        label: "Городище",
        lon: 25.0036,
        lat: 50.55,
        distance_km: 7.9,
        matched_by: ["name"],
        detail: null,
        attributes: {},
      },
      {
        id: "geonames:466617",
        label: "Hrobyshche",
        lon: 25.4,
        lat: 50.9,
        distance_km: null,
        matched_by: ["near"],
        detail: "village",
        attributes: { feature_class: "P" },
      },
    ],
    ...overrides,
  };
}

const CANDIDATE = {
  id: "geonames:1",
  label: "Городище",
  lon: 24.9,
  lat: 50.5,
};

function withCandidate(candidate: unknown): readonly PlaceCandidateRow[] {
  return parsePlaceCandidates({
    source: "GeoNames",
    query: "Городище",
    near: null,
    candidates: [candidate],
  }).rows;
}

describe("parsePlaceCandidates", () => {
  it("reads every field of a well-formed payload by its schema name", () => {
    const parsed = parsePlaceCandidates(payload());
    expect(parsed.source).toBe("GeoNames");
    expect(parsed.query).toBe("Городище");
    expect(parsed.near).toEqual({ lon: 24.9375, lat: 50.5142 });
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows[0]).toEqual({
      index: 1,
      id: "geonames:706486",
      label: "Городище",
      source: "GeoNames",
      lon: 24.9375,
      lat: 50.5142,
      distanceKm: 0.4,
      matchedBy: "both",
      detail: "Ukraine, Ivano-Frankivs'k",
      attributes: { country_code: "UA", population: 1200 },
    });
  });

  it("numbers rows from 1 and keeps the lookup's ranking", () => {
    const rows = parsePlaceCandidates(payload()).rows;
    expect(rows.map((row) => row.index)).toEqual([1, 2, 3]);
    expect(rows.map((row) => row.id)).toEqual([
      "geonames:706486",
      "geonames:691543",
      "geonames:466617",
    ]);
  });

  it("collapses matched_by into one word", () => {
    const matched = (matchedBy: unknown) =>
      withCandidate({ ...CANDIDATE, matched_by: matchedBy })[0]?.matchedBy;
    expect(matched(["name", "near"])).toBe("both");
    expect(matched(["near", "name"])).toBe("both");
    expect(matched(["name"])).toBe("name");
    expect(matched(["near"])).toBe("near");
  });

  it("leaves matched_by empty when it names no match this module knows", () => {
    const matched = (matchedBy: unknown) =>
      withCandidate({ ...CANDIDATE, matched_by: matchedBy })[0]?.matchedBy;
    expect(matched([])).toBeNull();
    expect(matched(["fuzzy"])).toBeNull();
    expect(matched("name")).toBeNull();
    expect(matched(undefined)).toBeNull();
    // An added match kind does not make the one it also reported untrue.
    expect(matched(["name", "fuzzy"])).toBe("name");
  });

  it("reports no distance when the payload has none or an impossible one", () => {
    const distance = (distance: unknown) =>
      withCandidate({ ...CANDIDATE, distance_km: distance })[0]?.distanceKm;
    expect(distance(null)).toBeNull();
    expect(distance(undefined)).toBeNull();
    expect(distance("3")).toBeNull();
    expect(distance(-1)).toBeNull();
    expect(distance(Number.NaN)).toBeNull();
    expect(distance(Number.POSITIVE_INFINITY)).toBeNull();
    expect(distance(0)).toBe(0);
  });

  it("reads detail and attributes defensively", () => {
    expect(withCandidate({ ...CANDIDATE, detail: "  " })[0]?.detail).toBeNull();
    expect(withCandidate({ ...CANDIDATE, detail: 7 })[0]?.detail).toBeNull();
    expect(
      withCandidate({ ...CANDIDATE, detail: " village " })[0]?.detail,
    ).toBe("village");
    expect(withCandidate({ ...CANDIDATE })[0]?.attributes).toEqual({});
    expect(
      withCandidate({ ...CANDIDATE, attributes: [] })[0]?.attributes,
    ).toEqual({});
    expect(
      withCandidate({ ...CANDIDATE, attributes: { fcode: "PPL" } })[0]
        ?.attributes,
    ).toEqual({ fcode: "PPL" });
  });

  it("drops a candidate it cannot draw or choose", () => {
    const dropped = (candidate: unknown) => withCandidate(candidate).length;
    expect(dropped(CANDIDATE)).toBe(1);
    expect(dropped({ ...CANDIDATE, id: "" })).toBe(0);
    expect(dropped({ ...CANDIDATE, id: "   " })).toBe(0);
    expect(dropped({ ...CANDIDATE, id: 466617 })).toBe(0);
    expect(dropped({ ...CANDIDATE, label: "" })).toBe(0);
    expect(dropped({ ...CANDIDATE, label: null })).toBe(0);
    expect(dropped({ ...CANDIDATE, lon: "24.9" })).toBe(0);
    expect(dropped({ ...CANDIDATE, lat: Number.NaN })).toBe(0);
    expect(dropped({ ...CANDIDATE, lon: 181 })).toBe(0);
    expect(dropped({ ...CANDIDATE, lon: -181 })).toBe(0);
    expect(dropped({ ...CANDIDATE, lat: 90.5 })).toBe(0);
    expect(dropped("Городище")).toBe(0);
    // A coordinate at the limit is still a place.
    expect(dropped({ ...CANDIDATE, lon: -180, lat: -90 })).toBe(1);
  });

  it("keeps the usable candidates of a partial payload", () => {
    const parsed = parsePlaceCandidates({
      source: "GeoNames",
      candidates: [CANDIDATE, { label: "no id" }, CANDIDATE],
    });
    expect(parsed.rows.map((row) => row.index)).toEqual([1, 2]);
    expect(parsed.query).toBeNull();
    expect(parsed.near).toBeNull();
  });

  it("trims the identity it prints", () => {
    const row = withCandidate({
      ...CANDIDATE,
      id: " geonames:1 ",
      label: " Городище ",
    })[0];
    expect(row?.id).toBe("geonames:1");
    expect(row?.label).toBe("Городище");
  });

  it("answers with nothing for a payload that is not geo.place_candidates@1", () => {
    for (const value of [
      null,
      undefined,
      [],
      "GeoNames",
      7,
      {},
      { candidates: "Городище" },
      { candidates: {} },
    ]) {
      expect(parsePlaceCandidates(value)).toEqual(EMPTY_PLACE_CANDIDATES);
    }
  });

  it("treats a blank source and query as absent", () => {
    const parsed = parsePlaceCandidates({
      source: "   ",
      query: "  ",
      candidates: [CANDIDATE],
    });
    expect(parsed.source).toBe("");
    expect(parsed.query).toBeNull();
    expect(parsed.rows[0]?.source).toBe("");
  });

  it("drops a near point that is not a WGS84 coordinate", () => {
    expect(
      parsePlaceCandidates({ candidates: [], near: { lon: 200, lat: 1 } }).near,
    ).toBeNull();
    expect(
      parsePlaceCandidates({ candidates: [], near: [1, 2] }).near,
    ).toBeNull();
    expect(
      parsePlaceCandidates({ candidates: [], near: { lat: 1 } }).near,
    ).toBeNull();
    expect(
      parsePlaceCandidates({ candidates: [], near: { lon: 0, lat: 0 } }).near,
    ).toEqual({ lon: 0, lat: 0 });
  });
});

describe("placeCandidateRowsToPins", () => {
  it("numbers one pin per row, in row order", () => {
    const rows = parsePlaceCandidates(payload()).rows;
    const pins = placeCandidateRowsToPins(rows);
    expect(pins).toHaveLength(rows.length);
    expect(pins.map((pin) => pin.index)).toEqual([1, 2, 3]);
    expect(pins.map((pin) => pin.number)).toEqual(["1", "2", "3"]);
    expect(pins.map((pin) => pin.id)).toEqual(rows.map((row) => row.id));
    expect(pins.map((pin) => pin.lon)).toEqual(rows.map((row) => row.lon));
    expect(pins[0]).toMatchObject({
      source: "GeoNames",
      distanceKm: 0.4,
      label: "Городище",
    });
  });

  it("keeps a row and its pin the same number after a filtered subset", () => {
    const rows = parsePlaceCandidates(payload()).rows;
    const named = rows.filter((row) => row.matchedBy !== "near");
    expect(placeCandidateRowsToPins(named).map((pin) => pin.index)).toEqual([
      1, 2,
    ]);
  });

  it("makes no pin from no rows", () => {
    expect(placeCandidateRowsToPins([])).toEqual([]);
  });
});

describe("numberPlaceCandidateRows", () => {
  it("renumbers a filtered or re-sorted subset from 1", () => {
    const rows = parsePlaceCandidates(payload()).rows;
    const reversed = numberPlaceCandidateRows([...rows].reverse());
    expect(reversed.map((row) => row.index)).toEqual([1, 2, 3]);
    expect(reversed[0]?.id).toBe("geonames:466617");
    // Renumbering keeps every other field.
    expect(reversed[2]).toMatchObject({
      id: "geonames:706486",
      matchedBy: "both",
      detail: "Ukraine, Ivano-Frankivs'k",
    });
  });

  it("hands back rows that are already numbered untouched", () => {
    const rows = parsePlaceCandidates(payload()).rows;
    const again = numberPlaceCandidateRows(rows);
    expect(again.map((row) => row.index)).toEqual([1, 2, 3]);
    expect(again[0]).toBe(rows[0]);
  });
});

describe("findPlaceCandidateRow", () => {
  it("finds the row a pin click names", () => {
    const rows = parsePlaceCandidates(payload()).rows;
    expect(findPlaceCandidateRow(rows, "geonames:691543")?.index).toBe(2);
    expect(findPlaceCandidateRow(rows, "geonames:000000")).toBeNull();
  });
});

describe("isRateLimitError", () => {
  it("reads a GeoNames credit limit from the sentence the node raises", () => {
    expect(
      isRateLimitError(
        "step_reported",
        "GeoNames hourly credit limit reached for this account. Try again later.",
      ),
    ).toBe(true);
    expect(
      isRateLimitError(
        "step_reported",
        "GeoNames daily credit limit reached for this account. Try again later.",
      ),
    ).toBe(true);
    expect(
      isRateLimitError(
        null,
        "GeoNames weekly credit limit reached for this account. Try again later.",
      ),
    ).toBe(true);
  });

  it("reads a limit from a structured code with no sentence to parse", () => {
    for (const code of [
      "rate_limit",
      "RATE-LIMIT",
      " too_many_requests ",
      "credit_limit",
      "quota_exceeded",
      "429",
    ]) {
      expect(isRateLimitError(code, null), code).toBe(true);
    }
  });

  it("reads an HTTP refusal by its status", () => {
    expect(isRateLimitError(null, "GeoNames returned HTTP 429")).toBe(true);
    expect(isRateLimitError(null, "Too Many Requests")).toBe(true);
  });

  it("keeps every other failure a plain failure", () => {
    expect(
      isRateLimitError("key_rejected", "GeoNames rejected the account."),
    ).toBe(false);
    expect(
      isRateLimitError("provider_unavailable", "Could not reach GeoNames"),
    ).toBe(false);
    expect(
      isRateLimitError("step_reported", "Give a place name to look up."),
    ).toBe(false);
    expect(isRateLimitError(null, "The tool call failed (HTTP 500).")).toBe(
      false,
    );
    expect(isRateLimitError(null, null)).toBe(false);
    expect(isRateLimitError("   ", null)).toBe(false);
    expect(isRateLimitError("internal", "")).toBe(false);
  });
});
