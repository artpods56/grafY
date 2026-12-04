import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../artifacts/side-panel/LibraryPanel", () => ({
  LibraryPanel: () => <div data-library-panel="" />,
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

describe("FilesPanel", () => {
  it("lists the Project's files with what each reading step made of them", () => {
    const html = renderToStaticMarkup(
      <FilesPanel {...context(filesContext(modelInput({})))} />,
    );
    expect(html).toContain("In this project (15)");
    expect(html).toContain("Parish 1843");
    expect(html).toContain("14 pages");
    expect(html).toContain("Read document");
    expect(html).toContain("Not processed yet");
    expect(html).toContain("On the canvas, not used yet");
    expect(html).toContain("baptisms-1843.csv");
    expect(html).toContain("Not used in a step");
  });

  it("says a list was processed, and which page failed", () => {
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
    expect(processed).toContain("Processed");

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
    expect(failed).toContain("Failed (page 7)");
  });

  it("is the Library alone without the shell's inputs", () => {
    const html = renderToStaticMarkup(<FilesPanel {...context(undefined)} />);
    expect(html).toContain("data-library-panel");
    expect(html).not.toContain("In this project");
  });

  it("offers Add files and the Library when the Project has none", () => {
    const empty: ProjectFilesInput = {
      ...modelInput({}),
      graphs: [],
    };
    const html = renderToStaticMarkup(
      <FilesPanel {...context(filesContext(empty))} />,
    );
    expect(html).toContain("No files in this project yet.");
    expect(html).toContain("Choose from Library");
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
