/** Some IMEs report the final candidate key as 229 after compositionend. */
export function isComposingKeyEvent(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}
