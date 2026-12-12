/**
 * The browser agent's hands (browser-agent.js asks, this does): each tool as Chrome's own input and pictures, the way
 * Claude in Chrome works them. A ref is scrolled into view and pressed at a point where a press reaches it; a
 * coordinate is a pixel of the latest screenshot, mapped back to the page; a press is a real mouse's move, pause,
 * down and up. The agent's cursor glides there first, and the page's edge glows while a task runs.
 *
 * Jester's own rules stay with every step: the user is asked before anything sensitive (agent-permissions.js), a
 * password or payment field is never typed into, a page that asks who's there (a profile picker) is the user's to
 * answer (chooser.js), and a destination nobody named is sensitive. Nothing here runs script in the page.
 */
import { requiresConfirmation } from '../common/agent-permissions.js';
import { chooserStep, chooserPick } from '../common/chooser.js';
import { parseCombo } from './real-input.js';

/** The longest edge and the most pixels a screenshot is sent at: about 1,500 tokens a picture. */
export const SHOT = Object.freeze({ edge: 1568, pixels: 1150000, quality: 75 });
const MESSAGE_MS = 8000;
const LOAD_MS = 4000;

/** A JPEG's width and height, from its frame header: no decoding. */
export function jpegSize(base64) {
  const head = atob(String(base64).slice(0, 87380));
  for (let at = 2; at + 9 < head.length;) {
    if (head.charCodeAt(at) !== 0xff) { at++; continue; }
    const marker = head.charCodeAt(at + 1);
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
    const length = (head.charCodeAt(at + 2) << 8) | head.charCodeAt(at + 3);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: (head.charCodeAt(at + 5) << 8) | head.charCodeAt(at + 6), width: (head.charCodeAt(at + 7) << 8) | head.charCodeAt(at + 8) };
    }
    at += 2 + length;
  }
  return null;
}

/** How big a capture of a view this size should be: fitted to SHOT, never enlarged. Scale is of device pixels. */
export function shotScale(width, height, dpr = 1) {
  const deviceWidth = width * dpr;
  const deviceHeight = height * dpr;
  return Math.min(1, SHOT.edge / Math.max(deviceWidth, deviceHeight), Math.sqrt(SHOT.pixels / (deviceWidth * deviceHeight)));
}

/** A point in a screenshot's pixels as a point on the page, or why it can't be. */
export function pagePoint(point, frame) {
  const [x, y] = point;
  if (!frame) return { x, y };
  if (x > frame.imageWidth + 2 || y > frame.imageHeight + 2) {
    return { error: `(${Math.round(x)}, ${Math.round(y)}) is outside the latest screenshot (${frame.imageWidth}×${frame.imageHeight}). Take a new screenshot if the page changed.` };
  }
  return { x: Math.min(frame.viewWidth - 1, x * frame.viewWidth / frame.imageWidth), y: Math.min(frame.viewHeight - 1, y * frame.viewHeight / frame.imageHeight) };
}

const quoted = (text) => `“${String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)}”`;
const sleep = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener?.('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

/**
 * @param {object} deps
 * @param {object} deps.realInput  real-input.js
 * @param {object} [deps.chrome]  the extension's chrome API
 * @param {string[]} deps.pageScripts  agent-page.js, page-refs.js, content.js, in order
 * @param {() => Promise<string>} deps.boundary  the permission boundary in Settings
 * @param {(run, label:string) => Promise<boolean>} deps.approve  the user's yes to one step
 * @param {(run, question:string, options:string[]) => Promise<string|null>} deps.question  the user's answer
 * @param {(run, action:object) => Promise<object>} deps.execute  the worker's own browser, navigation and player steps
 * @param {(run) => Promise<object>} deps.observe  agent-page.js's reading of the page, for the chooser guard
 * @param {(tab) => Promise<string>} deps.pageAccess  why a page can't be acted on, or ''
 * @param {(base64:string, rects:object[], scale:number) => Promise<string>} [deps.cover]  greys sensitive fields out
 * @param {(run, addresses:string[]) => void} [deps.seen]  sites the page links to: following them needs no extra say-so
 * @param {boolean} [deps.mac]
 * @param {(run, host:string) => Promise<{ok:boolean, code?:string, service?:string, why?:string}>} [deps.codeFor]  a
 *   verification code that came by text to the user's Mac, for the site the task is signing in at, from Jester Desktop
 *   over the local link (desktop-link.js `code`): matched and asked about there, and never shown to the model here
 */
/** After a texted code is typed (enter_code), no screenshot goes to the model for this long. */
const CODE_PICTURE_MS = 2 * 60_000;

export function createAgentHands({ realInput, chrome = globalThis.chrome, pageScripts, boundary, approve, question, execute,
  observe, pageAccess, cover = null, seen = () => undefined, mac = false, codeFor = null }) {
  /** tabId → the latest screenshot's size and the view it was of: what a model's coordinates are in. */
  const frames = new Map();

  function timeout(promise, ms, what) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} didn’t answer in time.`)), ms);
    })]).finally(() => clearTimeout(timer));
  }

  /** A page tool (page-refs.js) in the tab's top frame, loading it first where it isn't yet. */
  async function page(tabId, op, payload = {}) {
    const send = () => timeout(chrome.tabs.sendMessage(tabId, { type: 'jester/refs', op, ...payload }, { frameId: 0 }), MESSAGE_MS, 'The page');
    try {
      let answer = await send();
      if (answer?.code === 'no_refs') {
        await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: pageScripts.filter((file) => !/content\.js$/.test(file)) });
        answer = await send();
      }
      return answer || { ok: false, detail: 'The page gave no answer.' };
    } catch (error) {
      if (/didn’t answer in time/.test(error.message)) return { ok: false, detail: 'The page didn’t answer in time: it may be busy or frozen.' };
      try {
        await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: pageScripts });
        return (await send()) || { ok: false, detail: 'The page gave no answer.' };
      } catch (again) {
        return { ok: false, detail: `I can’t reach this page: ${String(again?.message || again).slice(0, 160)}` };
      }
    }
  }

  const layer = (tabId, options) => page(tabId, 'layer', { options }).catch(() => undefined);

  /** Chrome's own input for this tab, attached once a task; false where it can't be (DevTools open on the tab). */
  async function hands(run) {
    if (run.syntheticOnly) return false;
    return realInput.ensure(run.tabId);
  }

  async function asks(run, label) {
    run.approvals ||= 0;
    const allowed = await approve(run, label);
    if (!allowed) {
      run.abort?.();
      return false;
    }
    run.approvals++;
    return true;
  }

  /** The user's say-so for a step, where the rules call for it: true to go ahead; 'asked' when they were asked and said yes. */
  async function allowed(run, about, label) {
    if (!requiresConfirmation(await boundary(), about.category)) return true;
    return (await asks(run, label)) && 'asked';
  }

  /**
   * After the user's yes, which takes seconds: the press goes where the thing they said yes to is now, and only if
   * it's still that thing. Until 2026-12-11 it went to the point taken before they were asked: in a mail list a new
   * message came in meanwhile, every row moved down, and the Delete pressed was the row above the one they'd agreed to.
   * @returns {{at:object}|{error:string}}
   */
  async function stillThere(run, input, about, where, moved) {
    let at = where;
    if (input.ref && !moved) {
      const found = await locate(run, { ref: input.ref });
      if (found.error) return { error: `It went from the page while the user was being asked, so nothing was pressed. ${found.error}` };
      at = { ...where, x: found.x, y: found.y };
    }
    const now = await page(run.tabId, 'about', { where: { x: at.x, y: at.y }, kind: 'click' });
    const wanted = moved ? where.name : about.name;
    const same = now?.ok && (now.ref && about.ref && !moved ? now.ref === about.ref : !wanted || now.name === wanted);
    return same ? { at } : { error: `The page changed while the user was being asked: what is there now isn’t ${quoted(wanted || 'what they said yes to')}, so nothing was pressed. Look at the page again.` };
  }

  /** Where a ref or coordinate is on the page now, scrolled into view if a ref isn't. */
  async function locate(run, input) {
    if (input.ref) {
      const found = await page(run.tabId, 'point', { ref: input.ref });
      if (!found?.ok) return { error: found?.detail || 'That ref couldn’t be found.', gone: !!found?.gone };
      return { x: found.x, y: found.y, name: found.name, role: found.role, ref: input.ref };
    }
    if (input.point) {
      const at = pagePoint(input.point, frames.get(run.tabId));
      if (at.error) return at;
      return { x: at.x, y: at.y, name: '', role: '', point: input.point };
    }
    const view = await page(run.tabId, 'view');
    return { x: (view?.width || 800) / 2, y: (view?.height || 600) / 2, name: '', role: '' };
  }

  /**
   * The chooser guard: a press on one of a page's "who's there" choices (a profile, an account) goes ahead only for
   * the one the user named, in this task or before; with none named they're asked, and nothing is pressed meanwhile.
   */
  async function chooser(run, about, at) {
    const seen = await observe(run).catch(() => null);
    if (!seen?.ok || !about.agentId) return { at };
    const step = chooserStep({ elements: seen.elements || [], targetId: about.agentId, goal: [run.goal, run.meant].filter(Boolean).join(' '),
      ways: run.ways || [], url: seen.url, title: seen.title });
    if (!step) return { at };
    const elsewhere = async (id) => {
      const other = await page(run.tabId, 'pointForAgent', { id });
      return other?.ok ? { x: other.x, y: other.y, name: other.name } : null;
    };
    if (step.do === 'click') {
      if (step.elementId === about.agentId) return { at };
      const other = await elsewhere(step.elementId);
      return other ? { at: other, note: ` (on the ${step.about} screen, ${step.name} is the one the user chose)` } : { at };
    }
    run.chooserAsked ||= new Set();
    const key = `${step.about}|${step.options.join('|')}`;
    if (run.chooserAsked.has(key)) return { refuse: `The user didn’t choose a ${step.about} when asked. Don’t pick one: finish with success false and say you weren’t sure which to use.` };
    run.chooserAsked.add(key);
    const answer = await question(run, step.question, step.options);
    if (!answer) return { refuse: `No answer came when the user was asked which ${step.about} to use. Finish with success false and say you weren’t sure which to use.` };
    const meant = chooserPick(step.choices, answer, { strict: true, plainly: true }) || chooserPick(step.choices.slice(0, step.options.length), answer);
    if (!meant) return { refuse: `The user answered “${String(answer).slice(0, 80)}”, which names none of the choices: do what it says, but don't pick one of them yourself.` };
    run.chose?.push({ about: step.about, choice: meant.name.slice(0, 80) });
    run.ways = [...(run.ways || []), `${step.about}: ${meant.name}`];
    const target = meant.ids.includes(about.agentId) ? at : await elsewhere(meant.id);
    return target ? { at: target, note: ` (the user chose ${meant.name})` } : { refuse: `The user chose ${meant.name}, which is no longer on the page. Read the page again.` };
  }

  /** What a step leaves behind that the model should know: the page went somewhere, or a tab opened. */
  async function aftermath(run, before) {
    // Long enough for a link's navigation to have started, which is what's looked for.
    await sleep(80, run.signal);
    let tab = await chrome.tabs.get(run.tabId).catch(() => null);
    for (const until = Date.now() + LOAD_MS; tab?.status === 'loading' && Date.now() < until && !run.signal?.aborted;) {
      await sleep(150, run.signal);
      tab = await chrome.tabs.get(run.tabId).catch(() => null);
    }
    const notes = [];
    if (tab && before.url && tab.url !== before.url) notes.push(` The page went to ${tab.url.slice(0, 160)}.`);
    const opened = (await chrome.tabs.query({}).catch(() => [])).filter((other) => !before.tabs.has(other.id) && other.openerTabId === run.tabId);
    if (opened.length) notes.push(` It opened a new tab (${opened.map((other) => other.id).join(', ')}): use tabs switch to work there.`);
    return notes.join('');
  }

  async function snapshot(run) {
    const tab = await chrome.tabs.get(run.tabId).catch(() => null);
    const tabs = new Set((await chrome.tabs.query({}).catch(() => [])).map((other) => other.id));
    return { url: tab?.url || '', tabs };
  }

  // ---------------------------------------------------------------------------
  // Pictures
  // ---------------------------------------------------------------------------
  async function screenshot(run, { region = null } = {}) {
    const tabId = run.tabId;
    if (run.codeTypedAt && Date.now() - run.codeTypedAt < CODE_PICTURE_MS) return { ok: false, text: 'No screenshots for a couple of minutes after a texted code was typed: use read_page to see how the sign-in went.' };
    if (!(await hands(run))) return { ok: false, text: 'Screenshots need Chrome’s debugger for this tab, which isn’t available (is DevTools open on it?). Use read_page.' };
    const view = await page(tabId, 'view');
    if (!view?.ok) return { ok: false, text: view?.detail || 'The page couldn’t be measured.' };
    const frame = frames.get(tabId);
    let clip;
    if (region) {
      if (!frame) return { ok: false, text: 'Take a screenshot before zooming into one.' };
      const [x0, y0, x1, y1] = region;
      const a = pagePoint([x0, y0], frame);
      const b = pagePoint([Math.min(x1, frame.imageWidth), Math.min(y1, frame.imageHeight)], frame);
      if (a.error || b.error) return { ok: false, text: a.error || b.error };
      const width = Math.max(4, b.x - a.x);
      const height = Math.max(4, b.y - a.y);
      // Up to the screenshot's size again, from a part of it: a closer look, never past the real pixels × 2.
      const scale = Math.min(2, SHOT.edge / Math.max(width * view.dpr, height * view.dpr));
      clip = { x: view.scrollX + a.x, y: view.scrollY + a.y, width, height, scale };
    } else {
      clip = { x: view.scrollX, y: view.scrollY, width: view.width, height: view.height, scale: shotScale(view.width, view.height, view.dpr) };
    }
    await layer(tabId, { hidden: true });
    let data;
    try {
      data = await realInput.capture(tabId, { clip, quality: SHOT.quality });
    } catch (error) {
      return { ok: false, text: `The screenshot couldn’t be taken: ${String(error?.message || error).slice(0, 160)}` };
    } finally {
      await layer(tabId, { hidden: false });
    }
    const size = jpegSize(data) || { width: Math.round(clip.width * clip.scale * view.dpr), height: Math.round(clip.height * clip.scale * view.dpr) };
    // Password and payment fields never reach a model, even as pictures, nor in a closer look at part of the page:
    // there each is moved to where it is in the part looked at. (Until 2026-12-11 a zoom left every one uncovered.)
    const masks = (view.masks || []).map((mask) => (region ? { ...mask, x: mask.x - (clip.x - view.scrollX), y: mask.y - (clip.y - view.scrollY) } : mask))
      .filter((mask) => !region || (mask.x < clip.width && mask.y < clip.height && mask.x + mask.w > 0 && mask.y + mask.h > 0));
    if (masks.length) {
      // A picture with such a field in it that can't be covered isn't sent.
      if (!cover) return { ok: false, text: 'There’s a password or payment field there, and it can’t be greyed out of a picture here: use read_page.' };
      try {
        data = await cover(data, masks, size.width / (region ? clip.width : view.width));
      } catch {
        return { ok: false, text: 'There’s a password or payment field there, and it couldn’t be greyed out of the picture: use read_page.' };
      }
    }
    if (!region) frames.set(tabId, { imageWidth: size.width, imageHeight: size.height, viewWidth: view.width, viewHeight: view.height });
    return { ok: true, image: { mimeType: 'image/jpeg', data },
      text: region ? `A closer look at [${region.join(', ')}]. Coordinates still mean pixels of the full screenshot.${masks.length ? ' Password and payment fields are greyed out.' : ''}`
        : `Screenshot of the page, ${size.width}×${size.height}.${masks.length ? ' Password and payment fields are greyed out.' : ''}` };
  }

  // ---------------------------------------------------------------------------
  // The tools
  // ---------------------------------------------------------------------------
  async function press(run, input, { status } = {}) {
    const tabId = run.tabId;
    const at = await locate(run, input);
    if (at.error) return { ok: false, gone: at.gone, text: at.error };
    await status?.(at.name);
    const about = await page(tabId, 'about', { where: input.ref ? { ref: input.ref } : { x: at.x, y: at.y }, kind: 'click' });
    if (!about?.ok) return { ok: false, target: at.name, text: about?.sensitive ? 'That’s a password or payment field: only the user fills those.' : about?.detail || 'The page couldn’t say what is there.' };
    const guard = about.chooser ? await chooser(run, about, at) : { at };
    if (guard.refuse) return { ok: false, target: about.name || at.name, text: guard.refuse };
    // What the press is on, as the page says: or, the guard having moved it, the choice the user named.
    const name = guard.at !== at ? guard.at.name || about.name : about.name || at.name;
    const verb = input.clicks === 2 ? 'Double-click' : input.clicks === 3 ? 'Triple-click' : input.button === 'right' ? 'Right-click' : 'Click';
    const said = await allowed(run, about, `${verb} ${quoted(name || 'that')}`);
    if (!said) return { ok: false, refused: true, target: name, text: 'The user said no, so it wasn’t pressed.' };
    let where = guard.at;
    if (said === 'asked') {
      const now = await stillThere(run, input, about, where, guard.at !== at);
      if (now.error) return { ok: false, target: name, text: now.error };
      where = now.at;
    }
    if (!(await hands(run))) return fallbackClick(run, about, name);
    const before = await snapshot(run);
    const modifiers = String(input.modifiers || '').toLowerCase().split('+').reduce((bits, key) =>
      bits | ({ alt: 1, option: 1, ctrl: 2, control: 2, cmd: 4, command: 4, meta: 4, shift: 8 }[key.trim()] || 0), 0);
    try {
      // The pointer is there first, so the page's hover happens while the drawn cursor glides over: no pause of its own.
      await realInput.hover(tabId, where.x, where.y);
      await layer(tabId, { glow: true, cursor: { x: where.x, y: where.y } });
      await layer(tabId, { cursor: { x: where.x, y: where.y, press: true } });
      await realInput.click(tabId, where.x, where.y, { button: input.button || 'left', count: input.clicks || 1, modifiers, settleMs: 0 });
    } catch (error) {
      return { ok: false, uncertain: true, target: name, text: `The press may not have landed (${String(error?.message || error).slice(0, 120)}). Look before trying again.` };
    }
    const after = await aftermath(run, before);
    const what = `${about.role && about.role !== 'page' ? `${about.role} ` : ''}${name ? quoted(name) : ''}`.trim() || 'the page';
    return { ok: true, target: name, text: `${verb}ed ${what}${input.ref ? ` [${input.ref}]` : ` at (${Math.round(input.point?.[0] ?? where.x)}, ${Math.round(input.point?.[1] ?? where.y)})`}.${guard.note || ''}${after}` };
  }

  /** Without the debugger, a click the page script makes: fewer sites take it, but most do. */
  async function fallbackClick(run, about, name) {
    if (!about.agentId) return { ok: false, target: name, text: 'Chrome’s debugger isn’t available on this tab (is DevTools open?), and there is no control there to press another way.' };
    const result = await chrome.tabs.sendMessage(run.tabId, { type: 'jester/agent-execute', action: { action: 'click', elementId: about.agentId },
      options: { boundary: await boundary(), approved: true } }, { frameId: 0 }).catch(() => null);
    return result?.ok ? { ok: true, target: name, text: `Clicked ${quoted(name)} (without Chrome's debugger, so check it took).` }
      : { ok: false, target: name, text: result?.detail || 'The click didn’t go through.' };
  }

  async function hover(run, input, { status } = {}) {
    const at = await locate(run, input);
    if (at.error) return { ok: false, gone: at.gone, text: at.error };
    await status?.(at.name);
    if (!(await hands(run))) return { ok: false, text: 'Pointing needs Chrome’s debugger, which isn’t available on this tab.' };
    await layer(run.tabId, { glow: true, cursor: { x: at.x, y: at.y } });
    await realInput.hover(run.tabId, at.x, at.y);
    await sleep(250, run.signal);
    return { ok: true, target: at.name, text: `Pointing at ${at.name ? quoted(at.name) : `(${Math.round(at.x)}, ${Math.round(at.y)})`}.` };
  }

  async function drag(run, input, { status } = {}) {
    let from = await locate(run, { ref: input.from.ref, point: input.from.point });
    if (from.error) return { ok: false, gone: from.gone, text: `Start: ${from.error}` };
    const to = await locate(run, { ref: input.to.ref, point: input.to.point });
    if (to.error) return { ok: false, gone: to.gone, text: `End: ${to.error}` };
    // Bringing the end into view may have moved the start.
    if (input.from.ref && input.to.ref) from = await locate(run, { ref: input.from.ref });
    await status?.(from.name);
    const about = await page(run.tabId, 'about', { where: { x: from.x, y: from.y }, kind: 'click' });
    if (!about?.ok) return { ok: false, text: about?.detail || 'The page couldn’t say what is there.' };
    if (!(await allowed(run, about, `Drag ${quoted(about.name || 'that')}`))) return { ok: false, refused: true, text: 'The user said no, so nothing was dragged.' };
    if (!(await hands(run))) return { ok: false, text: 'Dragging needs Chrome’s debugger, which isn’t available on this tab.' };
    await layer(run.tabId, { glow: true, cursor: { x: from.x, y: from.y } });
    await realInput.drag(run.tabId, from, to);
    await layer(run.tabId, { cursor: { x: to.x, y: to.y } });
    return { ok: true, target: about.name, text: `Dragged from (${Math.round(from.x)}, ${Math.round(from.y)}) to (${Math.round(to.x)}, ${Math.round(to.y)}).` };
  }

  async function type(run, input, { status } = {}) {
    if (input.ref) {
      const clicked = await press(run, { ref: input.ref, button: 'left', clicks: 1 }, { status });
      if (!clicked.ok) return clicked;
    }
    const about = await page(run.tabId, 'about', { where: { focused: true }, kind: 'type' });
    if (!about?.ok) return { ok: false, text: about?.sensitive ? 'That’s a password or payment field: only the user types there.' : about?.detail || 'There’s nowhere to type.' };
    await status?.(about.name);
    const into = about.field && about.name ? ` into ${quoted(about.name)}` : '';
    // Each line break is an Enter (real-input.js), which may send the message or submit the form: judged as that
    // too, and said. Until 2026-12-11 only the typing was judged, and the question showed no line break at all.
    const enters = (String(input.text).match(/\r\n|\r|\n/g) || []).length;
    let judged = about;
    if (enters) {
      const enter = await page(run.tabId, 'about', { where: { focused: true }, kind: 'press_key', extra: { key: 'Enter' } });
      if (!enter?.ok) return { ok: false, text: enter?.detail || 'There’s nowhere to type.' };
      if (enter.category === 'sensitive' && about.category !== 'sensitive') judged = { ...about, category: 'sensitive' };
    }
    const lines = enters ? `, pressing Enter ${enters === 1 ? `after ${quoted(String(input.text).split(/\r\n|\r|\n/)[0])}` : `${enters} times`} (it may send or submit it)` : '';
    if (!(await allowed(run, judged, `Type ${quoted(input.text)}${into}${lines}`))) return { ok: false, refused: true, text: 'The user said no, so nothing was typed.' };
    if (!(await hands(run))) return { ok: false, text: 'Typing needs Chrome’s debugger, which isn’t available on this tab.' };
    if (input.clear) {
      await realInput.combo(run.tabId, mac ? 'cmd+a' : 'ctrl+a', { mac });
      await realInput.combo(run.tabId, 'Backspace', { mac });
    }
    await realInput.type(run.tabId, input.text);
    return { ok: true, target: about.name, text: `Typed ${quoted(input.text)}${into || (about.field ? '' : ' (no field had the focus: the page got the keys)')}.` };
  }

  /**
   * A verification code that came by text, typed where the sign-in asks for it (enter_code): the box, or a figure in
   * each of a row of boxes, with Chrome's own keys. Asked of Jester Desktop for this tab's site; the boxes are marked
   * the user's own first, so what's typed is never read back to the model or shown in a picture. What comes back says
   * it was typed, never what.
   */
  async function enterCode(run, input, { status } = {}) {
    const tabId = run.tabId;
    if (!codeFor) return { ok: false, text: 'Codes that come by text need Jester Desktop linked, with Messages on: ask the user to type it.' };
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    let url = null;
    try { url = new URL(tab?.url || ''); } catch { url = null; }
    // A code goes only to a secure page (or one on this computer), and only the site's own name goes to the app.
    if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) return { ok: false, text: 'A code is only typed into a secure (https) page.' };
    const field = await page(tabId, 'codeField', { ref: input.ref });
    if (!field?.ok) return { ok: false, gone: !!field?.gone, text: field?.detail || 'That isn’t a field a code goes in.' };
    await status?.(field.name || 'the code field');
    const got = await codeFor(run, url.hostname);
    if (run.signal?.aborted) return { ok: false, text: 'Stopped.' };
    if (!got?.ok || typeof got.code !== 'string' || !got.code) return { ok: false, text: got?.why || 'No verification code came by text for this.' };
    // Waiting for it took a while: still the same site, and the same field, or it isn't typed at all.
    const nowTab = await chrome.tabs.get(tabId).catch(() => null);
    let nowHost = '';
    try { nowHost = new URL(nowTab?.url || '').hostname; } catch { nowHost = ''; }
    const fresh = nowHost === url.hostname ? await page(tabId, 'codeField', { ref: input.ref }) : null;
    if (!fresh?.ok) return { ok: false, text: 'The page changed while the code was on its way, so it wasn’t typed. Read the page again; if it still asks for the code, try enter_code again.' };
    if (!(await hands(run))) return { ok: false, text: 'Typing needs Chrome’s debugger, which isn’t available on this tab.' };
    const points = Array.isArray(fresh.points) ? fresh.points.filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y)) : [];
    if (!points.length) return { ok: false, text: 'The code field couldn’t be found on screen.' };
    const code = got.code;
    const boxes = points.length > 1 && points.length >= code.length;
    await realInput.click(tabId, points[0].x, points[0].y, { button: 'left', count: 1, settleMs: 0 });
    if (!boxes) {
      // What the field holds already (a code tried before) goes first.
      await realInput.combo(tabId, mac ? 'cmd+a' : 'ctrl+a', { mac });
      await realInput.combo(tabId, 'Backspace', { mac });
    }
    await realInput.type(tabId, code);
    // A row of boxes that doesn't move on by itself: a figure typed into each.
    if (boxes) {
      const filled = await page(tabId, 'codeFilled');
      if (filled?.ok && filled.filled < Math.min(filled.boxes, code.length)) {
        for (let i = 0; i < code.length && i < points.length; i++) {
          await realInput.click(tabId, points[i].x, points[i].y, { button: 'left', count: 1, settleMs: 0 });
          await realInput.combo(tabId, 'Backspace', { mac });
          await realInput.type(tabId, code[i]);
        }
      }
    }
    // For a moment after, no picture of the page goes to the model: a code drawn where the page shows it is in one.
    run.codeTypedAt = Date.now();
    return { ok: true, target: field.name, text: `Typed the ${got.service ? `${got.service} ` : ''}verification code that came by text${boxes ? `, a figure in each of the ${points.length} boxes` : ''}. You never see it. If the page doesn’t go on by itself, press its Continue, Next or Verify, then check the sign-in worked.` };
  }

  async function keys(run, input, { status } = {}) {
    const sequence = input.keys.trim().split(/\s+/);
    // Each key checked before any is pressed: a typo in the third shouldn't leave two pressed.
    let parsed;
    try { parsed = sequence.map((combo) => parseCombo(combo, { mac })); } catch (error) { return { ok: false, text: error.message }; }
    // What the keys would do where the focus is, by the rules: Enter submits, a letter types. Asked once for the lot,
    // about the most telling of them.
    let worst = null;
    for (const name of new Set(parsed.map((key) => (key.key.length === 1 ? 'a' : key.key)))) {
      const about = await page(run.tabId, 'about', { where: { focused: true }, kind: 'press_key', extra: { key: name } });
      if (!about?.ok) return { ok: false, text: about?.sensitive ? 'The focus is in a password or payment field: only the user types there.' : about?.detail || 'There’s nowhere for keys to go.' };
      if (!worst || (about.category === 'sensitive' && worst.category !== 'sensitive')) worst = about;
    }
    const focus = worst;
    await status?.(focus?.name || '');
    if (!(await allowed(run, worst, `Press ${input.keys}${worst?.name ? ` in ${quoted(worst.name)}` : ''}`))) return { ok: false, refused: true, text: 'The user said no, so no key was pressed.' };
    if (!(await hands(run))) return { ok: false, text: 'Keys need Chrome’s debugger, which isn’t available on this tab.' };
    const before = await snapshot(run);
    // A key that moves the focus (Tab, an arrow) takes the keys after it somewhere that wasn't judged: an Enter, a
    // Space or a letter after one is judged where the focus is then, and asked about there if it must be. Until
    // 2026-12-11 "Tab Enter" in one call pressed a "Delete everything" button that Enter alone would have asked about.
    let moved = false;
    const judgedAt = new Set([worst?.ref || '']);
    let pressed = 0;
    for (let round = 0; round < input.repeat; round++) {
      for (const [index, combo] of sequence.entries()) {
        if (run.signal?.aborted) return { ok: false, text: 'Stopped.' };
        const key = parsed[index];
        if (moved && (key.key === 'Enter' || key.key === ' ' || key.key.length === 1 || key.key === 'Backspace' || key.key === 'Delete')) {
          const there = await page(run.tabId, 'about', { where: { focused: true }, kind: 'press_key', extra: { key: key.key.length === 1 ? 'a' : key.key } });
          if (!there?.ok) return { ok: false, text: `Pressed ${pressed} of the keys; then ${there?.sensitive ? 'the focus was in a password or payment field' : there?.detail || 'there was nowhere for them to go'}, so the rest weren’t pressed.` };
          if (!judgedAt.has(there.ref || '') && !(await allowed(run, there, `Press ${combo}${there.name ? ` in ${quoted(there.name)}` : ''}`))) {
            return { ok: false, refused: true, text: `Pressed ${pressed} of the keys; the user said no to ${combo}${there.name ? ` in ${quoted(there.name)}` : ''}, so it and the rest weren’t pressed.` };
          }
          judgedAt.add(there.ref || '');
          moved = false;
        }
        await realInput.combo(run.tabId, combo, { mac });
        pressed += 1;
        if (/^(?:Tab|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|PageUp|PageDown|Home|End)$/.test(key.key)) moved = true;
      }
    }
    const after = await aftermath(run, before);
    return { ok: true, target: focus?.name || '', text: `Pressed ${input.keys}${input.repeat > 1 ? ` ${input.repeat} times` : ''}.${after}` };
  }

  async function scroll(run, input, { status } = {}) {
    const at = await locate(run, input);
    if (at.error) return { ok: false, gone: at.gone, text: at.error };
    await status?.(at.name);
    if (!(await hands(run))) return { ok: false, text: 'Scrolling needs Chrome’s debugger, which isn’t available on this tab.' };
    const distance = input.amount * 100;
    const [dx, dy] = { up: [0, -distance], down: [0, distance], left: [-distance, 0], right: [distance, 0] }[input.direction];
    const before = await page(run.tabId, 'view');
    await realInput.wheel(run.tabId, at.x, at.y, dx, dy);
    await sleep(300, run.signal);
    const after = await page(run.tabId, 'view');
    const moved = before?.ok && after?.ok && (before.scrollY !== after.scrollY || before.scrollX !== after.scrollX);
    const where = after?.ok ? ` The page is scrolled ${Math.round(after.scrollY)} of ${Math.max(0, Math.round(after.docHeight - after.height))} down.` : '';
    return { ok: true, text: `Scrolled ${input.direction}${at.name ? ` over ${quoted(at.name)}` : ''}.${moved ? where : ' The page itself didn’t move (something inside it may have scrolled, or it was already at the end).'}` };
  }

  async function act(run, tool, input, { status } = {}) {
    const tab = await chrome.tabs.get(run.tabId).catch(() => null);
    if (!tab) return { ok: false, text: 'The task’s tab was closed.' };
    if (!['tabs', 'navigate', 'media', 'wait'].includes(tool)) {
      const reason = await pageAccess(tab);
      if (reason) return { ok: false, text: `Jester can’t read or act on this page: ${reason}. tabs and navigate still work.` };
    }
    switch (tool) {
      case 'read_page': {
        const read = await page(run.tabId, 'read', { options: { filter: input.filter, ref: input.ref, maxChars: input.max_chars } });
        if (read?.ok) seen(run, [read.url, ...(read.links || [])]);
        return read?.ok ? { ok: true, text: read.text } : { ok: false, gone: !!read?.gone, text: read?.detail || 'The page couldn’t be read.' };
      }
      case 'find': {
        const found = await page(run.tabId, 'find', { options: { query: input.query } });
        return found?.ok ? { ok: true, text: found.text } : { ok: false, text: found?.detail || 'The page couldn’t be searched.' };
      }
      case 'page_text': {
        const read = await page(run.tabId, 'text', { options: { maxChars: input.max_chars } });
        return read?.ok ? { ok: true, text: `From ${read.from}:\n${read.text}` } : { ok: false, text: read?.detail || 'The page’s text couldn’t be read.' };
      }
      case 'screenshot': return screenshot(run);
      case 'zoom': return screenshot(run, { region: input.region });
      case 'click': return press(run, input, { status });
      case 'hover': return hover(run, input, { status });
      case 'drag': return drag(run, input, { status });
      case 'type': return type(run, input, { status });
      case 'key': return keys(run, input, { status });
      case 'scroll': return scroll(run, input, { status });
      case 'scroll_to': {
        const moved = await page(run.tabId, 'scrollTo', { ref: input.ref });
        return moved?.ok ? { ok: true, text: moved.detail } : { ok: false, gone: !!moved?.gone, text: moved?.detail || 'It couldn’t be scrolled to.' };
      }
      case 'set_value': {
        const about = await page(run.tabId, 'about', { where: { ref: input.ref }, kind: 'select', extra: { value: input.value } });
        if (!about?.ok) return { ok: false, gone: !!about?.gone, text: about?.sensitive ? 'That’s a password or payment field: only the user fills those.' : about?.detail || 'That field couldn’t be found.' };
        await status?.(about.name);
        if (!(await allowed(run, about, `Set ${quoted(about.name || 'a field')} to ${quoted(input.value)}`))) return { ok: false, refused: true, text: 'The user said no, so it wasn’t changed.' };
        const set = await page(run.tabId, 'setValue', { ref: input.ref, value: input.value });
        return set?.ok ? { ok: true, target: about.name, text: set.detail } : { ok: false, target: about.name, gone: !!set?.gone, text: set?.detail || 'It couldn’t be set.' };
      }
      case 'navigate': {
        const action = input.url ? { action: 'navigate', url: input.url } : { action: 'browser', op: input.go };
        const result = await execute(run, action);
        if (result?.ok && input.url) await page(run.tabId, 'layer', { options: { glow: true } });
        return { ok: !!result?.ok, refused: /not approved/i.test(result?.detail || ''), text: result?.detail || (result?.ok ? 'Done.' : 'It didn’t work.') };
      }
      case 'tabs': {
        const result = await execute(run, { action: 'browser', ...input });
        const listed = [...(result?.tabs || []), ...(result?.items || [])].slice(0, 40)
          .map((entry) => `${entry.id ?? entry.tabId ?? ''} ${entry.active ? '(this one) ' : ''}${String(entry.title || '').slice(0, 80)} — ${String(entry.url || '').slice(0, 120)}`.trim());
        if (result?.ok && Number.isInteger(result.tabId)) await layer(run.tabId, { glow: true });
        return { ok: !!result?.ok, refused: /not approved/i.test(result?.detail || ''), text: `${result?.detail || (result?.ok ? 'Done.' : 'It didn’t work.')}${listed.length ? `\n${listed.join('\n')}` : ''}` };
      }
      case 'media': {
        const result = await execute(run, { action: 'command', actionId: input.control });
        return { ok: !!result?.ok, text: result?.detail || (result?.ok ? 'Done.' : 'It didn’t work.') };
      }
      case 'wait':
        await sleep(input.seconds * 1000, run.signal);
        return { ok: true, text: `Waited ${input.seconds} second${input.seconds === 1 ? '' : 's'}.` };
      case 'enter_code':
        return enterCode(run, input, { status });
      default:
        return { ok: false, text: `There’s no tool called ${tool}.` };
    }
  }

  /**
   * The task's tab made ready: Chrome's debugger attached first, since its "started debugging" bar takes height from
   * the page as it appears and a page centred in the window moves with it; then the glowing edge.
   */
  async function begin(run) {
    if (!run.syntheticOnly && !realInput.attached?.(run.tabId) && await realInput.ensure(run.tabId).catch(() => false)) await sleep(250, run.signal);
    await layer(run.tabId, { glow: true });
  }
  async function end(tabId) { if (Number.isInteger(tabId)) await layer(tabId, { done: true }); frames.delete(tabId); }

  return { act, begin, end, frames };
}
