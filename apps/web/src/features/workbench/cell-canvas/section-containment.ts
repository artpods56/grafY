import type { CellCardSurfaceData } from "./cell-contracts";
import type { CellCardModel, CellRect } from "./cell-model";

/**
 * Sections hold cards.
 *
 * A Section is presentation only: no run, permission or port depends on it.
 * Which cards it holds is read from geometry, so the document carries no
 * membership list. The rule that keeps the geometry honest: a card is **wholly
 * inside** a section or **wholly outside** it. A card belongs to a section when
 * its centre is inside the section; a section grows to take in a card whose
 * centre is inside but whose body hangs over the edge, and a card whose centre
 * is outside is moved clear of the edge instead.
 *
 * Notes are not held to the rule. They may overlap a
 * section's border (a note labelling a region's edge is normal), and they still
 * travel with the section whose area holds their centre.
 *
 * Pure: cells in, cells out.
 */

type Surfaces = Readonly<Record<string, CellCardSurfaceData>>;
type Placed = Pick<
  CellCardModel,
  "id" | "col" | "row" | "widthCells" | "heightCells"
>;

/** Cells of air a section keeps around a card it grew to take in. */
export const SECTION_PADDING_CELLS = 1;

export function isAnnotationCard(cardId: string, surfaces: Surfaces): boolean {
  return surfaces[cardId]?.kind === "annotation";
}

export function isSectionCard(cardId: string, surfaces: Surfaces): boolean {
  const surface = surfaces[cardId];
  return surface?.kind === "annotation" && surface.variant === "section";
}

/** Whether the rule applies to this card: everything but plain annotations. */
function isEnclosed(cardId: string, surfaces: Surfaces): boolean {
  return !isAnnotationCard(cardId, surfaces) || isSectionCard(cardId, surfaces);
}

function centreInside(inner: CellRect, outer: CellRect): boolean {
  // Doubled, so a half-cell centre stays an integer.
  const x = 2 * inner.col + inner.widthCells;
  const y = 2 * inner.row + inner.heightCells;
  return (
    x > 2 * outer.col &&
    x < 2 * (outer.col + outer.widthCells) &&
    y > 2 * outer.row &&
    y < 2 * (outer.row + outer.heightCells)
  );
}

function contains(outer: CellRect, inner: CellRect): boolean {
  return (
    inner.col >= outer.col &&
    inner.row >= outer.row &&
    inner.col + inner.widthCells <= outer.col + outer.widthCells &&
    inner.row + inner.heightCells <= outer.row + outer.heightCells
  );
}

function area(rect: CellRect): number {
  return rect.widthCells * rect.heightCells;
}

function sameRect(a: CellRect, b: CellRect): boolean {
  return (
    a.col === b.col &&
    a.row === b.row &&
    a.widthCells === b.widthCells &&
    a.heightCells === b.heightCells
  );
}

function rectOf(card: Placed): CellRect {
  return {
    col: card.col,
    row: card.row,
    widthCells: card.widthCells,
    heightCells: card.heightCells,
  };
}

/**
 * Whether `section` may hold `other`. Two sections whose centres lie in each
 * other would otherwise hold one another, so the larger holds the smaller.
 */
function canHold(section: Placed, other: Placed, surfaces: Surfaces): boolean {
  if (other.id === section.id) return false;
  if (!isSectionCard(other.id, surfaces)) return true;
  const sectionArea = area(rectOf(section));
  const otherArea = area(rectOf(other));
  return (
    otherArea < sectionArea ||
    (otherArea === sectionArea && other.id > section.id)
  );
}

/**
 * Every card a section carries when it moves: those whose centre is inside it,
 * and, through a nested section, what that one carries.
 */
export function sectionMemberIds(
  sectionId: string,
  cards: readonly Placed[],
  surfaces: Surfaces,
): ReadonlySet<string> {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const members = new Set<string>();
  const queue = [sectionId];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    const section = byId.get(next);
    if (!section) continue;
    const sectionRect = rectOf(section);
    for (const card of cards) {
      if (members.has(card.id) || card.id === sectionId) continue;
      if (!canHold(section, card, surfaces)) continue;
      if (!centreInside(rectOf(card), sectionRect)) continue;
      members.add(card.id);
      if (isSectionCard(card.id, surfaces)) queue.push(card.id);
    }
  }
  return members;
}

/** `ids` plus whatever each section among them carries. */
export function withSectionMembers(
  ids: ReadonlySet<string>,
  cards: readonly Placed[],
  surfaces: Surfaces,
): ReadonlySet<string> {
  const all = new Set(ids);
  for (const id of ids) {
    if (!isSectionCard(id, surfaces)) continue;
    for (const member of sectionMemberIds(id, cards, surfaces)) all.add(member);
  }
  return all;
}

function grownAround(section: CellRect, card: CellRect): CellRect {
  const left = Math.min(section.col, card.col - SECTION_PADDING_CELLS);
  const top = Math.min(section.row, card.row - SECTION_PADDING_CELLS);
  const right = Math.max(
    section.col + section.widthCells,
    card.col + card.widthCells + SECTION_PADDING_CELLS,
  );
  const bottom = Math.max(
    section.row + section.heightCells,
    card.row + card.heightCells + SECTION_PADDING_CELLS,
  );
  return {
    col: left,
    row: top,
    widthCells: right - left,
    heightCells: bottom - top,
  };
}

/**
 * The sections that must grow so each holds, wholly, every card whose centre
 * is inside it. Growth takes in more cards as it goes (a bigger section may now
 * hold a neighbour's centre), so this runs until nothing changes. A section
 * never shrinks here. Only sections whose rectangle changed are returned.
 */
export function growSectionsToFit(
  cards: readonly Placed[],
  surfaces: Surfaces,
): ReadonlyMap<string, CellRect> {
  const sections = cards.filter((card) => isSectionCard(card.id, surfaces));
  if (!sections.length) return new Map();
  const current = new Map(sections.map((card) => [card.id, rectOf(card)]));
  const held = cards.filter((card) => isEnclosed(card.id, surfaces));
  // Each pass grows some section or stops, and a section only grows toward the
  // bounds of the cards, so this ends well inside the cap.
  for (let pass = 0; pass <= cards.length * sections.length; pass += 1) {
    let changed = false;
    for (const section of sections) {
      let rect = current.get(section.id) ?? rectOf(section);
      for (const card of held) {
        if (!canHold(section, card, surfaces)) continue;
        const cardRect = current.get(card.id) ?? rectOf(card);
        if (!centreInside(cardRect, rect) || contains(rect, cardRect)) continue;
        rect = grownAround(rect, cardRect);
        changed = true;
      }
      current.set(section.id, rect);
    }
    if (!changed) break;
  }
  const grown = new Map<string, CellRect>();
  for (const section of sections) {
    const rect = current.get(section.id);
    if (rect && !sameRect(rect, rectOf(section))) grown.set(section.id, rect);
  }
  return grown;
}

/**
 * How far a section's right and bottom edge may come in before it would cut a
 * card it holds: the smallest width and height it may take. A section already
 * tight against a card keeps its size.
 */
export function sectionMinimumSize(
  section: Placed,
  cards: readonly Placed[],
  surfaces: Surfaces,
): { readonly widthCells: number; readonly heightCells: number } | null {
  const sectionRect = rectOf(section);
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const card of cards) {
    if (!isEnclosed(card.id, surfaces) || !canHold(section, card, surfaces)) {
      continue;
    }
    if (!centreInside(rectOf(card), sectionRect)) continue;
    right = Math.max(right, card.col + card.widthCells + SECTION_PADDING_CELLS);
    bottom = Math.max(
      bottom,
      card.row + card.heightCells + SECTION_PADDING_CELLS,
    );
  }
  if (right === Number.NEGATIVE_INFINITY) return null;
  return {
    widthCells: Math.min(right - section.col, section.widthCells),
    heightCells: Math.min(bottom - section.row, section.heightCells),
  };
}

/**
 * The smallest move that takes a card clear of every section whose edge it
 * straddles with its centre outside. A card with its centre inside is left for
 * the section to grow around; a card that wholly covers a section cannot be
 * cleared and is left alone.
 */
export function clearOfSectionEdges(
  card: CellRect,
  sections: readonly CellRect[],
): { readonly col: number; readonly row: number } {
  let moved = card;
  for (let pass = 0; pass < sections.length + 1; pass += 1) {
    let again = false;
    for (const section of sections) {
      const overlaps =
        moved.col < section.col + section.widthCells &&
        moved.col + moved.widthCells > section.col &&
        moved.row < section.row + section.heightCells &&
        moved.row + moved.heightCells > section.row;
      if (
        !overlaps ||
        centreInside(moved, section) ||
        contains(moved, section)
      ) {
        continue;
      }
      const toLeft = moved.col + moved.widthCells - section.col;
      const toRight = section.col + section.widthCells - moved.col;
      const toTop = moved.row + moved.heightCells - section.row;
      const toBottom = section.row + section.heightCells - moved.row;
      const least = Math.min(toLeft, toRight, toTop, toBottom);
      if (least === toLeft) moved = { ...moved, col: moved.col - toLeft };
      else if (least === toRight)
        moved = { ...moved, col: moved.col + toRight };
      else if (least === toTop) moved = { ...moved, row: moved.row - toTop };
      else moved = { ...moved, row: moved.row + toBottom };
      again = true;
    }
    if (!again) break;
  }
  return { col: moved.col - card.col, row: moved.row - card.row };
}

/**
 * Whether a card at `rect` overlaps a section's edge with its centre outside,
 * which is the one placement the rule does not allow.
 */
export function straddlesSectionEdge(
  rect: CellRect,
  sections: readonly CellRect[],
): boolean {
  const { col, row } = clearOfSectionEdges(rect, sections);
  return col !== 0 || row !== 0;
}
