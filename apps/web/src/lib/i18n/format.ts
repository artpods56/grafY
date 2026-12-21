import type {
  Message,
  MessagePart,
  MessageParam,
  ParamsOfMessage,
  PluralForms,
} from "./catalog";
import { en } from "./en";
import { LOCALE } from "./locale";

/** Every key the English catalog defines. A second locale must define all of them. */
export type MessageKey = keyof typeof en;

/** The params a key needs: one per `{name}` placeholder, and a numeric `count` for a plural. */
export type ParamsOf<K extends MessageKey> = ParamsOfMessage<(typeof en)[K]>;

/** The params argument is optional exactly when the message has no placeholder. */
type ParamsArgs<K extends MessageKey> = keyof ParamsOf<K> extends never
  ? [params?: ParamsOf<K>]
  : [params: ParamsOf<K>];

type Token = { readonly text: string } | { readonly param: string };

const parsedTemplates = new Map<string, readonly Token[]>();

/**
 * Splits a template into literal runs and `{name}` placeholders. `{{` and `}}`
 * are literal braces. An unclosed `{` is kept as text, so a typo shows up on
 * screen instead of throwing; `catalog.test.ts` keeps one out of the catalog.
 */
export function parseTemplate(template: string): readonly Token[] {
  const cached = parsedTemplates.get(template);
  if (cached) return cached;

  const tokens: Token[] = [];
  let text = "";
  let index = 0;
  while (index < template.length) {
    const char = template[index];
    const next = template[index + 1];
    if ((char === "{" && next === "{") || (char === "}" && next === "}")) {
      text += char;
      index += 2;
      continue;
    }
    if (char === "{") {
      const close = template.indexOf("}", index + 1);
      if (close === -1) {
        text += template.slice(index);
        break;
      }
      if (text) tokens.push({ text });
      text = "";
      tokens.push({ param: template.slice(index + 1, close) });
      index = close + 1;
      continue;
    }
    text += char;
    index += 1;
  }
  if (text) tokens.push({ text });

  parsedTemplates.set(template, tokens);
  return tokens;
}

const percentages = [0, 1].map(
  (digits) =>
    new Intl.NumberFormat(LOCALE, {
      style: "percent",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }),
);

/** Add precision only when rounding would imply zero or certainty. */
export function formatPercent(ratio: number, digits: 0 | 1 = 0): string {
  const magnitude = Math.abs(ratio) * 100;
  const distance = Math.min(magnitude, Math.abs(100 - magnitude));
  if (distance === 0 || distance > 0.5 * 10 ** -digits) {
    return percentages[digits]!.format(ratio);
  }
  return new Intl.NumberFormat(LOCALE, {
    style: "percent",
    maximumFractionDigits: Math.min(20, Math.ceil(-Math.log10(distance))),
  }).format(ratio);
}

let pluralRules: Intl.PluralRules | null = null;
let numberFormat: Intl.NumberFormat | null = null;

/** The form of a plural message for `count`, falling back to `other`. */
export function selectPlural(forms: PluralForms, count: number): string {
  pluralRules ??= new Intl.PluralRules(LOCALE);
  const category = pluralRules.select(count);
  return forms[category] ?? forms.other;
}

function templateFor(message: Message, params: Record<string, unknown>) {
  if (typeof message === "string") return message;
  const count = params.count;
  return selectPlural(message, typeof count === "number" ? count : Number.NaN);
}

function paramText(name: string, params: Record<string, unknown>): string {
  const value = params[name];
  if (typeof value === "number") return formatCount(value);
  if (typeof value === "string") return value;
  // A missing value is a caller bug the type system already refuses; show the
  // placeholder rather than "undefined" so it is visible and harmless.
  return `{${name}}`;
}

/**
 * The message for `key`, with its placeholders filled.
 *
 *     t("run.button.label", { count: 3 }) // "Run 3 steps"
 */
export function t<K extends MessageKey>(
  key: K,
  ...[params]: ParamsArgs<K>
): string {
  const values: Record<string, MessageParam | undefined> = params ?? {};
  const template = templateFor(en[key], values);
  let out = "";
  for (const token of parseTemplate(template)) {
    out += "param" in token ? paramText(token.param, values) : token.text;
  }
  return out;
}

/**
 * The message for `key` as parts, so a caller can style a placeholder (a bold
 * step name) without concatenating strings and taking the word order away from
 * the translator.
 */
export function tParts<K extends MessageKey>(
  key: K,
  ...[params]: ParamsArgs<K>
): readonly MessagePart[] {
  const values: Record<string, MessageParam | undefined> = params ?? {};
  const template = templateFor(en[key], values);
  return parseTemplate(template).map((token) =>
    "param" in token
      ? { param: token.param, text: paramText(token.param, values) }
      : { text: token.text },
  );
}

/** A number for display: grouping and digits of the locale. */
export function formatCount(value: number): string {
  numberFormat ??= new Intl.NumberFormat(LOCALE);
  return numberFormat.format(value);
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * When something happened, relative to `now`: "now", "5 minutes ago",
 * "yesterday", "3 days ago"; a calendar date from a week back, with the year
 * only when it is not this year.
 */
export function formatRelative(
  date: Date | number | string,
  now: Date | number = Date.now(),
): string {
  const then = new Date(date).getTime();
  const reference = new Date(now).getTime();
  const elapsed = then - reference;
  const distance = Math.abs(elapsed);
  const relative = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" });

  if (distance < 45 * SECOND) return relative.format(0, "second");
  if (distance < 45 * MINUTE) {
    return relative.format(Math.round(elapsed / MINUTE), "minute");
  }
  if (distance < 22 * HOUR) {
    return relative.format(Math.round(elapsed / HOUR), "hour");
  }
  if (distance < 7 * DAY) {
    return relative.format(Math.round(elapsed / DAY), "day");
  }

  const sameYear =
    new Date(then).getFullYear() === new Date(reference).getFullYear();
  return new Intl.DateTimeFormat(LOCALE, {
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  }).format(then);
}

let dateFormat: Intl.DateTimeFormat | null = null;

/** A calendar day for display, the locale's way: "Dec 4, 2026". */
export function formatDate(date: Date | number | string): string {
  dateFormat ??= new Intl.DateTimeFormat(LOCALE, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  return dateFormat.format(new Date(date));
}

/** Items joined the locale's way: "a, b and c" (or "a, b or c"). */
export function formatList(
  items: readonly string[],
  type: "conjunction" | "disjunction" = "conjunction",
): string {
  return new Intl.ListFormat(LOCALE, { style: "long", type }).format(items);
}

/**
 * Compact precision duration: "0ms", "765ms", "3.5s", "42s", "2m 14s", "1h 3m".
 * One decimal below 10s, integer seconds above.
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0ms";
  const roundedMs = Math.round(ms);
  if (roundedMs < 1000) return `${roundedMs}ms`;
  const tenths = Math.round(ms / 100) / 10;
  if (tenths < 10) return `${tenths.toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;
  if (minutes < 60) {
    return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

/** Whole-second elapsed ticker ("0s", "12s", "3m", "1h 2m") for live runs. */
export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;
  if (minutes < 60) {
    return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

/** Short relative age for dense table cells: "now", "5m", "3h", "2d". */
export function formatCompactAge(
  date: Date | number | string,
  now: Date | number = Date.now(),
): string {
  const then = new Date(date).getTime();
  const reference = new Date(now).getTime();
  const distance = Math.abs(then - reference);
  if (!Number.isFinite(distance) || distance < 45 * SECOND) return "now";
  if (distance < 45 * MINUTE)
    return `${Math.max(1, Math.round(distance / MINUTE))}m`;
  if (distance < 22 * HOUR)
    return `${Math.max(1, Math.round(distance / HOUR))}h`;
  if (distance < 7 * DAY) return `${Math.max(1, Math.round(distance / DAY))}d`;
  const sameYear =
    new Date(then).getFullYear() === new Date(reference).getFullYear();
  return new Intl.DateTimeFormat(LOCALE, {
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  }).format(then);
}
