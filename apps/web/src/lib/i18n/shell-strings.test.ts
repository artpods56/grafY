import { readFileSync, readdirSync, statSync } from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { SHELL_STRING_FOLDERS } from "../../../shell-string-folders.mjs";

/**
 * A migrated shell folder takes every visible string from `t()`: no JSX text,
 * and no string literal in an `aria-label`, `title`, `placeholder` or `label`.
 * The folders are listed once, in `apps/web/shell-string-folders.mjs`, which
 * `eslint.config.mjs` reads too.
 */

const WEB_ROOT = path.resolve(__dirname, "../../..");
const SOURCE_ROOT = path.join(WEB_ROOT, "src");
const TEXT_ATTRIBUTES = new Set([
  "aria-label",
  "title",
  "placeholder",
  "label",
]);
const HAS_LETTER = /[A-Za-z]/;

/** ESLint's glob subset: `**` crosses folders, `*` stays inside one. */
function globToRegExp(glob: string): RegExp {
  let pattern = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index] ?? "";
    if (char === "*" && glob[index + 1] === "*") {
      const slash = glob[index + 2] === "/";
      pattern += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
    } else if (char === "*") {
      pattern += "[^/]*";
    } else if (char === "?") {
      pattern += "[^/]";
    } else if (char === "{") {
      const close = glob.indexOf("}", index);
      const options = glob.slice(index + 1, close).split(",");
      pattern += `(?:${options.map(escapeRegExp).join("|")})`;
      index = close;
    } else {
      pattern += escapeRegExp(char);
    }
  }
  return new RegExp(`^${pattern}$`);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

function tsxFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "generated") continue;
      found.push(...tsxFiles(full));
    } else if (entry.endsWith(".tsx") && !entry.endsWith(".test.tsx")) {
      found.push(path.relative(WEB_ROOT, full).split(path.sep).join("/"));
    }
  }
  return found;
}

function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    return [
      node.head.text,
      ...node.templateSpans.map((span) => span.literal.text),
    ].join("");
  }
  return null;
}

/**
 * Literal copy in a value position of an expression: the expression itself, a
 * ternary branch, an operand of `&&`, `||` or `??`, through parentheses. A call
 * (`t("key")`, `format(x)`) is not followed: its arguments are keys and values.
 */
function valueLiterals(expression: ts.Expression): ts.Expression[] {
  if (ts.isParenthesizedExpression(expression)) {
    return valueLiterals(expression.expression);
  }
  if (ts.isConditionalExpression(expression)) {
    return [
      ...valueLiterals(expression.whenTrue),
      ...valueLiterals(expression.whenFalse),
    ];
  }
  if (ts.isBinaryExpression(expression)) {
    const operator = expression.operatorToken.kind;
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
      return valueLiterals(expression.right);
    }
    if (
      operator === ts.SyntaxKind.BarBarToken ||
      operator === ts.SyntaxKind.QuestionQuestionToken
    ) {
      return [
        ...valueLiterals(expression.left),
        ...valueLiterals(expression.right),
      ];
    }
    return [];
  }
  const text = literalText(expression);
  return text !== null && HAS_LETTER.test(text) ? [expression] : [];
}

/** Each literal UI string in one source file, as `line: text`. */
export function findLiteralStrings(fileName: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: string[] = [];
  const report = (node: ts.Node, text: string) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(
      node.getStart(sourceFile),
    );
    found.push(`${fileName}:${line + 1}: ${text.trim()}`);
  };

  const reportValues = (expression: ts.Expression | undefined) => {
    if (!expression) return;
    for (const literal of valueLiterals(expression)) {
      report(literal, literalText(literal) ?? "");
    }
  };

  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      if (HAS_LETTER.test(node.text)) report(node, node.text);
    } else if (
      ts.isJsxExpression(node) &&
      (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
    ) {
      reportValues(node.expression);
    } else if (
      ts.isJsxAttribute(node) &&
      TEXT_ATTRIBUTES.has(node.name.getText())
    ) {
      const initializer = node.initializer;
      if (initializer && ts.isStringLiteral(initializer)) {
        if (HAS_LETTER.test(initializer.text)) {
          report(initializer, initializer.text);
        }
      } else if (initializer && ts.isJsxExpression(initializer)) {
        reportValues(initializer.expression);
      }
    }
    // Keep going: an expression can hold more JSX (`items.map(...)`).
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

describe("findLiteralStrings", () => {
  it("finds JSX text and literal text attributes", () => {
    const source = [
      "export function Bar() {",
      "  return (",
      '    <div title="Run all" aria-label={`Graph ${name}`}>',
      "      Hello",
      '      {"Inline"}',
      '      <input placeholder={open ? "Search" : t("projects.search")} />',
      '      {items.map((item) => <Row key={item} kind="file">{ready && "Ready"}</Row>)}',
      "    </div>",
      "  );",
      "}",
    ].join("\n");

    expect(findLiteralStrings("Bar.tsx", source)).toEqual([
      "Bar.tsx:3: Run all",
      "Bar.tsx:3: Graph",
      "Bar.tsx:4: Hello",
      "Bar.tsx:5: Inline",
      "Bar.tsx:6: Search",
      "Bar.tsx:7: Ready",
    ]);
  });

  it("accepts catalog strings, separators and non-text attributes", () => {
    const source = [
      "export function Bar() {",
      "  return (",
      '    <div className="row" data-cell-canvas-chrome="" title={t("panel.hide")}>',
      '      {t("panel.files")} · {count}',
      '      <Button variant="primary" aria-label={t("run.button.label", { count })} />',
      '      {format("relative")}',
      '      {kind === "file" ? <File /> : null}',
      "      {`${done}/${count}`}",
      "    </div>",
      "  );",
      "}",
    ].join("\n");

    expect(findLiteralStrings("Bar.tsx", source)).toEqual([]);
  });
});

describe("globToRegExp", () => {
  it("matches ESLint-style folder and file globs", () => {
    expect(
      globToRegExp("src/features/workbench/shell/layout/**").test(
        "src/features/workbench/shell/layout/a/B.tsx",
      ),
    ).toBe(true);
    expect(
      globToRegExp("src/features/workspaces/*.tsx").test(
        "src/features/workspaces/WorkspaceRail.tsx",
      ),
    ).toBe(true);
    expect(
      globToRegExp("src/features/workspaces/*.tsx").test(
        "src/features/workspaces/settings-overlay/General.tsx",
      ),
    ).toBe(false);
    expect(
      globToRegExp("src/features/{graphs,library}/**").test(
        "src/features/graphs/List.tsx",
      ),
    ).toBe(true);
  });
});

describe("migrated shell folders", () => {
  const folders: readonly string[] = SHELL_STRING_FOLDERS;
  const matchers = folders.map(globToRegExp);
  const files = tsxFiles(SOURCE_ROOT).filter((file) =>
    matchers.some((matcher) => matcher.test(file)),
  );

  it("list globs under src", () => {
    expect(folders.filter((folder) => !folder.startsWith("src/"))).toEqual([]);
  });

  it("hold no literal UI strings", () => {
    const found = files.flatMap((file) =>
      findLiteralStrings(file, readFileSync(path.join(WEB_ROOT, file), "utf8")),
    );
    expect(found).toEqual([]);
  });
});
