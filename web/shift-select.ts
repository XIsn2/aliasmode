/**
 * Stateful Excel-style fixed-anchor range selection state.
 *
 * `anchorId` stays pinned to the starting row across consecutive Shift+Clicks
 * so expanding (1 -> 10) and shrinking (10 -> 5 -> 8) deterministically
 * recomputes `[anchor..clicked]` over `baseSelected`.
 */
export interface ShiftSelectState {
  anchorId: string | null;
  targetSelected: boolean;
  baseSelected: Set<string> | null;
}

export function createShiftSelectState(): ShiftSelectState {
  return { anchorId: null, targetSelected: true, baseSelected: null };
}

/**
 * Computes the next selection set and Shift-anchor state after clicking `clickedId`.
 */
export function applyExcelSelection(
  currentSelected: ReadonlySet<string>,
  state: ShiftSelectState,
  visibleIds: readonly string[],
  clickedId: string,
  shiftKey: boolean,
): { selected: Set<string>; state: ShiftSelectState } {
  if (shiftKey && state.anchorId !== null) {
    const anchorIdx = visibleIds.indexOf(state.anchorId);
    const clickedIdx = visibleIds.indexOf(clickedId);
    if (anchorIdx >= 0 && clickedIdx >= 0) {
      const base = state.baseSelected ?? currentSelected;
      const next = new Set(base);
      const start = Math.min(anchorIdx, clickedIdx);
      const end = Math.max(anchorIdx, clickedIdx);
      for (let i = start; i <= end; i++) {
        const itemId = visibleIds[i];
        if (itemId === undefined) continue;
        if (state.targetSelected) next.add(itemId);
        else next.delete(itemId);
      }
      return {
        selected: next,
        state: {
          anchorId: state.anchorId,
          targetSelected: state.targetSelected,
          baseSelected: new Set(base),
        },
      };
    }
  }

  const next = new Set(currentSelected);
  const nextChecked = !next.has(clickedId);
  if (nextChecked) next.add(clickedId);
  else next.delete(clickedId);
  return {
    selected: next,
    state: {
      anchorId: clickedId,
      targetSelected: nextChecked,
      baseSelected: new Set(next),
    },
  };
}
