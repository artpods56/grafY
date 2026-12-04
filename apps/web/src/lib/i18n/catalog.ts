/**
 * The shape of a message catalog.
 *
 * A message is either a plain string or, when it takes a `count`, one string per
 * plural category of the locale. `other` is the one category every locale has,
 * so it is required; English fills `one` as well, and Polish later fills `one`,
 * `few` and `many`.
 *
 * Placeholders are written `{name}`. A literal brace is written twice (`{{`,
 * `}}`). Messages never hold HTML and are never concatenated: a part that needs
 * its own style goes through `tParts`.
 *
 * This module only holds types, and imports nothing, so the per-area catalog
 * files can depend on it without closing a cycle through `en.ts`.
 */

export type PluralForms = {
  readonly zero?: string;
  readonly one?: string;
  readonly two?: string;
  readonly few?: string;
  readonly many?: string;
  readonly other: string;
};

export type PluralCategory = keyof PluralForms;

export type Message = string | PluralForms;

export type Catalog = { readonly [key: string]: Message };

/** A value a placeholder can take. Numbers are formatted for the locale. */
export type MessageParam = string | number;

/** The placeholder names in one message string, with `{{` escapes skipped. */
export type PlaceholdersOf<S extends string> =
  S extends `${string}{${infer Tail}`
    ? Tail extends `{${infer AfterEscape}`
      ? PlaceholdersOf<AfterEscape>
      : Tail extends `${infer Name}}${infer Rest}`
        ? Name | PlaceholdersOf<Rest>
        : never
    : never;

type PluralStrings<M extends PluralForms> = {
  [Category in keyof M]-?: M[Category] extends string ? M[Category] : never;
}[keyof M];

/**
 * The params one message needs. A plural message always needs a numeric
 * `count`, which picks the form, whether or not the form prints it.
 */
export type ParamsOfMessage<M extends Message> = M extends string
  ? { readonly [Name in PlaceholdersOf<M>]: MessageParam }
  : M extends PluralForms
    ? { readonly count: number } & {
        readonly [
          Name in Exclude<PlaceholdersOf<PluralStrings<M>>, "count">
        ]: MessageParam;
      }
    : never;

/** One run of a formatted message: plain text, or the text a placeholder became. */
export type MessagePart =
  { readonly text: string } | { readonly param: string; readonly text: string };
