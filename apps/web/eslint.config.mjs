import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

import { SHELL_STRING_FOLDERS } from "./shell-string-folders.mjs";

const TEXT_ATTRIBUTE =
  "JSXAttribute[name.name=/^(aria-label|title|placeholder|label)$/]";
/** A string or template literal with a letter in it: words, not a separator. */
const COPY =
  ":matches(Literal[value=/[A-Za-z]/], TemplateLiteral:has(TemplateElement[value.cooked=/[A-Za-z]/]))";

/**
 * Visible text in a migrated shell folder comes from `t()` in `src/lib/i18n`.
 * The block is added only while the list has a folder in it, because ESLint
 * rejects a config whose `files` array is empty. `src/lib/i18n/shell-strings.test.ts`
 * holds the same folders to the same rule; the selectors below cover the value
 * positions (the attribute itself, a ternary branch, a `&&` operand), and the
 * test also follows nested ones.
 */
const shellStrings = SHELL_STRING_FOLDERS.length
  ? [
      {
        files: [...SHELL_STRING_FOLDERS],
        ignores: ["**/*.test.ts", "**/*.test.tsx"],
        rules: {
          "react/jsx-no-literals": [
            "error",
            {
              noStrings: false,
              ignoreProps: true,
              // Separators carry no words to translate.
              allowedStrings: ["·", "/", "—", "–", "…", "×", "+", "−", ":"],
            },
          ],
          "no-restricted-syntax": [
            "error",
            ...[
              `${TEXT_ATTRIBUTE} > ${COPY}`,
              `${TEXT_ATTRIBUTE} > JSXExpressionContainer > ${COPY}`,
              `${TEXT_ATTRIBUTE} > JSXExpressionContainer > :matches(ConditionalExpression, LogicalExpression) > ${COPY}`,
              `JSXElement > JSXExpressionContainer > ${COPY}`,
              `JSXElement > JSXExpressionContainer > :matches(ConditionalExpression, LogicalExpression) > ${COPY}`,
            ].map((selector) => ({
              selector,
              message:
                "Visible text in a shell folder comes from t() in @/lib/i18n.",
            })),
          ],
        },
      },
    ]
  : [];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // The codebase discards a non-void return with `_ = call()` so that the
      // discard is visible at the call site. That binding is intentional.
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  ...shellStrings,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "public/maplibre-gl-csp-worker.js",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
