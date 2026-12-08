import type {
  AnnotationColorToken,
  AnnotationColorValue,
} from "./cell-contracts";

/**
 * The document stores an annotation's colour as `#rrggbb`; the canvas draws a
 * palette colour from a theme token so it reads in light and dark. These are
 * the six that correspond, in the order the toolbar lists them.
 */
export const ANNOTATION_PALETTE: readonly (readonly [
  AnnotationColorToken,
  string,
])[] = [
  ["slate", "#475569"],
  ["blue", "#0369a1"],
  ["emerald", "#047857"],
  ["amber", "#b45309"],
  ["violet", "#6d28d9"],
  ["rose", "#be123c"],
];

/**
 * A palette colour reads as its theme token; any other `#rrggbb` stays what the
 * author wrote, so an MCP client's or an import's colour is drawn, not replaced.
 */
export function annotationColor(color: string): AnnotationColorValue {
  const lower = color.toLowerCase();
  for (const [token, hex] of ANNOTATION_PALETTE) {
    if (lower === token || lower === hex) return token;
  }
  return /^#[0-9a-f]{6}$/.test(lower) ? (lower as `#${string}`) : "slate";
}

/** The `#rrggbb` the document stores for a colour the canvas draws. */
export function annotationHexFromToken(color: AnnotationColorValue): string {
  for (const [token, hex] of ANNOTATION_PALETTE) {
    if (color === token) return hex;
  }
  return color;
}
