/**
 * Windows side by side: the halves and the corners of a screen, as macOS tiles them, meeting along one line with none
 * over another.
 *
 * On 2026-12-24 the user asked for Spotify on the left and VS Code on the right. Each was given its half (756 points of
 * 1512) on its own, and Spotify, which goes no narrower than 800, was left lying over the first 44 points of VS Code.
 * Asked to make them exactly half, and then to stop them overlapping, he did the same again. A window that won't go as
 * small as its place now moves the line where they meet, and its neighbours take what's left.
 *
 * Pure: frames in, frames out (voice-runner.js moves the windows).
 */

/** The part of the screen each place is: its column (0 left, 1 right) and its row (0 top, 1 bottom); neither is all of it. */
const PARTS = Object.freeze({
  left: { column: 0 },
  right: { column: 1 },
  top: { row: 0 },
  bottom: { row: 1 },
  'top-left': { column: 0, row: 0 },
  'top-right': { column: 1, row: 0 },
  'bottom-left': { column: 0, row: 1 },
  'bottom-right': { column: 1, row: 1 }
});

/** Every place a window can be put (`place`, arrange_windows). */
export const PLACES = Object.freeze([...Object.keys(PARTS), 'full', 'center', 'fullscreen']);

/** Closer than this, two edges are the same edge: a frame comes back rounded. */
export const SNUG = 2;

/** Whether a place is a half or a corner, which others can fit beside. */
export const isTile = (where) => Object.hasOwn(PARTS, where);

/** Whether two places share any of the screen: the left half and the top left corner do, two opposite corners don't. */
export function sharePlace(one, other) {
  if (!isTile(one) || !isTile(other)) return true;
  const apart = (axis) => PARTS[one][axis] !== undefined && PARTS[other][axis] !== undefined && PARTS[one][axis] !== PARTS[other][axis];
  return !apart('column') && !apart('row');
}

/**
 * Where the line between the two sides goes: the middle, or as far from it as a window that goes no smaller needs.
 * `crowded`: both sides need more than there is, so there's no line that keeps them apart.
 */
function lineAt(length, first, second) {
  const middle = Math.floor(length / 2);
  if (first + second > length) return { at: middle, crowded: true };
  return { at: Math.min(Math.max(middle, first), length - second), crowded: false };
}

/**
 * Each window's frame, with the halves and corners meeting along one line down the screen and one across it. With no
 * room for one line (a tall window top left, another bottom right), each column has a line across of its own, or each
 * row its own down: four that would fit are never left lying over one another.
 * @param {{x:number, y:number, width:number, height:number}} area  a display's usable area
 * @param {{where:string, minW?:number, minH?:number}[]} tiles  minW, minH: the least it's been found to go, if that's known
 * @returns {{x:number, y:number, w:number, h:number}[]}
 */
export function tileFrames(area, tiles) {
  const lineFor = (axis, among) => {
    const least = (side) => Math.max(0, ...among.filter(({ where }) => PARTS[where]?.[axis] === side).map((tile) => tile[axis === 'column' ? 'minW' : 'minH'] || 0));
    return lineAt(axis === 'column' ? area.width : area.height, least(0), least(1));
  };
  /** The line for the windows on one side of the other axis only. A half that runs the whole way has one edge, so there's one line. */
  const apart = (axis, other) => tiles.every(({ where }) => PARTS[where]?.[axis] === undefined || PARTS[where][other] !== undefined) && [0, 1].map((side) => lineFor(axis, tiles.filter(({ where }) => PARTS[where]?.[other] === side)));
  const down = lineFor('column', tiles);
  const across = lineFor('row', tiles);
  // Only one of the two is ever broken: both would leave a gap or an overlap in the middle.
  const rows = across.crowded && apart('row', 'column');
  const columns = !rows && down.crowded && apart('column', 'row');
  /** One side of a line: where it starts and how long it is. A far side with no room for its window still ends at the screen's edge. */
  const span = (side, from, length, line, min) => {
    if (side === undefined) return [from, length];
    if (side === 0) return [from, line.at];
    const size = line.crowded ? Math.max(length - line.at, min || 0) : length - line.at;
    return [from + length - size, size];
  };
  return tiles.map(({ where, minW, minH }) => {
    const { column, row } = PARTS[where] || {};
    const [x, w] = span(column, area.x, area.width, (columns && columns[row]) || down, minW);
    const [y, h] = span(row, area.y, area.height, (rows && rows[column]) || across, minH);
    return { x, y, w, h };
  });
}

/** Whether two frames are the same one, give or take the rounding. */
export const sameFrame = (one, other) => !!one && !!other && ['x', 'y', 'w', 'h'].every((side) => Math.abs(one[side] - other[side]) <= SNUG);

/** Whether one frame lies over part of another, by more than the rounding. */
export const overlaps = (one, other) => Math.min(one.x + one.w, other.x + other.w) - Math.max(one.x, other.x) > SNUG && Math.min(one.y + one.h, other.y + other.h) - Math.max(one.y, other.y) > SNUG;

/** How finely a window is looked at for what lies over it: so many places across, and as many down. */
const LOOKS = 12;

/** Whether more than half of a window is behind these others. */
export function mostlyBehind(frame, others) {
  let behind = 0;
  for (let i = 0; i < LOOKS * LOOKS; i++) {
    const x = frame.x + (frame.w * ((i % LOOKS) + 0.5)) / LOOKS;
    const y = frame.y + (frame.h * (Math.floor(i / LOOKS) + 0.5)) / LOOKS;
    if (others.some((one) => x > one.x && x < one.x + one.w && y > one.y && y < one.y + one.h)) behind += 1;
  }
  return behind > (LOOKS * LOOKS) / 2;
}

/** Where each is, as it's said: "Spotify’s on the left". */
const SPOTS = { left: 'on the left', right: 'on the right', top: 'in the top half', bottom: 'in the bottom half', 'top-left': 'top left', 'top-right': 'top right', 'bottom-left': 'bottom left', 'bottom-right': 'bottom right', full: 'full size', center: 'in the middle', fullscreen: 'full screen' };

const joined = (parts) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] || '');

/**
 * A window that wouldn't go as small as its place, in a sentence: '' when every one of them fits.
 * Only the window that wouldn't, never one beside it that was given more for its sake.
 * @param {{name:string, where:string, area:object, minW?:number, minH?:number, over?:boolean}[]} tiles  over: it still lies over another
 */
export function tightLine(tiles) {
  const names = (list) => joined([...new Set(list.map(({ name }) => name))]);
  const over = tiles.filter((tile) => tile.over);
  if (over.length > 1) return `${names(over)} won’t go small enough to fit together, so they still overlap.`;
  const wide = tiles.filter(({ where, area, minW }) => PARTS[where]?.column !== undefined && minW > area.width / 2 + SNUG);
  if (wide.length === 1) return `${wide[0].name} won’t go narrower than ${Math.round((wide[0].minW / wide[0].area.width) * 100)}% of the screen.`;
  if (wide.length) return `${names(wide)} won’t go as narrow as half the screen.`;
  const tall = tiles.filter(({ where, area, minH }) => PARTS[where]?.row !== undefined && minH > area.height / 2 + SNUG);
  if (tall.length === 1) return `${tall[0].name} won’t go shorter than ${Math.round((tall[0].minH / tall[0].area.height) * 100)}% of the screen.`;
  return tall.length ? `${names(tall)} won’t go as short as half the screen.` : '';
}

/** How much smaller than its place a window may be, and still be said to fill it: a terminal goes by whole letters. */
export const SLACK = 24;

/**
 * What was arranged, in as few words as will do: "Spotify’s on the left and VS Code’s on the right, half each."
 * @param {{name:string, where:string, frame?:object, asked?:object, area?:object, minW?:number, minH?:number, over?:boolean}[]} tiles
 */
export function arrangedLine(tiles) {
  const spots = joined(tiles.map(({ name, where }) => `${name}’s ${SPOTS[where]}`));
  const tight = tightLine(tiles);
  // One that won't grow (Calculator) leaves its place part empty: neither half nor edge to edge.
  const small = tiles.filter(({ frame, asked }) => frame && asked && (asked.w - frame.w > SLACK || asked.h - frame.h > SLACK));
  if (small.length) return [`${spots}.`, `${joined(small.map(({ name }) => name))} won’t go any bigger.`, tight].filter(Boolean).join(' ');
  if (tight) return `${spots}${tiles.some((tile) => tile.over) ? '' : ', edge to edge'}. ${tight}`;
  const sides = tiles.map(({ where }) => where).sort().join();
  return `${spots}${sides === 'left,right' ? ', half each' : ''}.`;
}
