/**
 * How big the voice pill is for what's in it, where a window goes beside it, and when the pointer is near enough for
 * that window to come. Pure, so it's testable with no screen: the pill's own page sizes it with this (overlay.js),
 * and stop-button.js places its window.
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

/** How far over a whole pixel a measured size may be and still be that pixel. */
const SIZE_FUZZ = 0.02;

/**
 * The size the pill is given for what's in it: as big as its body, and no bigger (the user, 2026-12-10: "the pill
 * should adjust to the text in it not just stay one size throughout"). Whole pixels, and an even width: it's centred
 * by half its width, and half a pixel blurs its words on a display that isn't Retina. Less a hair before rounding up:
 * measured through the pill's slide into place, 34 px comes back as 34.00000000000003.
 *
 * While the pointer's at it (`aimed`) it gets no smaller than it is: the × beside it stays where a click is on its
 * way to. It may still grow, for no word is cut to keep it still.
 * @param {{width:number, height:number}} body  what's in it, as measured
 * @param {{width:number, height:number}|null} [now]  the size it has; null when it's only now coming up
 * @param {boolean} [aimed]  the pointer is on the pill, or on the × beside it
 */
export function pillSizeFor(body, now = null, aimed = false) {
  const size = { width: Math.ceil((body.width - SIZE_FUZZ) / 2) * 2, height: Math.ceil(body.height - SIZE_FUZZ) };
  return aimed && now ? { width: Math.max(size.width, now.width), height: Math.max(size.height, now.height) } : size;
}

/**
 * Where a pill of `size` ends, as stop-button.js wants it: its right end at its middle, with its size. The pill is
 * centred on `left` and stands on `bottom`, so this is where it will be once it has finished changing size too.
 * @param {{left:number, bottom:number}} at  the line it's centred on, and the line it stands on
 * @param {{width:number, height:number}} size
 */
export function pillEnd({ left, bottom }, { width, height }) {
  return { x: left + width / 2, y: bottom - height / 2, width, height };
}
