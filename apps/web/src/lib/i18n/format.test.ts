import { describe, expect, it } from "vitest";

import {
  formatBytes,
  formatDuration,
  formatElapsed,
  formatFixed,
  formatCount,
  formatCompactAge,
  formatDate,
  formatList,
  formatRelative,
  parseTemplate,
  selectPlural,
  t,
  tParts,
} from "./format";

describe("t", () => {
  it("picks the plural form from count", () => {
    expect(t("run.button.label", { count: 1 })).toBe("Run 1 step");
    expect(t("run.button.label", { count: 3 })).toBe("Run 3 steps");
    expect(t("run.button.label", { count: 0 })).toBe("Run 0 steps");
  });

  it("fills named placeholders", () => {
    expect(
      t("failure.missingKey", { step: "Read document", engine: "Mistral OCR" }),
    ).toBe("Read document couldn’t start: Mistral OCR needs an API key.");
  });

  it("fills the other placeholders of a plural message", () => {
    expect(t("run.others", { name: "Ada", count: 2 })).toBe(
      "Ada is running 2 steps",
    );
    expect(
      t("failure.itemsFailed", {
        step: "Read document",
        count: 1,
        first: 4,
        total: 200,
        reason: "The page is blank.",
      }),
    ).toBe("Read document failed on item 4 of 200. The page is blank.");
  });

  it("formats numeric params for the locale", () => {
    expect(t("failure.memoKept", { count: 1200 })).toBe(
      "1,200 items are done and won’t be processed again.",
    );
  });

  it("names the same retry action in the Run menu and Review", () => {
    const menu = t("run.menu.retry");
    const review = t("review.retryFailed");

    expect(menu).toBe("Retry failed items");
    expect(review).toBe(menu);
  });

  it("returns a message with no placeholder as written", () => {
    expect(t("panel.files")).toBe("Data");
  });

  it("shows a missing placeholder instead of 'undefined'", () => {
    // Only reachable by defeating the types, which is what the cast does.
    const params = {} as { step: string; engine: string };
    expect(t("failure.missingKey", params)).toBe(
      "{step} couldn’t start: {engine} needs an API key.",
    );
  });
});

describe("tParts", () => {
  it("keeps each placeholder as its own part", () => {
    expect(
      tParts("failure.missingKey", {
        step: "Read document",
        engine: "Mistral",
      }),
    ).toEqual([
      { param: "step", text: "Read document" },
      { text: " couldn’t start: " },
      { param: "engine", text: "Mistral" },
      { text: " needs an API key." },
    ]);
  });

  it("returns one text part for a plain message", () => {
    expect(tParts("mode.view")).toEqual([{ text: "View" }]);
  });
});

describe("parseTemplate", () => {
  it("reads doubled braces as literal braces", () => {
    expect(parseTemplate("{{literal}} and {name}")).toEqual([
      { text: "{literal} and " },
      { param: "name" },
    ]);
  });

  it("keeps an unclosed brace as text", () => {
    expect(parseTemplate("a {b")).toEqual([{ text: "a {b" }]);
  });
});

describe("selectPlural", () => {
  it("falls back to other when the locale's category has no form", () => {
    expect(selectPlural({ other: "many" }, 1)).toBe("many");
    expect(selectPlural({ one: "one", other: "many" }, 1)).toBe("one");
    expect(selectPlural({ one: "one", other: "many" }, 2)).toBe("many");
  });
});

describe("formatCount", () => {
  it("groups digits", () => {
    expect(formatCount(1234567)).toBe("1,234,567");
  });

  it.each([
    [-0, "0"],
    [-0.0004, "0"],
    [-0.0005, "−0.001"],
  ] as const)(
    "shows a minus only if %s rounds below zero",
    (value, expected) => {
      const label = formatCount(value);

      expect(label).toBe(expected);
    },
  );
});

describe("formatRelative", () => {
  const now = new Date("2026-03-10T12:00:00Z");

  it("says now for the last few seconds", () => {
    expect(formatRelative(new Date("2026-03-10T11:59:40Z"), now)).toBe("now");
  });

  it("counts minutes, hours and days back", () => {
    expect(formatRelative(new Date("2026-03-10T11:55:00Z"), now)).toBe(
      "5 minutes ago",
    );
    expect(formatRelative(new Date("2026-03-10T09:00:00Z"), now)).toBe(
      "3 hours ago",
    );
    expect(formatRelative(new Date("2026-03-09T12:00:00Z"), now)).toBe(
      "yesterday",
    );
    expect(formatRelative(new Date("2026-03-07T12:00:00Z"), now)).toBe(
      "3 days ago",
    );
  });

  it("gives a date from a week back, with the year only when it differs", () => {
    expect(formatRelative(new Date("2026-02-14T12:00:00Z"), now)).toBe(
      "Feb 14",
    );
    expect(formatRelative(new Date("2025-02-14T12:00:00Z"), now)).toBe(
      "Feb 14, 2025",
    );
  });

  it("keeps a late event on the same calendar date in hours", () => {
    const start = new Date(2026, 2, 10, 0, 15);
    const end = new Date(2026, 2, 10, 22, 45);

    const label = formatRelative(start, end);

    expect(label).toBe("23 hours ago");
  });

  it("rounds half minutes symmetrically", () => {
    const past = formatRelative(now.getTime() - 90_000, now);
    const future = formatRelative(now.getTime() + 90_000, now);

    expect(past).toBe("2 minutes ago");
    expect(future).toBe("in 2 minutes");
  });

  it("carries a nearly complete hour in a compact age", () => {
    const age = formatCompactAge(now.getTime() - 3_599_000, now);

    expect(age).toBe("1h");
  });

  it("accepts an ISO string", () => {
    expect(formatRelative("2026-03-10T11:00:00Z", now)).toBe("1 hour ago");
  });
});

describe("formatList", () => {
  it("joins items the locale's way", () => {
    expect(formatList(["Read document"])).toBe("Read document");
    expect(formatList(["A", "B", "C"])).toBe("A, B, and C");
    expect(formatList(["A", "B"], "disjunction")).toBe("A or B");
  });
});

/**
 * Never called: `tsc` checks these lines, and each `@ts-expect-error` fails the
 * type check if the call it marks stops being an error.
 */
export function typeChecks() {
  // @ts-expect-error: a plural message needs its count.
  t("run.button.label");
  // @ts-expect-error: count must be a number, because it picks the form.
  t("run.button.label", { count: "3" });
  // @ts-expect-error: every placeholder is required.
  t("failure.missingKey", { step: "Read document" });
  // @ts-expect-error: an unknown key is refused.
  t("run.button.nope");
  t("panel.files");
  t("failure.missingKey", { step: "Read document", engine: 1 });
}

describe("formatDate", () => {
  it("names a calendar day with its year", () => {
    expect(formatDate(new Date(2026, 11, 4, 15, 30))).toBe("Dec 4, 2026");
  });
});

describe("formatBytes", () => {
  it.each([
    [0, "0\u00a0B"],
    [1023, "1,023\u00a0B"],
    [1024, "1\u00a0KiB"],
    [1536, "1.5\u00a0KiB"],
    [1_048_575, "1\u00a0MiB"],
    [2 ** 40, "1\u00a0TiB"],
  ] as const)("formats %d bytes in binary units", (bytes, expected) => {
    const label = formatBytes(bytes);

    expect(label).toBe(expected);
  });
});

it.each([
  [-0, 5, "0.00000"],
  [-0.000004, 5, "0.00000"],
  [-0.000005, 5, "−0.00001"],
  [-0.3, 2, "−0.30"],
] as const)("formats %s at %i decimal places", (value, digits, expected) => {
  const label = formatFixed(value, digits);

  expect(label).toBe(expected);
});

it("rounds a finished duration but floors the live ticker", () => {
  const elapsed = 59_999;

  const live = formatElapsed(elapsed);
  const completed = formatDuration(elapsed);

  expect(live).toBe("59\u00a0s");
  expect(completed).toBe("1\u00a0m");
});
