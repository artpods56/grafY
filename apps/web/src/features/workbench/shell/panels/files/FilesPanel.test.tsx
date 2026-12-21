// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, render, typeInto } from "../../dialogs/test-render";

vi.mock("../../../artifacts/side-panel/LibraryPanel", () => ({
  LibraryPanel: () => (
    <input data-library-panel="" aria-label="Library query" />
  ),
}));

import type { FilesPanelContext, PanelContext } from "../panel-module";

import { FilesFooter } from "./FilesFooter";
import { FilesPanel } from "./FilesPanel";
import {
  projectFilesModel,
  type FilesLibraryFacts,
  type ProjectFilesInput,
} from "./project-files-model";

const noop = () => undefined;

const PAGES = Array.from({ length: 14 }, (_, index) => `page-${index + 1}`);

function modelInput(
  states: ProjectFilesInput["graphs"][number]["states"],
): ProjectFilesInput {
  return {
    openGraphId: "main",
    library: new Map<string, FilesLibraryFacts>([
      ...PAGES.map(
        (id) =>
          [
            id,
            { name: `${id}.jpg`, folderName: "Parish 1843", byteSize: 1024 },
          ] as const,
      ),
      ["csv", { name: "baptisms-1843.csv", folderName: null, byteSize: 2048 }],
    ]),
    fallbackName: (type) => type,
    graphs: [
      {
        id: "main",
        name: "Main",
        stepTitles: { read: "Read document" },
        cards: [
          {
            id: "list",
            artifactIds: PAGES,
            artifactType: "file.jpeg",
            isList: true,
          },
          {
            id: "csv-card",
            artifactIds: ["csv"],
            artifactType: "file.csv",
            isList: false,
          },
        ],
        origins: [
          {
            toNode: "read",
            sourceCardIds: ["list"],
            artifactIds: PAGES,
            artifactType: "file.jpeg",
            isList: true,
          },
        ],
        states,
      },
    ],
  };
}

function filesContext(input: ProjectFilesInput): FilesPanelContext {
  return {
    model: projectFilesModel(input),
    modelInput: input,
    itemsById: new Map(),
    loading: false,
    canEdit: true,
    uploading: null,
    offline: false,
    onShowUse: noop,
    onShowUses: noop,
    onPlace: noop,
    onRename: async () => undefined,
    onAddFiles: noop,
    onAddFolder: null,
    onUseInStep: noop,
  };
}

function context(files: FilesPanelContext | undefined): PanelContext {
  return {
    workspaceId: "w",
    projectId: "p",
    graphId: "main",
    nodeTitles: {},
    registry: null,
    canSave: true,
    refreshToken: 0,
    files,
  };
}

afterEach(cleanup);

describe("FilesPanel", () => {
  it("keeps each explorer's query and reveals individual page matches across tab switches", () => {
    render(<FilesPanel {...context(filesContext(modelInput({})))} />);
    const [projectTab, libraryTab] =
      document.querySelectorAll<HTMLElement>('[role="tab"]');
    const project = () =>
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Filter project data"]',
      )!;
    const library = () =>
      document.querySelector<HTMLInputElement>("[data-library-panel]")!;
    typeInto(project(), "page-14.jpg");
    const pages = () => document.querySelector("[data-file-stack-pages]");
    expect(pages()?.textContent).toContain("page-14.jpg");
    expect(pages()?.textContent).not.toContain("page-13.jpg");

    click(libraryTab!);
    typeInto(library(), "scans");
    click(projectTab!);
    expect(project().value).toBe("page-14.jpg");
    click(
      document.querySelector<HTMLElement>(
        '[aria-label="Clear project search"]',
      )!,
    );
    expect(project().value).toBe("");
    expect(pages()).toBeNull();

    click(libraryTab!);
    expect(library().value).toBe("scans");
    click(projectTab!);
  });

  it("lists the Project's files grouped into In use and Not connected", () => {
    const html = renderToStaticMarkup(
      <FilesPanel {...context(filesContext(modelInput({})))} />,
    );
    expect(html).toMatch(
      /role="tab" aria-selected="true"[^>]*>Project<span[^>]*>15</,
    );
    expect(html).toContain(">Library<");
    expect(html).toContain(">Sources<");
    expect(html).toContain("In use");
    expect(html).toContain("Parish 1843");
    expect(html).toContain("14 pages");
    expect(html).toContain("14\u00a0KiB");
    expect(html).toContain("Read document");
    expect(html).toContain('aria-label="Not processed yet"');
    expect(html).toContain('aria-label="Used by Read document"');
    expect(html).toContain("Not connected");
    expect(html).toContain("baptisms-1843.csv");
    expect(html).toContain("2\u00a0KiB");
    expect(html).not.toContain("Not used in a step");
  });

  it("keeps healthy rows calm and surfaces failure details with the failed item", () => {
    const processed = renderToStaticMarkup(
      <FilesPanel
        {...context(
          filesContext(
            modelInput({
              read: { state: "fresh", lastResultFingerprint: "fp" },
            }),
          ),
        )}
      />,
    );
    expect(processed).toContain("Read document");
    expect(processed).toContain('aria-label="Processed"');
    expect(processed).not.toContain(">Processed<");

    const failed = renderToStaticMarkup(
      <FilesPanel
        {...context(
          filesContext(
            modelInput({
              read: {
                state: "failed",
                lastResultFingerprint: null,
                errorCode: "items_failed",
                errorDetail: { first: 6, count: 1, total: 14 },
              },
            }),
          ),
        )}
      />,
    );
    expect(failed).toContain('data-file-chip="failed"');
    expect(failed).toContain(
      'aria-label="Used by Read document · Failed (item 7)"',
    );
    expect(failed).toContain("Failed (item 7)");
  });

  it("is the Library alone without the shell's inputs", () => {
    const html = renderToStaticMarkup(<FilesPanel {...context(undefined)} />);
    expect(html).toContain("data-library-panel");
    expect(html).not.toContain('aria-label="Data scope"');
  });

  it("offers Add files and the Library when the Project has none", () => {
    const empty: ProjectFilesInput = {
      ...modelInput({}),
      graphs: [],
    };
    const html = renderToStaticMarkup(
      <FilesPanel {...context(filesContext(empty))} />,
    );
    expect(html).toContain("Add scans, PDFs or spreadsheets");
    expect(html).toContain("Choose from Library");
    const readOnly = renderToStaticMarkup(
      <FilesPanel {...context({ ...filesContext(empty), canEdit: false })} />,
    );
    expect(readOnly).toContain("This project has no data yet.");
    expect(readOnly).not.toContain("Add scans");
  });

  it("shows sources beside only named outputs and reserves naming for editors", () => {
    const input = modelInput({});
    const files = filesContext({
      ...input,
      graphs: input.graphs.map((graph) => ({
        ...graph,
        outputCards: [
          {
            cardId: "reading",
            nodeId: "read",
            portTitle: "Transcription",
            title: "Parish index",
          },
          {
            cardId: "raw",
            nodeId: "read",
            portTitle: "Intermediate text",
            title: null,
          },
        ],
      })),
    });
    const renderData = (canEdit: boolean) =>
      renderToStaticMarkup(
        <FilesPanel {...context({ ...files, canEdit, onNameResult: noop })} />,
      );
    const editor = renderData(true);
    expect(editor).toContain(">Results<");
    expect(editor).toContain(">Sources<");
    expect(editor).toContain("16 items");
    expect(editor).toContain("Name result…");
    expect(editor).toContain("Actions for Parish index");
    expect(editor).not.toContain("Intermediate text");
    const reader = renderData(false);
    expect(reader).toContain("Show Parish index on canvas");
    expect(reader).not.toContain("Name result…");
    expect(reader).not.toContain("Actions for Parish index");
  });

  it("can name the first output before the project has any source files", () => {
    const files = filesContext({
      ...modelInput({}),
      graphs: [
        {
          id: "main",
          name: "Main",
          stepTitles: { match: "Match places" },
          cards: [],
          origins: [],
          states: {},
          outputCards: [
            {
              cardId: "match-output",
              nodeId: "match",
              portTitle: "Places",
              title: null,
            },
          ],
        },
      ],
    });
    const html = renderToStaticMarkup(
      <FilesPanel {...context({ ...files, onNameResult: noop })} />,
    );
    expect(html).toContain("Name result…");
    expect(html).not.toContain("Match places");
    expect(html).not.toContain("Show project data");
    expect(files.model.count).toBe(0);
  });
});

describe("FilesFooter", () => {
  it("shows the upload, then the count", () => {
    expect(
      renderToStaticMarkup(
        <FilesFooter
          count={3}
          uploading="Uploading 2 of 14…"
          offline={false}
        />,
      ),
    ).toContain("Uploading 2 of 14…");
    expect(
      renderToStaticMarkup(
        <FilesFooter count={3} uploading={null} offline={false} />,
      ),
    ).toContain("3 files");
    expect(
      renderToStaticMarkup(<FilesFooter count={3} uploading={null} offline />),
    ).toContain("No connection. Uploads are paused.");
  });
});
