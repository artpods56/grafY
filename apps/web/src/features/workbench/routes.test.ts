import { describe, expect, it } from "vitest";

import { projectReviewHref, workbenchProjectPath } from "./routes";

describe("projectReviewHref", () => {
  it("names the Graph, the step, its output and the 1-based item", () => {
    expect(
      projectReviewHref("team one", "p1", {
        graphId: "g1",
        nodeId: "read",
        port: "text",
        item: 57,
      }),
    ).toBe(
      `${workbenchProjectPath("team one", "p1")}?graph=g1&review=read&output=text&item=57`,
    );
  });

  it("opens at item 1 without a Graph or with a bad item", () => {
    expect(
      projectReviewHref("t", "p1", { nodeId: "n", port: "out", item: 0 }),
    ).toBe("/workspaces/t/projects/p1?review=n&output=out&item=1");
    expect(projectReviewHref("t", "p1", { nodeId: "n", port: "out" })).toBe(
      "/workspaces/t/projects/p1?review=n&output=out&item=1",
    );
  });
});
