import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SafeMarkdown } from "./safe-markdown";

function render(source: string): string {
  return renderToStaticMarkup(createElement(SafeMarkdown, null, source));
}

describe("SafeMarkdown", () => {
  it("renders GitHub-flavored markdown structure", () => {
    const markup = render(
      [
        "# Extracted content",
        "A **useful** result.",
        "- first item\n- second item",
        "| column | value |\n| --- | --- |\n| invoice | 42 |",
      ].join("\n\n"),
    );

    expect(markup).toMatch(/<h1[^>]*>Extracted content<\/h1>/);
    expect(markup).toMatch(/<strong[^>]*>useful<\/strong>/);
    expect(markup).toContain("<ul");
    expect(markup).toContain("<table");
  });

  it("does not interpret raw HTML or unsafe link protocols", () => {
    const markup = render(
      [
        "# Safe heading",
        '<script>alert("unsafe")</script>',
        '<img src="x" onerror="alert(1)">',
        "[unsafe link](javascript:alert(1))",
        "[unsafe data link](data:image/svg+xml;base64,PHN2Zy8+)",
        "[safe link](https://example.com)",
        "![tracking pixel](https://tracker.example/pixel.gif)",
        "![inline image](data:image/png;base64,iVBORw0KGgo=)",
      ].join("\n\n"),
    );

    expect(markup).not.toContain("<script");
    expect(markup).toContain("&lt;script&gt;");
    expect(markup).toContain("&lt;img src=&quot;x&quot; onerror=");
    expect(markup).not.toContain("javascript:");
    expect(markup).not.toContain("data:image");
    expect(markup).toContain('href="https://example.com"');
    expect(markup).toContain('rel="noreferrer noopener"');
    expect(markup).not.toContain("<img");
    expect(markup).toContain("[image: tracking pixel]");
    expect(markup).not.toContain("tracker.example");
  });
});
