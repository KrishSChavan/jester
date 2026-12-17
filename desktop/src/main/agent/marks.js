/**
 * The numbers drawn on a picture of the window, for a model that can see it
 * (Set-of-Marks, as the extension's screenshots have): each control's own id
 * in a yellow box on it, the same id its screen line has, so the model acts
 * on what it saw with the ids it already knows.
 *
 * Pure: controls and their boxes in the picture in; which are numbered, and
 * the numbers painted into raw pixels, out.
 */

import { goalWords, hasWord } from './screen.js';

/** More than this and the numbers would hide what the picture is for. */
export const MAX_MARKS = 60;
/** Words, not controls: nothing to press. */
const UNMARKED = new Set(['text', 'heading']);
/** Smaller than this in the picture, a box can't be seen to hold anything. */
const MIN_SIDE = 4;

/** Digits 0-9, five pixels by seven, a row to a number (the left pixel the high bit). */
const DIGITS = [
  [14, 17, 19, 21, 25, 17, 14],
  [4, 12, 4, 4, 4, 4, 14],
  [14, 17, 1, 2, 4, 8, 31],
  [31, 2, 4, 2, 1, 17, 14],
  [2, 6, 10, 18, 31, 2, 2],
  [31, 16, 30, 1, 1, 17, 14],
  [6, 8, 16, 30, 17, 17, 14],
  [31, 1, 2, 4, 8, 8, 8],
  [14, 17, 17, 14, 17, 17, 14],
  [14, 17, 17, 15, 1, 2, 12]
];
/** Each font pixel is this many of the picture's: about the extension's bold 16 px, once a Retina capture is made 1280 wide. */
const SCALE = 2;
/** The outline's width, as the extension's. */
const LINE = 2;
const PAD = 2;
const LABEL_H = 7 * SCALE + PAD * 2;
const YELLOW = [255, 212, 0];
const INK = [0, 0, 0];

/** How wide a number's box is. */
export const labelWidth = (id) => String(id).length * (5 * SCALE + SCALE) - SCALE + PAD * 2;

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Which controls get a number, and where it goes: the unnamed first (the
 * picture is all that names them), then those the goal's words are in, then
 * the rest; at most MAX_MARKS, and never a number over another. A control
 * whose number finds no room is left unmarked.
 * @param {{element:object, box:{x:number, y:number, w:number, h:number}}[]} items  each control's box, in the picture's pixels
 * @param {{width:number, height:number, goal?:string, max?:number}} picture
 * @returns {{id:number, box:object, label:{x:number, y:number, w:number, h:number}}[]}  in id order
 */
export function chooseMarks(items, { width, height, goal = '', max = MAX_MARKS }) {
  const words = goalWords(goal);
  const seen = (item) => {
    const { box } = item;
    if (!box || !(box.w >= MIN_SIDE && box.h >= MIN_SIDE)) return false;
    // Mostly out of the picture: scrolled away, or in another window.
    const w = Math.min(box.x + box.w, width) - Math.max(box.x, 0);
    const h = Math.min(box.y + box.h, height) - Math.max(box.y, 0);
    return w >= MIN_SIDE && h >= MIN_SIDE && w * h >= (box.w * box.h) / 2;
  };
  const rank = ({ element }) => {
    const said = [element.label, typeof element.value === 'string' ? element.value : '', element.placeholder].filter(Boolean).join(' ').toLowerCase();
    return (element.label ? 0 : 8) + words.reduce((sum, word) => sum + (hasWord(said, word) ? 3 : 0), 0) + (element.focused ? 2 : 0) + (element.role === 'row' ? 0 : 1);
  };
  const candidates = items.filter((item) => Number.isSafeInteger(item.element?.id) && !UNMARKED.has(item.element.role) && seen(item));
  const ranked = candidates.map((item, order) => ({ item, order, points: rank(item) })).sort((a, b) => b.points - a.points || a.order - b.order);
  const placed = [];
  for (const { item } of ranked) {
    if (placed.length >= max) break;
    const { box, element } = item;
    const w = labelWidth(element.id);
    const h = LABEL_H;
    const clamp = (x, y) => ({ x: Math.round(Math.max(0, Math.min(width - w, x))), y: Math.round(Math.max(0, Math.min(height - h, y))), w, h });
    // Inside its top left, above it, inside its top right, to its left.
    const spots = [clamp(box.x, box.y), clamp(box.x, box.y - h), clamp(box.x + box.w - w, box.y), clamp(box.x - w, box.y)];
    const label = spots.find((spot) => !placed.some((mark) => overlaps(mark.label, spot)));
    if (label) placed.push({ id: element.id, box, label });
  }
  return placed.sort((a, b) => a.id - b.id);
}

/**
 * Paints the marks into a picture's pixels, in place: a yellow outline
 * round each control, and its number, black on yellow.
 * @param {Uint8Array} pixels  BGRA, four bytes a pixel, rows packed: what Electron's
 *   nativeImage.toBitmap() gives on macOS and Windows
 */
export function drawMarks(pixels, width, height, marks) {
  const dot = (x, y, [r, g, b]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const at = (y * width + x) * 4;
    pixels[at] = b;
    pixels[at + 1] = g;
    pixels[at + 2] = r;
    pixels[at + 3] = 255;
  };
  const fill = (x, y, w, h, color) => {
    for (let row = Math.max(0, y); row < Math.min(height, y + h); row++) for (let col = Math.max(0, x); col < Math.min(width, x + w); col++) dot(col, row, color);
  };
  for (const { box } of marks) {
    const [x, y, w, h] = [box.x, box.y, box.w, box.h].map(Math.round);
    fill(x, y, w, LINE, YELLOW);
    fill(x, y + h - LINE, w, LINE, YELLOW);
    fill(x, y, LINE, h, YELLOW);
    fill(x + w - LINE, y, LINE, h, YELLOW);
  }
  // Numbers after every outline, so no outline crosses one.
  for (const { id, label } of marks) {
    fill(label.x, label.y, label.w, label.h, INK);
    fill(label.x + 1, label.y + 1, label.w - 2, label.h - 2, YELLOW);
    [...String(id)].forEach((digit, place) => {
      const left = label.x + PAD + place * (5 * SCALE + SCALE);
      DIGITS[digit].forEach((bits, row) => {
        for (let col = 0; col < 5; col++) if (bits & (16 >> col)) fill(left + col * SCALE, label.y + PAD + row * SCALE, SCALE, SCALE, INK);
      });
    });
  }
  return pixels;
}

/**
 * What a field asks for that no picture shows, as its name or hint says it (macOS's accessibility tree has no
 * autocomplete to go by): a card's number, its code or expiry, a bank account (IBAN, routing or account number), a
 * social security number, a one-time code.
 */
const SECRET_FIELD =
  /\b(?:card ?(?:number|no\.?|#)|credit card|debit card|cc ?(?:number|num|#)|cvv2?|cvc2?|csc|security code|card code|expir(?:y|ation|es)|exp(?:iry)? ?date|mm ?\/ ?yy|iban|routing number|account number|sort code|ssn|social security|national insurance|one[- ]time (?:code|password|passcode)|otp|verification code|security pin|passcode|2fa|two[- ]factor|authenticat(?:ion|or) code)\b/i;
/** Fields a secret is typed into or picked in (an expiry month's popup). Words and buttons aren't. */
const FIELD_ROLES = new Set(['password', 'textfield', 'searchfield', 'textarea', 'combobox', 'popup']);
/** A card's number, whatever the field is called: 13 to 19 figures, in groups or not, that pass the Luhn check. */
export function looksLikeCardNumber(text) {
  const digits = String(text || '').replace(/[\s-]/g, '');
  if (!/^\d{13,19}$/.test(digits) || /^(\d)\1+$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let figure = Number(digits[digits.length - 1 - i]);
    if (i % 2) figure = figure * 2 > 9 ? figure * 2 - 9 : figure * 2;
    sum += figure;
  }
  return sum % 10 === 0;
}

/**
 * The fields on screen a picture blacks out: every password field, and every field for a card, bank, ID or
 * one-time code (SECRET_FIELD), or holding what reads as a card's number.
 * @returns {object[]}  the snapshot's own elements
 */
export function secretFields(snapshot) {
  return (snapshot?.elements || []).filter((element) => {
    if (element.role === 'password') return true;
    if (!FIELD_ROLES.has(element.role)) return false;
    if (SECRET_FIELD.test(`${element.label || ''} ${element.placeholder || ''} ${element.in || ''}`)) return true;
    return typeof element.value === 'string' && looksLikeCardNumber(element.value);
  });
}

/** A frame a field can be blacked out by: somewhere, of some size. */
const hasFrame = (element) => Number.isFinite(element?.frame?.x) && Number.isFinite(element?.frame?.y) && element.frame.w >= 0 && element.frame.h >= 0;

/**
 * Why no picture may be taken of this screen, or '' when one may. A password or card field is blacked out in the
 * picture (the user, 2026-12-17: pictures of sign-in and checkout pages, with those fields blacked out), so it's
 * refused only when such a field has no place on screen to black out.
 */
export function pictureRefusal(snapshot) {
  const unplaced = secretFields(snapshot).filter((element) => !hasFrame(element));
  if (unplaced.some((element) => element.role === 'password')) return 'No picture while a password field is on screen that can’t be blacked out in it: work from the screen text.';
  if (unplaced.length) return 'No picture while a card field or code field is on screen that can’t be blacked out in it: work from the screen text.';
  return '';
}

/** How far past a secret field's frame it's blacked out, in the picture's pixels: a frame a little off still covers it. */
export const MASK_MARGIN = 4;

/**
 * A read with everything on screen in it: not cut off at its limit (`truncated`), nor a browser page not built yet
 * (`unbuilt`). Only from a whole read can it be known that no password or card field goes unblacked in a picture.
 */
export const readWhole = (snapshot) => !!snapshot && Array.isArray(snapshot.elements) && !snapshot.truncated && !snapshot.unbuilt;

const BROWSERS = /^(?:google chrome(?: (?:beta|dev|canary))?|chrome|chromium|safari(?: technology preview)?|firefox|microsoft edge|edge|msedge|arc|brave browser|brave|opera|vivaldi|orion|duckduckgo|dia|zen(?: browser)?)$/i;
const SIGN_IN_WORDS = /\b(?:password|passcode|sign[- ]?in|log[- ]?in|checkout|check out|payment|billing)\b/i;

/**
 * Whether a read that isn't whole may leave a secret field out: any web page (a sign-in or checkout can be anywhere
 * on one), or a window whose title or words read talk of passwords, cards or paying.
 */
export function mayHideSecrets(snapshot) {
  if (BROWSERS.test(String(snapshot?.app?.name || '').trim())) return true;
  const words = [snapshot?.window?.title, ...(snapshot?.elements || []).flatMap((element) => [element.label, element.placeholder, element.in])].filter(Boolean).join(' \n ');
  return SECRET_FIELD.test(words) || SIGN_IN_WORDS.test(words);
}

/**
 * Whether two lists of secret fields' boxes are the same fields in the same places, each edge within `margin`: a
 * page that moved between its read and its picture (a banner sliding in, a scroll settling) has fields where no
 * black box was put.
 * @param {{x:number, y:number, w:number, h:number}[]} before
 * @param {{x:number, y:number, w:number, h:number}[]} after
 */
export function sameBoxes(before, after, margin = MASK_MARGIN) {
  const near = (a, b) => ['x', 'y', 'w', 'h'].every((side) => Math.abs(a[side] - b[side]) <= margin);
  return after.every((box) => before.some((was) => near(was, box))) && before.every((was) => after.some((box) => near(was, box)));
}

/**
 * Paints each box solid black, in place, with MASK_MARGIN round it and rounded outwards: a secret field's frame,
 * in the picture's pixels. Before the numbers go on, so a field's own number still shows on it.
 * @param {Uint8Array} pixels  BGRA, as drawMarks takes them
 * @param {{x:number, y:number, w:number, h:number}[]} boxes
 */
export function maskBoxes(pixels, width, height, boxes, margin = MASK_MARGIN) {
  for (const box of boxes) {
    if (![box?.x, box?.y, box?.w, box?.h].every(Number.isFinite)) continue;
    const left = Math.max(0, Math.floor(box.x - margin));
    const top = Math.max(0, Math.floor(box.y - margin));
    const right = Math.min(width, Math.ceil(box.x + box.w + margin));
    const bottom = Math.min(height, Math.ceil(box.y + box.h + margin));
    for (let row = top; row < bottom; row++) {
      for (let col = left; col < right; col++) {
        const at = (row * width + col) * 4;
        pixels[at] = 0;
        pixels[at + 1] = 0;
        pixels[at + 2] = 0;
        pixels[at + 3] = 255;
      }
    }
  }
  return pixels;
}
