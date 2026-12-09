/**
 * Which box under the pointer should take a wheel, and whether that box can
 * still move. The cell canvas and the map surface both ask this so a list
 * scrolls until its end, and the leftover wheel does not move the page.
 */

const SCROLL_OVERFLOW = new Set(["auto", "scroll", "overlay"]);

function eventElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  if (target instanceof Text) return target.parentElement;
  return null;
}

function scrollsOn(overflow: string): boolean {
  return SCROLL_OVERFLOW.has(overflow);
}

/** True when `element` is a box the browser will scroll. */
export function isWheelScrollBox(element: HTMLElement): boolean {
  const style = getComputedStyle(element);
  return scrollsOn(style.overflowY) || scrollsOn(style.overflowX);
}

/**
 * The scroll box from `target` up through `boundary`, including `boundary`
 * when it scrolls. Null when the wheel is over something that does not scroll.
 */
export function wheelScrollBox(
  target: EventTarget | null,
  boundary: Element,
): HTMLElement | null {
  const element = eventElement(target);
  if (!element || (element !== boundary && !boundary.contains(element))) {
    return null;
  }
  let node: Element | null = element;
  while (node) {
    if (node instanceof HTMLElement && isWheelScrollBox(node)) return node;
    if (node === boundary) return null;
    node = node.parentElement;
  }
  return null;
}

const SCROLL_EDGE_PX = 1;

/** Whether `box` can still move in the direction of this wheel. */
export function wheelCanScroll(
  box: HTMLElement,
  deltaX: number,
  deltaY: number,
): boolean {
  const style = getComputedStyle(box);
  const vertical = Math.abs(deltaY) >= Math.abs(deltaX);
  if (vertical) {
    if (!scrollsOn(style.overflowY)) return false;
    if (box.scrollHeight - box.clientHeight <= SCROLL_EDGE_PX) return false;
    if (deltaY < 0) return box.scrollTop > 0;
    if (deltaY > 0) {
      return (
        box.scrollTop + box.clientHeight < box.scrollHeight - SCROLL_EDGE_PX
      );
    }
    return false;
  }
  if (!scrollsOn(style.overflowX)) return false;
  if (box.scrollWidth - box.clientWidth <= SCROLL_EDGE_PX) return false;
  if (deltaX < 0) return box.scrollLeft > 0;
  if (deltaX > 0) {
    return box.scrollLeft + box.clientWidth < box.scrollWidth - SCROLL_EDGE_PX;
  }
  return false;
}
