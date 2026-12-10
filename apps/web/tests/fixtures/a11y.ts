import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import type { Result } from "axe-core";

/** WCAG 2.0/2.1 level A and AA. Best-practice and AAA rules are not run. */
export const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/**
 * One accepted violation. An exception is never a bare rule id: it names the
 * element it covers and says why the rule cannot be met there, so the list reads
 * as a ledger of known debt and a new violation of the same rule still fails.
 */
export interface A11yException {
  /** axe rule id, e.g. `color-contrast`. */
  rule: string;
  /** CSS selector of the element, or an ancestor of it, that axe flags. */
  selector: string;
  /** Why this is accepted, and the issue or condition that retires it. */
  reason: string;
}

export interface A11yScanOptions {
  /** Label shown in the failure message. */
  name: string;
  /** Limit the scan to this subtree. Defaults to the whole page. */
  include?: string;
  /** Third-party or canvas internals that are out of scope for the whole scan. */
  exclude?: string[];
  exceptions?: readonly A11yException[];
}

/**
 * Whether the element axe reported is, or sits inside, an element an exception
 * names. Ids like `#base-ui-_r_5_` change per render, so the match runs the
 * exception's selector in the page rather than comparing axe's target string.
 */
async function isAccepted(
  page: Page,
  rule: string,
  target: Result["nodes"][number]["target"],
  exceptions: readonly A11yException[],
): Promise<boolean> {
  const [selector, ...nested] = target;
  if (typeof selector !== "string" || nested.length > 0) return false;
  for (const exception of exceptions) {
    if (exception.rule !== rule) continue;
    const covered = await page.evaluate(
      ([reported, accepted]) =>
        document.querySelector(reported)?.closest(accepted) != null,
      [selector, exception.selector] as const,
    );
    if (covered) return true;
  }
  return false;
}

/** Violations left after the documented exceptions are applied. */
async function unacceptedViolations(
  page: Page,
  violations: readonly Result[],
  exceptions: readonly A11yException[],
): Promise<Result[]> {
  const remaining: Result[] = [];
  for (const violation of violations) {
    const nodes: Result["nodes"] = [];
    for (const node of violation.nodes) {
      if (!(await isAccepted(page, violation.id, node.target, exceptions)))
        nodes.push(node);
    }
    if (nodes.length > 0) remaining.push({ ...violation, nodes });
  }
  return remaining;
}

const SHOWN_NODES = 8;

function describe(violations: readonly Result[]): string {
  return violations
    .map((violation) => {
      const shown = violation.nodes.slice(0, SHOWN_NODES).map((node) => {
        const reason = node.failureSummary?.split("\n")[1]?.trim() ?? "";
        return `    ${node.target.join(" ")}\n      ${node.html.slice(0, 140)}\n      ${reason}`;
      });
      const hidden = violation.nodes.length - shown.length;
      if (hidden > 0) shown.push(`    … and ${hidden} more`);
      return `${violation.id} (${violation.impact}, ${violation.nodes.length} nodes): ${violation.help}\n  ${violation.helpUrl}\n${shown.join("\n")}`;
    })
    .join("\n\n");
}

/**
 * Waits for finite animations (dialog and popover enter motion) to finish.
 * axe reads the painted colour, so a fading dialog reports contrast ratios
 * that no one sees. Infinite animations (spinners) are left running.
 */
async function settleAnimations(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const finite = document
      .getAnimations()
      .filter(
        (animation) =>
          animation.effect?.getComputedTiming().iterations !== Infinity,
      );
    await Promise.all(
      finite.map((animation) => animation.finished.catch(() => undefined)),
    );
  });
}

/**
 * Runs axe against the page's current DOM and records any unaccepted violation
 * as a soft failure, so one walk over several screens reports all of them.
 */
export async function expectNoA11yViolations(
  page: Page,
  { name, include, exclude = [], exceptions = [] }: A11yScanOptions,
): Promise<void> {
  for (const exception of exceptions) {
    if (!exception.reason.trim())
      throw new Error(`Exception for ${exception.rule} needs a reason`);
  }
  await settleAnimations(page);
  let builder = new AxeBuilder({ page }).withTags(WCAG_TAGS);
  if (include) builder = builder.include(include);
  for (const selector of exclude) builder = builder.exclude(selector);
  const { violations } = await builder.analyze();
  const remaining = await unacceptedViolations(page, violations, exceptions);
  expect
    .soft(
      remaining.length,
      `${name}: ${remaining.length} accessibility violation(s)\n${describe(remaining)}`,
    )
    .toBe(0);
}
