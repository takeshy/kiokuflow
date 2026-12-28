// Leave room for the native handles above and below the selected text.
export function selectionMenuTop(
  { top, bottom }: Pick<DOMRect, "top" | "bottom">,
  menuHeight: number,
  viewportHeight: number,
): number {
  const edge = 8;
  const handle = 32;
  const lastTop = viewportHeight - menuHeight - edge;
  const above = top - handle - menuHeight;
  if (above >= edge) return Math.min(above, lastTop);
  const below = bottom + handle;
  if (below <= lastTop) return Math.max(below, edge);

  // On a short screen, use the position with the most clearance from
  // both handles. For a viewport-spanning selection this can be the middle.
  const gapAbove = top - edge - menuHeight;
  const gapBelow = lastTop - bottom;
  const start = Math.max(0, top);
  const middleGap = (Math.min(viewportHeight, bottom) - start - menuHeight) / 2;
  if (middleGap > Math.max(gapAbove, gapBelow)) return start + middleGap;
  return gapAbove >= gapBelow ? edge : lastTop;
}
