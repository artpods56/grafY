// @vitest-environment jsdom

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { layers } from "@/lib/stylex/layers.stylex";

import { PaneInspectorDrawer, s as drawerStyles } from "./PaneInspectorDrawer";
import { s as paneShellStyles } from "./PaneShell";

const noop = () => {};

describe("PaneInspectorDrawer", () => {
  it("draws a complementary region titled and closed by its model", () => {
    const html = renderToStaticMarkup(
      <PaneInspectorDrawer
        inspector={{
          title: "Region #12",
          onClose: noop,
          body: <p>Warszawa</p>,
        }}
      />,
    );
    expect(html).toContain('role="complementary"');
    expect(html).toContain('aria-label="Region #12"');
    expect(html).toContain('data-pane-slot="inspector"');
    expect(html).toContain("Warszawa");
    expect(html).toContain('aria-label="Close"');
  });

  it("slides over the body instead of taking a column beside it", () => {
    // The drawer is taken out of the flex flow and pinned to its pane's
    // workspace, so the map or table it inspects keeps its size.
    expect(drawerStyles.drawer.position).toBe("absolute");
    expect(drawerStyles.drawer.insetInlineEnd).toBe(0);
    expect(drawerStyles.drawer.zIndex).toBe(layers.dockedPanel);
    // The anchor: the workspace is the positioned ancestor the drawer is
    // pinned to. Without it the drawer escapes its pane.
    expect(paneShellStyles.workspace.position).toBe("relative");
  });
});
