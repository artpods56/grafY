import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * jsdom does not evaluate media queries, so this reads `globals.css` and
 * resolves the unlayered `:root` custom properties the way the cascade does:
 * matching media, then specificity, then source order.
 */
const CSS = readFileSync(
  join(__dirname, "../../../../app/globals.css"),
  "utf8",
);

interface Declaration {
  media: string | null;
  selector: string;
  value: string;
  order: number;
}

function declarations(property: string): Declaration[] {
  const found: Declaration[] = [];
  const stack: string[] = [];
  let order = 0;
  let index = 0;
  let prelude = "";
  while (index < CSS.length) {
    const char = CSS[index]!;
    if (CSS.startsWith("/*", index)) {
      index = CSS.indexOf("*/", index) + 2;
      continue;
    }
    if (char === "{") {
      stack.push(prelude.trim());
      prelude = "";
    } else if (char === "}") {
      stack.pop();
      prelude = "";
    } else if (char === ";" && stack.length > 0) {
      const text = prelude.trim();
      prelude = "";
      if (text.startsWith(`${property}:`)) {
        const selector = stack.at(-1) ?? "";
        const media = stack.find((part) => part.startsWith("@media")) ?? null;
        if (!stack.some((part) => part.startsWith("@layer"))) {
          for (const one of selector.split(",")) {
            found.push({
              media,
              selector: one.trim(),
              value: text.slice(property.length + 1).trim(),
              order: order++,
            });
          }
        }
      }
    } else {
      prelude += char;
    }
    index += 1;
  }
  return found;
}

function mediaMatches(media: string | null, width: number, height: number) {
  if (media === null) return true;
  return media
    .replace(/^@media\s*/, "")
    .split(",")
    .some((query) =>
      [...query.matchAll(/\((min|max)-(width|height):\s*(\d+)px\)/g)].every(
        ([, edge, axis, px]) => {
          const size = axis === "width" ? width : height;
          return edge === "min" ? size >= Number(px) : size <= Number(px);
        },
      ),
    );
}

function selectorMatches(selector: string, attributes: Record<string, string>) {
  if (selector === ":root") return true;
  const match = /^:root\[data-([a-z-]+)="([^"]+)"\]$/.exec(selector);
  if (!match) return false;
  return attributes[match[1]!] === match[2];
}

function resolve(
  property: string,
  width: number,
  height: number,
  attributes: Record<string, string>,
): string | undefined {
  const winners = declarations(property)
    .filter(
      (decl) =>
        mediaMatches(decl.media, width, height) &&
        selectorMatches(decl.selector, attributes),
    )
    .sort(
      (left, right) =>
        Number(left.selector !== ":root") -
          Number(right.selector !== ":root") || left.order - right.order,
    );
  return winners.at(-1)?.value;
}

const PROJECT = { frame: "project" };

describe("the Workspace frame's CSS", () => {
  it.each([
    [768, 1024, "calc(64px + env(safe-area-inset-left, 0px))"],
    // Compact (≤ 720 wide or ≤ 500 tall): the app header, no rail gutter.
    [700, 900, "0px"],
    [390, 844, "0px"],
    [1200, 480, "0px"],
  ] as const)("reads --grafy-rail-width at %i×%i", (width, height, value) => {
    expect(resolve("--grafy-rail-width", width, height, {})).toBe(value);
    expect(
      resolve("--grafy-rail-width", width, height, {
        "rail-collapsed": "true",
      }),
    ).toBe(value);
  });
});

describe("the Project frame's CSS", () => {
  it.each([
    [1440, 900, "calc(64px + env(safe-area-inset-left, 0px))"],
    [768, 1024, "calc(64px + env(safe-area-inset-left, 0px))"],
    [700, 900, "0px"],
    [390, 844, "0px"],
    [844, 390, "0px"],
  ] as const)("reads --grafy-rail-width at %i×%i", (width, height, value) => {
    expect(resolve("--grafy-rail-width", width, height, PROJECT)).toBe(value);
    // A collapsed rail preference has no effect inside a Project.
    expect(
      resolve("--grafy-rail-width", width, height, {
        ...PROJECT,
        "rail-collapsed": "true",
      }),
    ).toBe(value);
  });

  it("keeps --grafy-mobile-overlay-top a bare pixel length in every tier", () => {
    for (const [width, height] of [
      [1440, 900],
      [768, 1024],
      [390, 844],
      [844, 390],
    ] as const) {
      const value = resolve(
        "--grafy-mobile-overlay-top",
        width,
        height,
        PROJECT,
      );
      expect(value).toMatch(/^\d+px$/);
      expect(Number.isFinite(Number.parseFloat(value ?? ""))).toBe(true);
    }
  });

  it("no longer opens the panel on its own at 1280", () => {
    expect(resolve("--grafy-side-panel-width", 1440, 900, {})).toBe("0px");
    expect(
      resolve("--grafy-side-panel-width", 1440, 900, { "side-panel": "open" }),
    ).toBe("var(--grafy-side-panel-expanded-width)");
  });
});
