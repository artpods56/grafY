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

let pluralRules: Intl.PluralRules | null = null;
const numberFormat = new Intl.NumberFormat(LOCALE);
const fixedNumbers = new Map<number, Intl.NumberFormat>();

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
  return numberFormat.format(value).replace("-", "−");
}

/** Fixed display precision for measurements. Editable values retain their original syntax. */
export function formatFixed(value: number, digits: number): string {
  let formatter = fixedNumbers.get(digits);
  if (!formatter) {
    formatter = new Intl.NumberFormat(LOCALE, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    fixedNumbers.set(digits, formatter);
  }
  return formatter.format(value).replace("-", "−");
}

const BYTE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"] as const;

/** Keep the binary thresholds and promote a value that rounds up to 1024. */
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (Math.round(value) >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const rounded = value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
  return `${formatCount(rounded)}\u00a0${BYTE_UNITS[unit]}`;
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

/** Round completed durations, with millisecond precision under a second. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0\u00a0ms";
  const roundedMs = Math.round(ms);
  if (roundedMs < SECOND) return `${formatCount(roundedMs)}\u00a0ms`;
  const tenths = Math.round(ms / 100) / 10;
  if (tenths < 10) return `${formatFixed(tenths, 1)}\u00a0s`;
  return formatSeconds(Math.round(ms / SECOND));
}

/** A live Run only shows whole seconds already elapsed. */
export function formatElapsed(ms: number): string {
  const seconds = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / SECOND) : 0;
  return formatSeconds(seconds);
}

function formatSeconds(seconds: number): string {
  if (seconds < 60) return `${formatCount(seconds)}\u00a0s`;
  const minutes = Math.floor(seconds / 60);
  const primary =
    minutes < 60
      ? `${formatCount(minutes)}\u00a0m`
      : `${formatCount(Math.floor(minutes / 60))}\u00a0h`;
  const remainder = minutes < 60 ? seconds % 60 : minutes % 60;
  if (!remainder) return primary;
  return `${primary} ${formatCount(remainder)}\u00a0${minutes < 60 ? "s" : "m"}`;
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
