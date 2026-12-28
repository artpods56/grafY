import { describe, expect, it } from "vitest";

import type { RelatedLineageArtifact } from "@/lib/api";

import type { MatchedGraphTool } from "../../artifacts/presentation/selection-tools";

import type { PaneSourceOption } from "./pane-source-options";
import {
  browseStartsCollapsed,
  buildSplitChooserSections,
  moveSplitChooserHighlight,
  relationLabelFor,
  splitChooserEntries,
  splitChooserEntryId,
  type SplitChooserInput,
} from "./split-chooser-model";

function output(
  nodeId: string,
  label: string,
  detail = "Out",
): PaneSourceOption {
  return {
    id: `output:${nodeId}:out`,
    group: "outputs",
    mark: { kind: "artifact", artifactTypeId: "table.data" },
    label,
    detail,
    source: { kind: "output", nodeId, port: "out" },
  };
}

function card(cardId: string, label: string): PaneSourceOption {
  return {
    id: `card:${cardId}`,
    group: "cards",
    mark: { kind: "artifact", artifactTypeId: "geo.map_document" },
    label,
    source: { kind: "card", cardId },
  };
}

function step(nodeId: string, label: string): PaneSourceOption {
  return {
    id: `node:${nodeId}`,
    group: "steps",
    mark: { kind: "settings" },
    label,
    source: { kind: "node", nodeId },
  };
}

function rel(
  artifactId: string,
  overrides: Partial<RelatedLineageArtifact> = {},
): RelatedLineageArtifact {
  return {
    artifact_id: artifactId,
    artifact_type: "table.data",
    relationship: "downstream",
    hops: 1,
    has_record_lineage: true,
    roles: [],
    ...overrides,
  };
}

function tool(nodeId: string, title: string, engine: string | null = null) {
  return {
    nodeId,
    title,
    operatorId: `op.${nodeId}`,
    engineLabel: engine,
    binding: { artifactArgs: [], ephemeralArtifacts: [] },
  } as unknown as MatchedGraphTool;
}

const REGISTER = output("register", "Register");
const MATCHES = output("match", "Match places", "Matches");
const MAP_OUTPUT = output("compose", "Compose map", "Map");
const MAP_CARD = card("map-card", "Settlement map");
const OCR = output("ocr", "OCR places");
const MATCH_STEP = step("match", "Match places");

const ARTIFACTS: Readonly<Record<string, string>> = {
  [REGISTER.id]: "a-register",
  [MATCHES.id]: "a-matches",
  [MAP_OUTPUT.id]: "a-map",
  [MAP_CARD.id]: "a-map",
  [OCR.id]: "a-ocr",
};

function input(overrides: Partial<SplitChooserInput> = {}): SplitChooserInput {
  return {
    originSource: REGISTER.source,
    originArtifactId: "a-register",
    relatedArtifacts: [],
    options: [REGISTER, MATCHES, MAP_OUTPUT, OCR, MAP_CARD, MATCH_STEP],
    openSources: [REGISTER.source],
    artifactIdForOption: (option) => ARTIFACTS[option.id] ?? null,
    matchingTools: [],
    query: "",
    ...overrides,
  };
}

describe("relationLabelFor", () => {
  it("says Linked only when record lineage backs the relation", () => {
    expect(relationLabelFor(rel("x"))).toBe("Linked · Downstream");
    expect(relationLabelFor(rel("x", { has_record_lineage: false }))).toBe(
      "Downstream",
    );
    expect(
      relationLabelFor(
        rel("x", { relationship: "upstream", has_record_lineage: false }),
      ),
    ).toBe("Source");
    expect(relationLabelFor(rel("x", { relationship: "sibling" }))).toBe(
      "Linked · Related",
    );
    expect(
      relationLabelFor({
        ...rel("x"),
        relationship: "linked",
      }),
    ).toBe("Linked");
  });

  it("names the primary role in the words a person reads", () => {
    expect(
      relationLabelFor(
        rel("x", { relationship: "upstream", roles: ["reference"] }),
      ),
    ).toBe("Linked · Source · reference");
    expect(relationLabelFor(rel("x", { roles: ["candidate"] }))).toBe(
      "Linked · Downstream · candidates",
    );
    expect(relationLabelFor(rel("x", { roles: ["decision", "other"] }))).toBe(
      "Linked · Downstream · decisions",
    );
    expect(relationLabelFor(rel("x", { roles: ["custom"] }))).toBe(
      "Linked · Downstream · custom",
    );
  });
});

describe("buildSplitChooserSections", () => {
  it("keeps the backend's ranking and picks the card over the output it shows", () => {
    const sections = buildSplitChooserSections(
      input({
        relatedArtifacts: [
          rel("a-map", { hops: 2 }),
          rel("a-matches"),
          rel("a-ocr", {
            relationship: "sibling",
            has_record_lineage: false,
            hops: 2,
          }),
        ],
      }),
    );
    expect(sections.related.map((item) => item.id)).toEqual([
      MAP_CARD.id,
      MATCHES.id,
      OCR.id,
    ]);
    expect(sections.related[0]).toMatchObject({
      artifactId: "a-map",
      hops: 2,
      hasRecordLineage: true,
      relationLabel: "Linked · Downstream",
      alreadyOpen: false,
    });
    expect(sections.related[2]?.relationLabel).toBe("Related");
    // Nothing is listed twice: the related rows leave the catalog, but the
    // map's output, which the card stood for, stays browsable.
    const browseIds = sections.browse.flatMap((group) =>
      group.items.map((item) => item.option.id),
    );
    expect(browseIds).toEqual([REGISTER.id, MAP_OUTPUT.id, MATCH_STEP.id]);
    expect(sections.browse.map((group) => group.id)).toEqual([
      "outputs",
      "steps",
    ]);
    expect(sections.totalMatchCount).toBe(6);
  });

  it("moves plumbing behind what a person opens, keeping each tier's order", () => {
    const sections = buildSplitChooserSections(
      input({
        relatedArtifacts: [
          rel("a-ocr", { artifact_type: "geo.map_layer" }),
          rel("a-matches", { artifact_type: "scalar.text" }),
          rel("a-map", { artifact_type: "geo.map_document" }),
        ],
      }),
    );
    expect(sections.related.map((item) => item.id)).toEqual([
      MAP_CARD.id,
      MATCHES.id,
      OCR.id,
    ]);
    const collected = buildSplitChooserSections(
      input({
        relatedArtifacts: [rel("a-matches"), rel("a-ocr")],
        isPlumbingOption: (option) => option.id === MATCHES.id,
      }),
    );
    expect(collected.related.map((item) => item.id)).toEqual([
      OCR.id,
      MATCHES.id,
    ]);
  });

  it("never suggests the origin itself or a step's settings", () => {
    const sections = buildSplitChooserSections(
      input({
        relatedArtifacts: [rel("a-register"), rel("a-unknown")],
        artifactIdForOption: (option) =>
          option.id === MATCH_STEP.id
            ? "a-unknown"
            : (ARTIFACTS[option.id] ?? null),
      }),
    );
    expect(sections.related).toEqual([]);
  });

  it("skips the origin's own row even when another row shares its artifact", () => {
    const sections = buildSplitChooserSections(
      input({
        originSource: MAP_CARD.source,
        originArtifactId: null,
        relatedArtifacts: [rel("a-map")],
        openSources: [MAP_CARD.source],
      }),
    );
    expect(sections.related.map((item) => item.id)).toEqual([MAP_OUTPUT.id]);
  });

  it("marks open rows but keeps them clickable", () => {
    const sections = buildSplitChooserSections(
      input({
        relatedArtifacts: [rel("a-matches")],
        openSources: [REGISTER.source, MATCHES.source],
      }),
    );
    expect(sections.related[0]?.alreadyOpen).toBe(true);
    const register = sections.browse
      .flatMap((group) => group.items)
      .find((item) => item.option.id === REGISTER.id);
    expect(register?.alreadyOpen).toBe(true);
  });

  it("filters every section by the query, case-insensitively", () => {
    const sections = buildSplitChooserSections(
      input({
        relatedArtifacts: [rel("a-matches"), rel("a-map")],
        matchingTools: [
          tool("geocode", "Geocode places", "Nominatim"),
          tool("ocr-run", "Read text"),
        ],
        query: "  PLACES ",
      }),
    );
    expect(sections.related.map((item) => item.id)).toEqual([MATCHES.id]);
    expect(sections.tools.map((item) => item.id)).toEqual(["tool:geocode"]);
    expect(
      sections.browse.flatMap((group) =>
        group.items.map((item) => item.option.id),
      ),
    ).toEqual([OCR.id, MATCH_STEP.id]);
    expect(sections.totalMatchCount).toBe(4);

    const byBadge = buildSplitChooserSections(
      input({
        relatedArtifacts: [rel("a-matches", { roles: ["candidate"] })],
        query: "candidates",
      }),
    );
    expect(byBadge.related.map((item) => item.id)).toEqual([MATCHES.id]);

    const byEngine = buildSplitChooserSections(
      input({
        matchingTools: [tool("geocode", "Geocode", "Nominatim")],
        query: "nomin",
      }),
    );
    expect(byEngine.tools[0]).toMatchObject({
      title: "Geocode",
      hint: "Nominatim",
    });
  });

  it("reports nothing found", () => {
    const sections = buildSplitChooserSections(input({ query: "zzz" }));
    expect(sections).toEqual({
      related: [],
      tools: [],
      browse: [],
      totalMatchCount: 0,
    });
  });
});

describe("browseStartsCollapsed", () => {
  const many = Array.from({ length: 7 }, (_, index) =>
    output(`n${index}`, `Step ${index}`),
  );

  it("folds a long catalog only while related rows lead and nothing is typed", () => {
    const withRelated = buildSplitChooserSections(
      input({
        options: [...many, MATCHES],
        relatedArtifacts: [rel("a-matches")],
      }),
    );
    expect(browseStartsCollapsed(withRelated, "")).toBe(true);
    expect(browseStartsCollapsed(withRelated, "step")).toBe(false);

    const withoutRelated = buildSplitChooserSections(input({ options: many }));
    expect(browseStartsCollapsed(withoutRelated, "")).toBe(false);

    const short = buildSplitChooserSections(
      input({ relatedArtifacts: [rel("a-matches")] }),
    );
    expect(browseStartsCollapsed(short, "")).toBe(false);
  });
});

describe("splitChooserEntries", () => {
  it("lists related, tools, then the catalog or its toggle", () => {
    const sections = buildSplitChooserSections(
      input({
        relatedArtifacts: [rel("a-matches")],
        matchingTools: [tool("geocode", "Geocode")],
      }),
    );
    expect(
      splitChooserEntries(sections, false).map(splitChooserEntryId),
    ).toEqual([MATCHES.id, "tool:geocode", "browse-toggle"]);
    expect(
      splitChooserEntries(sections, true).map(splitChooserEntryId),
    ).toEqual([
      MATCHES.id,
      "tool:geocode",
      `browse:${MAP_CARD.id}`,
      `browse:${REGISTER.id}`,
      `browse:${MAP_OUTPUT.id}`,
      `browse:${OCR.id}`,
      `browse:${MATCH_STEP.id}`,
    ]);
  });
});

describe("moveSplitChooserHighlight", () => {
  it("wraps at both ends and lands somewhere from nothing", () => {
    expect(moveSplitChooserHighlight(0, 1, 3)).toBe(1);
    expect(moveSplitChooserHighlight(2, 1, 3)).toBe(0);
    expect(moveSplitChooserHighlight(0, -1, 3)).toBe(2);
    expect(moveSplitChooserHighlight(-1, 1, 3)).toBe(0);
    expect(moveSplitChooserHighlight(-1, -1, 3)).toBe(2);
    expect(moveSplitChooserHighlight(5, 1, 3)).toBe(0);
    expect(moveSplitChooserHighlight(0, 1, 0)).toBe(-1);
  });
});
