import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as stylex from "@stylexjs/stylex";
import { describe, expect, it } from "vitest";

import { Kbd } from "./kbd";

const extra = stylex.create({ wide: { minWidth: "32px" } });

describe("Kbd", () => {
  it("draws a key cap", () => {
    expect(renderToStaticMarkup(<Kbd>⌘K</Kbd>)).toBe(
      '<kbd class="key">⌘K</kbd>',
    );
  });

  it("applies xstyle after its own style, then plain class names", () => {
    expect(
      renderToStaticMarkup(
        <Kbd xstyle={extra.wide} className="shortcut">
          R
        </Kbd>,
      ),
    ).toBe('<kbd class="key wide shortcut">R</kbd>');
  });
});
