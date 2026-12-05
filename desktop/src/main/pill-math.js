/**
 * Where a window goes beside the voice pill, and when the pointer is near enough for it to come. Pure, so it's
 * testable with no screen: stop-button.js places its window with it.
 */

/** Between the pill's end and the window beside it. */
export const PILL_GAP = 4;
/** How far outside the pill, or the window beside it, the pointer still counts as on them. */
export const PILL_NEAR = 14;

/**
 * Bounds for a window just past the pill's right end, level with it and
 * inside the usable area: on a small screen, over the end of the pill.
 * @param {{x:number, y:number}} end  the pill's right end, at its middle
 * @param {{width:number, height:number}} size
 * @param {{x:number, y:number, width:number, height:number}} area
 */
export function besidePill(end, { width, height }, area) {
  const x = Math.round(end.x + PILL_GAP);
  return { width, height, x: Math.max(area.x, Math.min(x, area.x + area.width - width)), y: Math.round(end.y - height / 2) };
}

/**
 * Whether a point on the screen is on the pill, on the window beside it, or within PILL_NEAR of either.
 * @param {{x:number, y:number}} point
 * @param {{x:number, y:number, width:number, height:number}} pill  its right end at its middle, and its size
 * @param {{x:number, y:number, width:number, height:number}} beside  the window beside it (besidePill)
 */
export function nearPill(point, pill, beside) {
  const within = (box) => point.x >= box.x - PILL_NEAR && point.x <= box.x + box.width + PILL_NEAR && point.y >= box.y - PILL_NEAR && point.y <= box.y + box.height + PILL_NEAR;
  return within({ x: pill.x - pill.width, y: pill.y - pill.height / 2, width: pill.width, height: pill.height }) || within(beside);
}
