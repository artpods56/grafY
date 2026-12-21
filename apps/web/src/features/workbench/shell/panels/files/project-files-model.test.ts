import { describe, expect, it } from "vitest";

import {
  projectFilesModel,
  type FilesGraphInput,
  type FilesLibraryFacts,
  type ProjectFilesInput,
} from "./project-files-model";

const PAGES = Array.from({ length: 14 }, (_, index) => `page-${index + 1}`);

const library = new Map<string, FilesLibraryFacts>([
  ...PAGES.map(
    (id) =>
      [
        id,
        { name: `${id}.jpg`, folderName: "Parish 1843", byteSize: 2048 },
      ] as const,
  ),
  ["csv", { name: "baptisms-1843.csv", folderName: null, byteSize: 800_000 }],
  ["loose", { name: "notes.txt", folderName: null, byteSize: null }],
]);

function graph(overrides: Partial<FilesGraphInput> = {}): FilesGraphInput {
  return {
    id: "main",
    name: "Main",
    stepTitles: { read: "Read document", tables: "Extract tables" },
    cards: [
      {
        id: "card-list",
        artifactIds: PAGES,
        artifactType: "file.jpeg",
        isList: true,
      },
      {
        id: "card-csv",
        artifactIds: ["csv"],
        artifactType: "file.csv",
        isList: false,
      },
    ],
    origins: [
      {
        toNode: "read",
        sourceCardIds: ["card-list"],
        artifactIds: PAGES,
        artifactType: "file.jpeg",
        isList: true,
      },
    ],
    states: {},
    ...overrides,
  };
}

function model(overrides: Partial<ProjectFilesInput> = {}) {
  return projectFilesModel({
    graphs: [graph()],
    openGraphId: "main",
    library,
    fallbackName: (type) => type,
    ...overrides,
  });
}

describe("projectFilesModel", () => {
  it("names a list by its Library folder and says it has not been read", () => {
    const [section] = model().sections;
    expect(section?.lists).toHaveLength(1);
    const [list] = section?.lists ?? [];
    expect(list?.name).toBe("Parish 1843");
    expect(list?.detail).toBe("14 pages");
    expect(list?.chips).toEqual([
      {
        nodeId: "read",
        step: "Read document",
        state: "notProcessed",
        label: "Not processed yet",
      },
    ]);
  });

  it('calls a step with no known title "A step" and never shows its node id', () => {
    const rawId = "b6c1f7d2-0000-4000-8000-000000001234";
    const [section] = model({
      graphs: [
        graph({
          stepTitles: {},
          origins: [
            {
              toNode: rawId,
              sourceCardIds: ["card-list"],
              artifactIds: PAGES,
              artifactType: "file.jpeg",
              isList: true,
            },
          ],
        }),
      ],
    }).sections;
    const [chip] = section?.lists[0]?.chips ?? [];
    expect(chip?.nodeId).toBe(rawId);
    expect(chip?.step).toBe("A step");
    expect(chip?.step).not.toContain(rawId);
  });

  it("does not name a file list after the auto-created project folder", () => {
    const autoLibrary = new Map<string, FilesLibraryFacts>([
      ["p1", { name: "7.jpg", folderName: "Untitled project", byteSize: 1024 }],
      ["p2", { name: "8.jpg", folderName: "Untitled project", byteSize: 1024 }],
    ]);
    const [section] = model({
      projectName: "Untitled project",
      library: autoLibrary,
      graphs: [
        graph({
          cards: [
            {
              id: "card-list",
              artifactIds: ["p1", "p2"],
              artifactType: "file.jpeg",
              isList: true,
            },
          ],
          origins: [
            {
              toNode: "read",
              sourceCardIds: ["card-list"],
              artifactIds: ["p1", "p2"],
              artifactType: "file.jpeg",
              isList: true,
            },
          ],
        }),
      ],
    }).sections;
    expect(section?.lists[0]?.name).toBe("7.jpg and 1 more");

    const [renamed] = model({
      projectName: "Renamed project",
      library: autoLibrary,
      graphs: [
        graph({
          cards: [
            {
              id: "card-list",
              artifactIds: ["p1", "p2"],
              artifactType: "file.jpeg",
              isList: true,
            },
          ],
          origins: [
            {
              toNode: "read",
              sourceCardIds: ["card-list"],
              artifactIds: ["p1", "p2"],
              artifactType: "file.jpeg",
              isList: true,
            },
          ],
        }),
      ],
    }).sections;
    expect(renamed?.lists[0]?.name).toBe("7.jpg and 1 more");
  });

  it("puts a card no step reads under not used yet", () => {
    const [section] = model().sections;
    expect(section?.unused.map((entry) => entry.name)).toEqual([
      "baptisms-1843.csv",
    ]);
    expect(section?.files).toEqual([]);
  });

  it("reads processed, working and a failed item from the step's state", () => {
    const chip = (
      states: FilesGraphInput["states"],
      itemsOf?: FilesGraphInput["itemsOf"],
    ) =>
      model({ graphs: [graph({ states, itemsOf })] }).sections[0]?.lists[0]
        ?.chips[0]?.label;
    expect(
      chip({ read: { state: "fresh", lastResultFingerprint: "fp" } }),
    ).toBe("Processed");
    expect(
      chip({ read: { state: "stale", lastResultFingerprint: "fp" } }),
    ).toBe("Out of date");
    expect(
      chip({ read: { state: "running", lastResultFingerprint: null } }, () => ({
        done: 57,
        total: 200,
      })),
    ).toBe("Working · 57/200");
    expect(
      chip({
        read: {
          state: "failed",
          lastResultFingerprint: null,
          errorCode: "items_failed",
          errorDetail: { first: 6, count: 1, total: 14 },
        },
      }),
    ).toBe("Failed (item 7)");
  });

  it("links an origin to its card by content when it records no card", () => {
    const [section] = model({
      graphs: [
        graph({
          origins: [
            {
              toNode: "tables",
              sourceCardIds: null,
              artifactIds: ["csv"],
              artifactType: "file.csv",
              isList: false,
            },
          ],
        }),
      ],
    }).sections;
    expect(section?.files.map((entry) => entry.cardId)).toEqual(["card-csv"]);
  });

  it("lists an origin with no card as its own file", () => {
    const result = model({
      graphs: [
        graph({
          cards: [],
          origins: [
            {
              toNode: "tables",
              sourceCardIds: null,
              artifactIds: ["loose"],
              artifactType: "file.text",
              isList: false,
            },
          ],
        }),
      ],
    });
    const [file] = result.sections[0]?.files ?? [];
    expect(file).toMatchObject({ cardId: null, name: "notes.txt" });
    expect(result.uses.get("loose")).toEqual([
      { graphId: "main", cardId: null, nodeId: "tables" },
    ]);
  });

  it("counts each file once across Graphs and shows the open Graph first", () => {
    const other = graph({ id: "other", name: "Indexes", origins: [] });
    const result = model({ graphs: [other, graph()], openGraphId: "main" });
    expect(result.sections.map((section) => section.graphId)).toEqual([
      "main",
      "other",
    ]);
    expect(result.count).toBe(15);
    expect(result.uses.get("csv")?.map((use) => use.graphId)).toEqual([
      "main",
      "other",
    ]);
  });

  it("finds stacks by a reading step or a single page without changing the action targets", () => {
    const byStep = model({ query: "READ DOCUMENT" }).sections[0]?.lists[0];
    expect(byStep?.name).toBe("Parish 1843");
    expect(byStep?.matchingPages).toBeUndefined();
    const byPage = model({ query: "Page-14.JPG" }).sections[0]?.lists[0];
    expect(byPage?.matchingPages?.map((page) => page.name)).toEqual([
      "page-14.jpg",
    ]);
    expect(byPage?.artifactIds).toEqual(PAGES);
    expect(byPage?.pages).toHaveLength(14);
    expect(
      model({ query: "page-14", filter: "results" }).sections[0]?.lists,
    ).toEqual([]);
  });

  it("filters by state and by name", () => {
    expect(model({ filter: "notUsed" }).sections[0]?.lists).toEqual([]);
    expect(model({ filter: "notProcessed" }).sections[0]?.unused).toEqual([]);
    expect(
      model({ query: "bapt" }).sections[0]?.unused.map((entry) => entry.name),
    ).toEqual(["baptisms-1843.csv"]);
  });

  it("retains live named results across definitions while Library usage stays source-only", () => {
    const output = {
      cardId: "output",
      nodeId: "tables",
      portTitle: "Rows",
      title: "  Baptisms  ",
    };
    const unnamed = { ...output, cardId: "preview", title: " " };
    const results = model({
      graphs: [
        graph({
          id: "callable",
          name: "Indexes",
          outputCards: [output, unnamed],
        }),
        graph({ outputCards: [output, unnamed] }),
      ],
    });
    expect(results.count).toBe(17);
    expect(results.usedArtifactIds.size).toBe(15);
    expect(results.uses.has("output")).toBe(false);
    expect(
      results.sections.map((section) =>
        section.results.map((result) => result.name),
      ),
    ).toEqual([["Baptisms"], ["Baptisms"]]);
    expect(results.sections[0]?.nameable).toEqual([
      { cardId: "preview", origin: "Extract tables · Rows (2)" },
    ]);
    expect(results.sections[1]?.nameable).toEqual([]);
    const cleared = model({
      graphs: [graph({ outputCards: [{ ...output, title: null }] })],
    });
    expect(cleared.count).toBe(15);
    expect(cleared.sections[0]?.results).toEqual([]);
    expect(cleared.sections[0]?.nameable[0]?.cardId).toBe("output");
  });

  it("filters results by name, producer and state, separately from sources", () => {
    const graphs = [
      graph({
        states: { tables: { state: "failed", lastResultFingerprint: null } },
        outputCards: [
          {
            cardId: "result",
            nodeId: "tables",
            portTitle: "Rows",
            title: "Register",
          },
        ],
      }),
    ];
    const onlyResults = model({ graphs, filter: "results" }).sections[0];
    expect(onlyResults?.results[0]?.producer.state).toBe("failed");
    expect(onlyResults?.lists).toEqual([]);
    expect(onlyResults?.unused).toEqual([]);
    expect(model({ graphs, filter: "sources" }).sections[0]?.results).toEqual(
      [],
    );
    expect(model({ graphs, filter: "notUsed" }).sections[0]?.results).toEqual(
      [],
    );
    expect(
      model({ graphs, filter: "failed" }).sections[0]?.results,
    ).toHaveLength(1);
    expect(
      model({ graphs, filter: "notProcessed" }).sections[0]?.results,
    ).toEqual([]);
    expect(
      model({ graphs, query: "register" }).sections[0]?.results,
    ).toHaveLength(1);
    expect(
      model({ graphs, query: "extract" }).sections[0]?.results,
    ).toHaveLength(1);
    expect(model({ graphs, query: "parish" }).sections[0]?.results).toEqual([]);
  });

  it("says loading while the states are not in yet", () => {
    expect(
      model({ graphs: [graph({ states: null })] }).sections[0]?.lists[0]
        ?.chips[0]?.state,
    ).toBe("loading");
  });
});
