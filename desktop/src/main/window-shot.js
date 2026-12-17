/**
 * A picture of the window the assistant read, as the screen shows it, with
 * each control's id drawn on it (agent/marks.js): for a model that can see,
 * when the window's words aren't enough. The display is captured, cut to the
 * window, made no wider than a model needs and sent as a JPEG.
 *
 * macOS gives Jester the screen only with Screen Recording allowed, and asking
 * without it would put up the system's prompt in the middle of a task, so
 * nothing is captured until it's allowed. Jester's own windows over the
 * window (the overlays, the stop button, his own window) are seen through for the moment it takes.
 *
 * Password fields, and fields for a card, a bank account, an ID or a one-time code, are blacked out in it (marks.js
 * secretFields), with a margin. While macOS Secure Input is on (some app is taking a password in secret, maybe in a
 * panel over the window that the read doesn't see) no picture is taken at all.
 *
 * The fields' places are checked twice, because a picture is only as safe as the read its black boxes come from:
 * - a read cut off at its limit (a long checkout page) or of a page not built yet may leave a card field out, so the
 *   window is read again, whole, just to look (the driver's `peek`, numbered for nothing); still not whole, a web page
 *   or a sign-in or payment window isn't pictured;
 * - the page can move between the read and the capture (a banner sliding in, a scroll settling), so it's read again
 *   right after: the fields must be where they were, or the picture isn't sent.
 *
 * Electron's parts come in as deps, so this runs in tests without it.
 */

import { chooseMarks, drawMarks, maskBoxes, mayHideSecrets, readWhole, sameBoxes, secretFields } from './agent/marks.js';

/** Wide enough for the numbers to stay legible: the extension's width. */
export const SHOT_MAX_WIDTH = 1280;
/**
 * No taller than a model takes whole: a picture with a longer side is made smaller on its way in, and a place the
 * model then gives in it (a click by x and y) would be a place in a picture nobody else has.
 */
export const SHOT_MAX_HEIGHT = 1568;
const JPEG_QUALITY = 75;
/** For the window server to take Jester's hidden windows off the screen before it's captured. */
const HIDE_MS = 120;

/** Why there's no picture while Secure Input is on. */
const SECURE_INPUT = 'No picture while macOS Secure Input is on (something on screen is taking a password or other secret): work from the screen text.';
const UNPLACED = 'A password or card field couldn’t be blacked out in the picture, so it wasn’t sent: work from the screen text.';
const NOT_WHOLE = 'No picture: the page couldn’t be read whole, so a password or card field on it might not be blacked out. Work from the screen text.';
const MOVED = 'The picture wasn’t sent: the window moved while it was taken, and a password or card field in it might have come out from under its black box. Take the picture again.';
const UNCHECKED = 'The picture wasn’t sent: the window couldn’t be read again to check its password and card fields were blacked out. Work from the screen text.';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const intersect = (a, b) => {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.width) - x;
  const h = Math.min(a.y + a.h, b.y + b.height) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
};
const meets = (bounds, area) => !!intersect(area, bounds);

/**
 * Where the window is in a capture of its display: the part of it on that
 * display, in the capture's pixels.
 * @param {{x:number, y:number, w:number, h:number}} region  the window on the display, in DIPs
 * @param {{x:number, y:number, width:number, height:number}} bounds  the display's, in DIPs
 * @param {{width:number, height:number}} size  the capture's, in pixels
 */
export function cropFor(region, bounds, size) {
  const kx = size.width / bounds.width;
  const ky = size.height / bounds.height;
  const x = Math.max(0, Math.round((region.x - bounds.x) * kx));
  const y = Math.max(0, Math.round((region.y - bounds.y) * ky));
  return { x, y, width: Math.min(size.width - x, Math.round(region.w * kx)), height: Math.min(size.height - y, Math.round(region.h * ky)) };
}

/**
 * What a picture shows, as the driver places things: the part of the window in it ({x, y, w, h}, in the driver's own
 * coordinates) and the picture's size in pixels. A place in the picture is then a place on screen (host.js locate).
 * The window's frame is known both ways (the driver's, and Electron's DIPs), so the part pictured is worked out
 * as a share of it: no display's scale is needed.
 * @param {{x:number, y:number, w:number, h:number}} frame  the window, as the driver gave it
 * @param {{x:number, y:number, w:number, h:number}} dip  the same window in DIPs
 * @param {{x:number, y:number, w:number, h:number}} region  the part of it pictured, in DIPs
 * @param {{width:number, height:number}} size  the picture's
 */
export function viewOf(frame, dip, region, size) {
  const kx = frame.w / dip.w;
  const ky = frame.h / dip.h;
  return { x: frame.x + (region.x - dip.x) * kx, y: frame.y + (region.y - dip.y) * ky, w: region.w * kx, h: region.h * ky, width: size.width, height: size.height };
}

/**
 * @param {object} deps
 * @param {{getSources: Function}} deps.capturer  Electron's desktopCapturer
 * @param {{getDisplayMatching: Function}} deps.screen  Electron's screen
 * @param {{createFromBitmap: Function}} deps.images  Electron's nativeImage
 * @param {() => boolean} deps.allowed  whether the OS lets Jester capture the screen
 * @param {() => object[]} [deps.ownWindows]  Jester's BrowserWindows
 * @param {(frame:object) => object|null} [deps.toDip]  a driver frame in Electron's DIPs (driver.js toDipFrame)
 * @param {(ms:number) => Promise<void>} [deps.wait]
 * @param {() => Promise<boolean|null>} [deps.secureInput]  whether macOS Secure Input is on (the driver's
 *   `secureInput`); null when it can't be told
 * @param {(snapshot:object) => Promise<object|null>} [deps.peek]  the same window read again, whole, without
 *   numbering it for acting (the driver's `snapshot` with `peek`); null when it can't be
 * @returns {Function & {allowed: () => boolean}}
 *   (snapshot, {goal}) => {ok:true, image:{mimeType, data}, marked:number[], masked:number, width, height, view} | {ok:false, detail};
 *   masked: how many secret fields were blacked out
 *   view: what the picture shows, for a place in it to be found on screen (viewOf)
 */
export function createWindowShot({ capturer, screen, images, allowed, ownWindows = () => [], toDip = (frame) => frame, wait = pause, maxWidth = SHOT_MAX_WIDTH, maxHeight = SHOT_MAX_HEIGHT, secureInput = async () => false, peek = null }) {
  const secretTyping = async () => (await Promise.resolve().then(secureInput).catch(() => null)) === true;
  const lookAgain = async (snapshot) => (peek ? await Promise.resolve().then(() => peek(snapshot)).catch(() => null) : null);
  async function shoot(snapshot, { goal = '' } = {}) {
    if (!allowed()) return { ok: false, detail: 'Pictures of the screen aren’t allowed now: work from the screen text.' };
    if (await secretTyping()) return { ok: false, detail: SECURE_INPUT };
    const window = toDip(snapshot?.window?.frame);
    if (!(window?.w > 0 && window?.h > 0)) return { ok: false, detail: 'The window has no place on screen to take a picture of.' };
    const display = screen.getDisplayMatching({ x: Math.round(window.x), y: Math.round(window.y), width: Math.round(window.w), height: Math.round(window.h) });
    const region = display && intersect(window, display.bounds);
    if (!region) return { ok: false, detail: 'The window is off the screen.' };
    const pixels = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
    // Where its secret fields are: from the read, when it's whole; else from a whole read just to look.
    let before = snapshot;
    if (!readWhole(before)) before = (await lookAgain(snapshot)) || snapshot;
    if (!readWhole(before) && (mayHideSecrets(snapshot) || mayHideSecrets(before))) return { ok: false, detail: NOT_WHOLE };

    // Jester's own windows over it are seen through for the picture, not hidden: hidden and shown again, one comes
    // back in front of the app being worked on (2026-11-14: his window over Calculator, and every step after the
    // picture failed as "Calculator isn't in front any more"). Each keeps its place among the windows.
    const inTheWay = ownWindows()
      .filter((win) => !win.isDestroyed() && win.isVisible() && meets(win.getBounds(), region))
      .map((win) => ({ win, opacity: win.getOpacity() }));
    let sources;
    try {
      for (const { win } of inTheWay) win.setOpacity(0);
      if (inTheWay.length) await wait(HIDE_MS);
      sources = await capturer.getSources({ types: ['screen'], thumbnailSize: pixels, fetchWindowIcons: false });
    } catch (err) {
      return { ok: false, detail: `The picture couldn’t be taken: ${String(err?.message || err).slice(0, 120)}` };
    } finally {
      for (const { win, opacity } of inTheWay) if (!win.isDestroyed()) win.setOpacity(opacity);
    }
    const source = sources.find((item) => String(item.display_id) === String(display.id)) || (sources.length === 1 ? sources[0] : null);
    const capture = source?.thumbnail;
    if (!capture || capture.isEmpty()) return { ok: false, detail: 'The picture came back empty.' };
    // Turned on while it was taken: it's thrown away.
    if (await secretTyping()) return { ok: false, detail: SECURE_INPUT };
    // And where they are now: the page may have moved since they were read.
    const after = peek ? await lookAgain(snapshot) : null;

    const cut = capture.crop(cropFor(region, display.bounds, capture.getSize()));
    // Made to fit both ways, its shape kept: one scale turns a place in it back into a place on screen.
    const size = cut.getSize();
    const fit = Math.min(1, maxWidth / size.width, maxHeight / size.height);
    const picture = fit < 1 ? cut.resize({ width: Math.max(1, Math.round(size.width * fit)), quality: 'good' }) : cut;
    const { width, height } = picture.getSize();
    // DIPs to the picture's pixels.
    const scale = width / region.w;
    const boxOf = (element) => {
      const frame = element.frame ? toDip(element.frame) : null;
      return frame && { x: (frame.x - region.x) * scale, y: (frame.y - region.y) * scale, w: frame.w * scale, h: frame.h * scale };
    };
    const items = (snapshot.elements || []).map((element) => ({ element, box: boxOf(element) }));
    // A secret field with no place to black out was refused before the picture (marks.js pictureRefusal); one that
    // can't be placed now isn't sent either.
    const secrets = secretFields(before).map(boxOf);
    if (peek) {
      if (!after) {
        if (secrets.length || mayHideSecrets(before)) return { ok: false, detail: UNCHECKED };
      } else {
        if (!readWhole(after) && (mayHideSecrets(after) || mayHideSecrets(before))) return { ok: false, detail: NOT_WHOLE };
        const now = secretFields(after).map(boxOf);
        if (now.some((box) => !box) || secrets.some((box) => !box)) return { ok: false, detail: UNPLACED };
        if (!sameBoxes(secrets, now)) return { ok: false, detail: MOVED };
        secrets.push(...now);
      }
    }
    if (secrets.some((box) => !box)) return { ok: false, detail: UNPLACED };
    const marks = chooseMarks(items, { width, height, goal });
    const drawn = drawMarks(maskBoxes(picture.toBitmap(), width, height, secrets), width, height, marks);
    const jpeg = images.createFromBitmap(drawn, { width, height }).toJPEG(JPEG_QUALITY);
    return {
      ok: true,
      image: { mimeType: 'image/jpeg', data: jpeg.toString('base64') },
      marked: marks.map((mark) => mark.id),
      masked: secretFields(before).length,
      width,
      height,
      view: viewOf(snapshot.window.frame, window, region, { width, height })
    };
  }
  shoot.allowed = allowed;
  return shoot;
}
