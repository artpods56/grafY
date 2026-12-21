import { describe, expect, it } from "vitest";

import type { Message } from "./catalog";
import { en, enAreas } from "./en";

/** The areas §11.1 of the shell design names. A key starts with one of them. */
const AREAS = new Set([
  "app",
  "workspace",
  "projects",
  "library",
  "settings",
  "account",
  "help",
  "project",
  "graph",
  "mode",
  "run",
  "preflight",
  "panel",
  "steps",
  "nodes",
  "files",
  "upload",
  "useIn",
  "runs",
  "review",
  "history",
  "canvas",
  "selection",
  "stage",
  "picker",
  "engine",
  "key",
  "notice",
  "failure",
  "status",
  "feedback",
]);

/**
 * Words that must not reach the screen (CONTEXT.md vocabulary, product-docs §1c):
 * the screen says step, file, output, text, table and key instead.
 */
const BANNED_WORDS: readonly { word: string; pattern: RegExp }[] = [
  { word: "node", pattern: /\bnodes?\b/i },
  { word: "workflow", pattern: /\bworkflows?\b/i },
  { word: "execution", pattern: /\bexecutions?\b/i },
  { word: "artifact", pattern: /\bartifacts?\b/i },
  { word: "result", pattern: /\bresults?\b/i },
  { word: "source", pattern: /\bsources?\b/i },
  { word: "plug", pattern: /\bplugs?\b/i },
  { word: "fingerprint", pattern: /\bfingerprints?\b/i },
  { word: "uuid", pattern: /\buuids?\b/i },
  { word: "secret", pattern: /\bsecrets?\b/i },
  { word: "stale", pattern: /\bstale\b/i },
  { word: "fresh", pattern: /\bfresh\b/i },
  { word: "canvas lab", pattern: /\bcanvas lab\b/i },
  { word: "agent", pattern: /\bagents?\b/i },
  // A raw type id such as `scalar.text@1`.
  { word: "type id", pattern: /\b[a-z_]+\.[a-z_.]+@\d+\b/ },
];

/**
 * Where a banned word is the right word, by key. Each entry says why, so a new
 * exception has to argue for itself here.
 */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  // In Review the agent proposes records, receives handbacks and records its View.
  "review.queue.noProposals": ["agent"],
  "review.queue.noHandbacks": ["agent"],
  "review.queue.proposal": ["agent"],
  "review.queue.handBackAgent": ["agent"],
  "review.queue.handBackTitle": ["agent"],
  "review.queue.guidance": ["agent"],
  "review.queue.fixHint": ["agent"],
  "review.queue.inspect": ["agent"],
  "review.queue.theirHandback": ["agent"],
  // Membership administration lists access to artifacts across the workspace.
  "settings.members.viewer": ["artifact"],
  // The feedback inbox offers operators a handoff to the agent.
  "feedback.inbox.send": ["agent"],
  // Operators only: the Help menu shows it to operators, never to members.
  "help.canvasLab": ["canvas lab"],
  // Permanent Library deletion covers both uploads and saved outputs.
  // Match the Library's artifact count throughout the confirmation and outcome.
  "files.library.delete.title": ["artifact"],
  "files.library.delete.hidden": ["artifact"],
  "files.library.delete.confirm": ["artifact"],
  "files.library.delete.done": ["artifact"],
  "files.library.delete.none": ["artifact"],
  "files.library.delete.refused": ["artifact"],
  // Project Data distinguishes sources from results a person named on the canvas.
  "files.section.sources": ["source"],
  "files.section.results": ["result"],
  "files.result.name": ["result"],
  "files.result.clear": ["result"],
  "files.result.field": ["result"],
  // "Source" is a role in Review (the page an output was read from).
  "review.source": ["source"],
  "review.noSource": ["source"],
  "review.sourceMenu": ["source"],
  // §11.2 wording on the two empty states: the person's own material, before a
  // file exists to name.
  "canvas.empty.title": ["source"],
  "projects.empty.body": ["source"],
  // The Library lists and manages artifacts separately from folders.
  "library.missing": ["artifact"],
  "library.sortNewest": ["artifact"],
  "library.sortName": ["artifact"],
  "library.count.artifacts": ["artifact"],
  "library.count.shown": ["artifact"],
  "library.uploadMissing": ["artifact"],
  "library.deleteCount": ["artifact"],
  "library.preview.selected": ["artifact"],
  // The link target is a Library artifact, distinct from a card or step output.
  "library.artifact": ["artifact"],
  // The Nodes tab and Add node picker name catalog definitions.
  "nodes.picker.description": ["node"],
  "nodes.picker.noMatch": ["node"],
  "nodes.picker.information": ["node"],
  "nodes.picker.loading": ["node"],
  "nodes.picker.unavailable": ["node"],
  "nodes.picker.all": ["node"],
  "nodes.picker.loadingList": ["node"],
  "nodes.picker.loadFailed": ["node"],
  "nodes.picker.group": ["node"],
  "nodes.picker.count": ["node"],
  "nodes.details.missing": ["node"],
  "nodes.details.starts": ["node"],
  // Return to the list of matching nodes in the picker.
  "nodes.picker.back": ["result"],
  "panel.nodes": ["node"],
  "nodes.summary": ["node"],
  "nodes.search.placeholder": ["node"],
  "nodes.search.field": ["node"],
  "nodes.loading": ["node"],
  "nodes.empty": ["node"],
  // A client on a person's access token, told apart from that person in the
  // list of who is here (issue #503).
  "project.presence.agent": ["agent"],
  "project.presence.agent.own": ["agent"],
  "project.presence.agent.ownInline": ["agent"],
};

const PLACEHOLDER_NAME = /^[a-z][A-Za-z0-9]*$/;
const KEY_SEGMENT = /^[a-z][A-Za-z0-9]*$/;

function formsOf(message: Message): Array<[string, string]> {
  if (typeof message === "string") return [["text", message]];
  return Object.entries(message).flatMap(([category, form]) =>
    typeof form === "string" ? [[category, form] as [string, string]] : [],
  );
}

/** Placeholder names in one form, or a description of why the form is malformed. */
function placeholdersOf(template: string): string[] | string {
  const names: string[] = [];
  let index = 0;
  while (index < template.length) {
    const char = template[index];
    const next = template[index + 1];
    if ((char === "{" && next === "{") || (char === "}" && next === "}")) {
      index += 2;
      continue;
    }
    if (char === "}") return `a lone "}" at ${index}`;
    if (char === "{") {
      const close = template.indexOf("}", index + 1);
      if (close === -1) return `an unclosed "{" at ${index}`;
      const name = template.slice(index + 1, close);
      if (!PLACEHOLDER_NAME.test(name)) return `a bad placeholder "{${name}}"`;
      names.push(name);
      index = close + 1;
      continue;
    }
    index += 1;
  }
  return names;
}

/** The visible text of a form, with its placeholders taken out. */
function visibleText(template: string): string {
  return template.replace(/\{\{|\}\}/g, "").replace(/\{[^}]*\}/g, " ");
}

const entries = Object.entries(en) as Array<[string, Message]>;

describe("the English catalog", () => {
  it("defines each key in exactly one area file", () => {
    const owner = new Map<string, string>();
    const duplicates: string[] = [];
    for (const [area, messages] of Object.entries(enAreas)) {
      for (const key of Object.keys(messages)) {
        const first = owner.get(key);
        if (first) duplicates.push(`${key} (${first} and ${area})`);
        else owner.set(key, area);
      }
    }
    expect(duplicates).toEqual([]);
    expect(owner.size).toBe(entries.length);
  });

  it("names keys area.surface.element with lowerCamel segments", () => {
    const bad = entries
      .map(([key]) => key)
      .filter((key) => {
        const segments = key.split(".");
        return (
          segments.length < 2 ||
          !AREAS.has(segments[0] ?? "") ||
          !segments.every((segment) => KEY_SEGMENT.test(segment))
        );
      });
    expect(bad).toEqual([]);
  });

  it("gives every plural an other form that shows the count", () => {
    const bad = entries.filter(([, message]) => {
      if (typeof message === "string") return false;
      return (
        typeof message.other !== "string" || !message.other.includes("{count}")
      );
    });
    expect(bad.map(([key]) => key)).toEqual([]);
  });

  it("writes placeholders well-formed", () => {
    const bad: string[] = [];
    for (const [key, message] of entries) {
      for (const [category, form] of formsOf(message)) {
        const found = placeholdersOf(form);
        if (typeof found === "string")
          bad.push(`${key} (${category}): ${found}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("spells a placeholder the same way in every plural form", () => {
    // A form may leave out a placeholder another form needs (English `one` often
    // drops the count); the types ask the caller for the union. What a form may
    // not do is spell one differently, which would leave it unfilled.
    const bad: string[] = [];
    for (const [key, message] of entries) {
      if (typeof message === "string") continue;
      const spellings = new Map<string, Set<string>>();
      for (const [, form] of formsOf(message)) {
        const names = placeholdersOf(form);
        if (typeof names === "string") continue;
        for (const name of names) {
          const folded = name.toLowerCase();
          const set = spellings.get(folded) ?? new Set<string>();
          set.add(name);
          spellings.set(folded, set);
        }
      }
      for (const set of spellings.values()) {
        if (set.size > 1) bad.push(`${key}: ${[...set].join(" / ")}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("uses typographic apostrophes, quotes and ellipses in English copy", () => {
    const bad = entries.filter(([key, message]) => {
      // The undo notice is maintained with the undo flow.
      if (key === "notice.undoFailed") return false;
      return formsOf(message).some(([, form]) => /['"]|\.{3}/.test(form));
    });

    expect(bad.map(([key]) => key)).toEqual([]);
  });

  it("holds no HTML", () => {
    const bad = entries.filter(([, message]) =>
      formsOf(message).some(([, form]) => /<\/?[a-z][^>]*>/i.test(form)),
    );
    expect(bad.map(([key]) => key)).toEqual([]);
  });

  it("uses none of the banned words in visible copy", () => {
    const found: string[] = [];
    for (const [key, message] of entries) {
      const allowed = ALLOWED[key] ?? [];
      for (const [, form] of formsOf(message)) {
        const text = visibleText(form);
        for (const { word, pattern } of BANNED_WORDS) {
          if (allowed.includes(word)) continue;
          if (pattern.test(text)) found.push(`${key}: "${word}" in “${form}”`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it("keeps every allowance pointing at a key that still uses the word", () => {
    const stale: string[] = [];
    for (const [key, words] of Object.entries(ALLOWED)) {
      const message = (en as Record<string, Message | undefined>)[key];
      if (!message) {
        stale.push(`${key}: no such key`);
        continue;
      }
      const text = formsOf(message)
        .map(([, form]) => visibleText(form))
        .join(" ");
      for (const word of words) {
        const banned = BANNED_WORDS.find((entry) => entry.word === word);
        if (!banned || !banned.pattern.test(text))
          stale.push(`${key}: ${word}`);
      }
    }
    expect(stale).toEqual([]);
  });

  it("catches a banned word the scan is meant to catch", () => {
    const text = visibleText("Run the {step} node on this artifact");
    const hits = BANNED_WORDS.filter(({ pattern }) => pattern.test(text)).map(
      ({ word }) => word,
    );
    expect(hits).toEqual(["node", "artifact"]);
    expect(
      BANNED_WORDS.some(({ pattern }) => pattern.test("scalar.text@1")),
    ).toBe(true);
  });
});
