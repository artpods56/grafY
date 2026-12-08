import { describe, expect, it } from "vitest";

import {
  createHistoryParamWriter,
  type HistoryParamEnvironment,
  hrefWithParams,
  planHistoryParamWrite,
} from "./history-param";

const ORIGIN = "https://grafy.test";

/** An in-memory browser history: a stack of URLs, a cursor and popstate. */
function fakeHistory(initial: string) {
  const entries = [`${ORIGIN}${initial}`];
  let index = 0;
  const listeners = new Set<() => void>();
  const calls: string[] = [];

  const environment: HistoryParamEnvironment = {
    location: {
      get href() {
        return entries[index] ?? "";
      },
    },
    history: {
      pushState(_state, _unused, url) {
        calls.push(`push ${String(url)}`);
        entries.splice(index + 1);
        entries.push(`${ORIGIN}${String(url)}`);
        index = entries.length - 1;
      },
      replaceState(_state, _unused, url) {
        calls.push(`replace ${String(url)}`);
        entries[index] = `${ORIGIN}${String(url)}`;
      },
      back() {
        calls.push("back");
        go(-1);
      },
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
  };

  /** The person pressing Back (-1) or Forward (+1). */
  function go(delta: number) {
    index = Math.min(entries.length - 1, Math.max(0, index + delta));
    for (const listener of listeners) listener();
  }

  return {
    environment,
    calls,
    go,
    current: () => (entries[index] ?? "").slice(ORIGIN.length),
    length: () => entries.length,
    listeners,
  };
}

describe("hrefWithParams", () => {
  it("sets and removes params and keeps the rest, the path and the hash", () => {
    expect(
      hrefWithParams(`${ORIGIN}/p/1?graph=g&focus=a#top`, {
        focus: null,
        review: "n1",
      }),
    ).toBe("/p/1?graph=g&review=n1#top");
  });

  it("drops the question mark when no param is left", () => {
    expect(hrefWithParams(`${ORIGIN}/p/1?focus=a`, { focus: null })).toBe(
      "/p/1",
    );
  });
});

describe("planHistoryParamWrite", () => {
  const href = `${ORIGIN}/p/1?graph=g`;

  it("pushes when the param opens", () => {
    expect(
      planHistoryParamWrite({
        href,
        param: "focus",
        value: "a",
        ownsEntry: false,
      }),
    ).toEqual({ kind: "push", url: "/p/1?graph=g&focus=a" });
  });

  it("replaces when the value changes while open", () => {
    expect(
      planHistoryParamWrite({
        href: `${href}&focus=a`,
        param: "focus",
        value: "a,b",
        ownsEntry: true,
      }),
    ).toEqual({ kind: "replace", url: "/p/1?graph=g&focus=a%2Cb" });
  });

  it("goes back over its own entry when it closes", () => {
    expect(
      planHistoryParamWrite({
        href: `${href}&focus=a`,
        param: "focus",
        value: null,
        ownsEntry: true,
      }),
    ).toEqual({ kind: "back" });
  });

  it("replaces when it closes a param the page was loaded with", () => {
    expect(
      planHistoryParamWrite({
        href: `${href}&focus=a`,
        param: "focus",
        value: null,
        ownsEntry: false,
      }),
    ).toEqual({ kind: "replace", url: "/p/1?graph=g" });
  });

  it("does nothing when nothing would change", () => {
    expect(
      planHistoryParamWrite({
        href,
        param: "focus",
        value: null,
        ownsEntry: false,
      }),
    ).toEqual({ kind: "none" });
    expect(
      planHistoryParamWrite({
        href: `${href}&focus=a`,
        param: "focus",
        value: "a",
        ownsEntry: true,
      }),
    ).toEqual({ kind: "none" });
  });

  it("treats an empty value as closed", () => {
    expect(
      planHistoryParamWrite({
        href: `${href}&focus=a`,
        param: "focus",
        value: "",
        ownsEntry: true,
      }),
    ).toEqual({ kind: "back" });
  });
});

describe("createHistoryParamWriter", () => {
  it("pushes on open, replaces on change and goes back on close", () => {
    const browser = fakeHistory("/p/1?graph=g&at=1,2,1");
    const writer = createHistoryParamWriter("focus", browser.environment);

    writer.write("a");
    expect(browser.current()).toBe("/p/1?graph=g&at=1%2C2%2C1&focus=a");
    expect(writer.ownsEntry()).toBe(true);

    writer.write("a,b");
    expect(browser.current()).toBe("/p/1?graph=g&at=1%2C2%2C1&focus=a%2Cb");
    expect(browser.length()).toBe(2);

    writer.write(null);
    expect(browser.current()).toBe("/p/1?graph=g&at=1,2,1");
    expect(writer.ownsEntry()).toBe(false);
    expect(browser.calls).toEqual([
      "push /p/1?graph=g&at=1%2C2%2C1&focus=a",
      "replace /p/1?graph=g&at=1%2C2%2C1&focus=a%2Cb",
      "back",
    ]);
  });

  it("replaces on close when the page was loaded with the param", () => {
    const browser = fakeHistory("/p/1?focus=a&graph=g");
    const writer = createHistoryParamWriter("focus", browser.environment);

    writer.write(null);
    expect(browser.calls).toEqual(["replace /p/1?graph=g"]);
    expect(browser.length()).toBe(1);
  });

  it("gives up its entry once Back or Forward moves over it", () => {
    const browser = fakeHistory("/p/1");
    const writer = createHistoryParamWriter("settings", browser.environment);

    writer.write("keys");
    browser.go(-1);
    expect(writer.ownsEntry()).toBe(false);
    browser.go(1);
    expect(browser.current()).toBe("/p/1?settings=keys");

    // The entry under the cursor is not one this writer can pop any more.
    writer.write(null);
    expect(browser.calls.at(-1)).toBe("replace /p/1");
  });

  it("writes companion params in the same entry and removes them on close", () => {
    const browser = fakeHistory("/p/1?graph=g&focus=a");
    const writer = createHistoryParamWriter("review", browser.environment);

    writer.write("n1", { output: "text", item: "3" });
    expect(browser.current()).toBe(
      "/p/1?graph=g&focus=a&review=n1&output=text&item=3",
    );

    writer.write("n1", { item: "4" });
    expect(browser.current()).toBe(
      "/p/1?graph=g&focus=a&review=n1&output=text&item=4",
    );

    writer.write(null, { output: null, item: null });
    expect(browser.current()).toBe("/p/1?graph=g&focus=a");
    expect(browser.calls.at(-1)).toBe("back");
  });

  it("holds a write made before its own Back lands, then makes it", () => {
    const browser = fakeHistory("/p/1?graph=g");
    // A real Back is asynchronous: location keeps the old entry until popstate.
    let landBack = () => {};
    browser.environment.history.back = () => {
      browser.calls.push("back");
      landBack = () => browser.go(-1);
    };
    const writer = createHistoryParamWriter("review", browser.environment);

    writer.write("n1");
    expect(writer.write(null)).toEqual({ kind: "back" });
    // Close, then open another output in the same handler.
    expect(writer.write("n2")).toEqual({ kind: "deferred" });
    expect(browser.current()).toBe("/p/1?graph=g&review=n1");

    landBack();
    expect(browser.current()).toBe("/p/1?graph=g&review=n2");
    expect(writer.ownsEntry()).toBe(true);
    expect(browser.calls).toEqual([
      "push /p/1?graph=g&review=n1",
      "back",
      "push /p/1?graph=g&review=n2",
    ]);
  });

  it("opens Review over focus by replacing the focus entry, so Back lands on the plain canvas", () => {
    const browser = fakeHistory("/p/1?graph=g");
    const focus = createHistoryParamWriter("focus", browser.environment);
    const review = createHistoryParamWriter("review", browser.environment);

    focus.write("a");
    expect(browser.length()).toBe(2);

    review.write(
      "n1",
      { output: "text", item: "1", focus: null },
      { replace: { adopt: focus.ownsEntry() } },
    );
    expect(browser.calls.at(-1)).toBe(
      "replace /p/1?graph=g&review=n1&output=text&item=1",
    );
    expect(browser.length()).toBe(2);
    expect(review.ownsEntry()).toBe(true);

    review.write(null, { output: null, item: null });
    expect(browser.calls.at(-1)).toBe("back");
    expect(browser.current()).toBe("/p/1?graph=g");
    expect(focus.ownsEntry()).toBe(false);
  });

  it("closes Review over a focus the page was loaded with by replacing", () => {
    const browser = fakeHistory("/p/1?focus=a");
    const focus = createHistoryParamWriter("focus", browser.environment);
    const review = createHistoryParamWriter("review", browser.environment);

    review.write(
      "n1",
      { output: "text", focus: null },
      { replace: { adopt: focus.ownsEntry() } },
    );
    expect(review.ownsEntry()).toBe(false);
    review.write(null, { output: null });
    expect(browser.calls.at(-1)).toBe("replace /p/1");
    expect(browser.length()).toBe(1);
  });

  it("opens focus over Review only once Review's Back has landed", () => {
    const browser = fakeHistory("/p/1");
    let landBack = () => {};
    browser.environment.history.back = () => {
      browser.calls.push("back");
      landBack = () => browser.go(-1);
    };
    const review = createHistoryParamWriter("review", browser.environment);
    const focus = createHistoryParamWriter("focus", browser.environment);

    review.write("n1", { output: "text" });
    expect(review.write(null, { output: null })).toEqual({ kind: "back" });
    landBack();
    focus.write("a");
    expect(browser.calls).toEqual([
      "push /p/1?review=n1&output=text",
      "back",
      "push /p/1?focus=a",
    ]);
  });

  it("stops listening once disposed", () => {
    const browser = fakeHistory("/p/1");
    const writer = createHistoryParamWriter("focus", browser.environment);
    expect(browser.listeners.size).toBe(1);

    writer.dispose();
    expect(browser.listeners.size).toBe(0);
  });
});
