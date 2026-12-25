/**
 * The page as an outline of refs, the way Claude in Chrome reads one: each element in view is a line, and each gets a
 * ref ("ref_12") that stays its own for as long as that element lives. Two tiles both called "Letter E" are two
 * lines with two refs, never one. (2026-12-02: the old reader merged controls with the same name and surroundings;
 * Jester saw one "Letter E" in WESTERN and pressed Check a tile short.)
 *
 * Classic script, run after agent-page.js in the same isolated world: its naming, secret-field and permission rules
 * are the ones used here (globalThis.__jesterAgentPage.tools). Also draws the agent's cursor and glowing edge.
 *
 * globalThis.__jesterRefs:
 *   read({filter: 'visible'|'interactive'|'all', ref?, maxChars?}) → {ok, text, url, title} — by region, a dialog first
 *   find({query, limit?}) → {ok, text, count}
 *   point(ref) → {ok, x, y, role, name} — scrolled into view if it isn't, at a point where a press reaches it
 *   about({ref}|{x, y}|{focused: true}, kind, extra?) → {ok, category, label, url?, ref, role, name, agentId,
 *     chooser, field} — what an action there would act on, for the worker's approval rules
 *   setValue(ref, value) → {ok, detail}
 *   text({maxChars?}) → {ok, text}
 *   view({x, y}?) → {ok, width, height, scrollX, scrollY, docWidth, docHeight, dpr, visible, url, masks, drawn?}
 *     — `drawn`: what is at that point is painted or another document (a canvas, a frame, a video), not elements
 *   scrollTo(ref) → {ok, detail}
 *   mark() → {ok} — the page as it is just before a step, and watched from then on
 *   changes({quick?, maxMs?}) → {ok, changed, moved, fresh, still, text, news, links} — waits for the page to settle after
 *     the step, then says what's new, altered and gone since mark(); `fresh`: this document had no mark (it's a new one).
 *     No `changed` at all: it can't be said (a page too big to compare, a mark let go of, only what moves by itself)
 *   stand({ref?, text?, before?, typed?, on?}) → {ok, page, cut} before; {ok, page, cut, same, held, box, shown, more, row, control, opened, opener, writes, unread, code, asks, dialog} after
 *     — how something about to be sent, bought or deleted stands: with `before`, noted; after it, how its box, its words,
 *     its row and its button are, and what the page asks now. `page`: its text then, a line for each, its own frames' and
 *     web components' too; `cut`: there is more of it. `opener`: all the press did was open a box to write in; `writes`:
 *     the new boxes' names; `unread`: the press was in a frame, or on a drawing, that can't be read
 *   layer({glow?, cursor?: {x, y, press?}, hidden?, done?}) → {ok}
 *   codeField(ref) → {ok, name, points} — a verification code's box (or row of boxes, a figure each), marked the
 *     user's own (never read out again, greyed in pictures), with where each is to be pressed; never its value
 *   codeFilled() → {ok, boxes, filled} — how many of those boxes hold something: never what
 */
(() => {
  'use strict';
  // 2: codeField and codeFilled (2026-12-04). 3: regions, looks, what's covered, mark and changes (2026-12-24). An
  // older copy already in the page is replaced.
  if (globalThis.__jesterRefs?.version === 3) return;

  const LIMITS = Object.freeze({ visibleChars: 12000, allChars: 30000, maxChars: 60000, maxNodes: 12000, timeMs: 600,
    name: 100, text: 200, href: 90, options: 12, regions: 40, regionLeast: 700, coverTests: 300, coverMs: 200, prices: 40 });
  // What a step changed: how long the page may take to settle, and how much is said of it.
  const WATCH = Object.freeze({ keepMs: 20000, maxMs: 2500, firstMs: 220, quietMs: 140, movedQuietMs: 350, quickMs: 60, lateMs: 700, scanMs: 250,
    entries: 2500, label: 40, chars: 1600, movedChars: 6000, lines: 14, fewer: 6,
    // A list that goes on being added to is waited for this many tenths of a second; one known to never stop, for these.
    streams: 15, known: 3 });
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'BASE', 'PARAM', 'SOURCE', 'TRACK']);
  const PHRASING = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'BR', 'CITE', 'CODE', 'DATA', 'DFN', 'EM', 'I', 'KBD', 'MARK',
    'Q', 'S', 'SAMP', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TIME', 'U', 'VAR', 'WBR', 'IMG', 'FONT', 'LABEL']);
  const CONTROL_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
    'menuitemradio', 'option', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'treeitem', 'listbox', 'gridcell']);
  const LANDMARKS = new Set(['dialog', 'alertdialog', 'navigation', 'main', 'form', 'search', 'banner', 'contentinfo',
    'region', 'complementary', 'alert', 'status', 'menu', 'tablist', 'toolbar', 'grid', 'table', 'list', 'tree']);
  // Landmarks worth a line even without a name of their own: what they are says where the lines under them are.
  const ALWAYS_SHOWN = new Set(['dialog', 'alertdialog', 'alert', 'menu', 'tablist', 'search', 'complementary']);
  // The parts a page is made of, each read on its own with or without a name. The first in this list that has more to
  // say gets the room first: until 2026-12-24 the lines came in document order, and a long menu used up the room
  // before the main content was reached.
  const REGIONS = ['dialog', 'alertdialog', 'main', 'page', 'banner', 'complementary', 'navigation', 'contentinfo'];
  const REGION_NAMES = { complementary: 'aside', contentinfo: 'footer' };
  // Regions a page announces changes in: what they say is the news (a game's "Correct!", a form's error).
  const LIVE = new Set(['status', 'alert', 'log', 'timer', 'marquee']);
  // A class that says how a control looks now ("used", "correct"): games and custom widgets often say it no other way.
  const CLASS_STATE = /^(?:is-|has-|state-|--)?(used|active|selected|disabled|done|complete|completed|correct|incorrect|wrong|current|locked|filled|empty|checked|solved|revealed|found|present|absent|hit|miss)$/i;
  const CHOOSER_HINT = /who(?:['’]s| is) watching|(?:choose|select|pick) (?:an?|your|the) (?:account|profile)|^(?:switch profile to|switch to profile|continue as|sign in as)\s/i;
  const ACCENT = '#b79cff';

  const tools = () => globalThis.__jesterAgentPage?.tools || null;
  const tidy = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const quote = (value) => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const attr = (el, name) => el?.getAttribute?.(name) || '';

  // ---------------------------------------------------------------------------
  // Refs: element ⇄ "ref_N", for as long as the element lives
  // ---------------------------------------------------------------------------
  let counter = 0;
  const refs = new Map();
  let refOf = new WeakMap();

  function refFor(el) {
    const known = refOf.get(el);
    if (known && refs.get(known)?.deref() === el) return known;
    const id = `ref_${++counter}`;
    refs.set(id, new WeakRef(el));
    refOf.set(el, id);
    return id;
  }

  function prune() {
    for (const [id, ref] of refs) if (!ref.deref()?.isConnected) refs.delete(id);
  }

  /** The element a ref names, or why it can't be used. */
  function lookup(ref) {
    if (typeof ref !== 'string' || !/^ref_\d+$/.test(ref)) return { error: `“${String(ref).slice(0, 40)}” isn't a ref: use one like ref_12 from read_page or find.` };
    const el = refs.get(ref)?.deref();
    if (!el || !el.isConnected) {
      refs.delete(ref);
      return { error: `${ref} is no longer on the page. Read the page again for current refs.` };
    }
    return { el };
  }

  // ---------------------------------------------------------------------------
  // Roles, names, states
  // ---------------------------------------------------------------------------
  function roleOf(el) {
    const given = attr(el, 'role').trim().split(/\s+/)[0].toLowerCase();
    if (given && given !== 'presentation' && given !== 'none') return given;
    // An inline svg's tag is lowercase in an HTML page.
    const tag = el.tagName.toUpperCase();
    switch (tag) {
      case 'A': return el.hasAttribute('href') ? 'link' : 'generic';
      case 'BUTTON': return 'button';
      case 'INPUT': {
        const type = (el.type || 'text').toLowerCase();
        if (type === 'hidden') return 'hidden';
        if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
        if (type === 'checkbox' || type === 'radio') return type;
        if (type === 'range') return 'slider';
        if (type === 'number') return 'spinbutton';
        if (type === 'search') return 'searchbox';
        if (type === 'file') return 'file-input';
        if (['color', 'date', 'datetime-local', 'month', 'week', 'time'].includes(type)) return `${type}-picker`;
        return 'textbox';
      }
      case 'SELECT': return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
      case 'TEXTAREA': return 'textbox';
      case 'SUMMARY': return 'button';
      case 'DETAILS': return 'group';
      case 'IMG': return 'image';
      case 'SVG': return 'image';
      case 'NAV': return 'navigation';
      case 'MAIN': return 'main';
      case 'FORM': return 'form';
      case 'DIALOG': return 'dialog';
      case 'UL': case 'OL': return 'list';
      case 'LI': return 'listitem';
      case 'TABLE': return 'table';
      case 'VIDEO': return 'video';
      case 'AUDIO': return 'audio';
      case 'IFRAME': case 'FRAME': return 'iframe';
      case 'CANVAS': return 'canvas';
      case 'SECTION': return attr(el, 'aria-label') || attr(el, 'aria-labelledby') ? 'region' : 'generic';
      case 'ASIDE': return 'complementary';
      case 'HEADER': return el.closest?.('article,section,main,aside') ? 'generic' : 'banner';
      case 'FOOTER': return el.closest?.('article,section,main,aside') ? 'generic' : 'contentinfo';
      default:
        if (/^H[1-6]$/.test(tag)) return 'heading';
        if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'textbox';
        return 'generic';
    }
  }

  /** The element is one a person would press, type into or pick from. */
  function isControl(el, role) {
    if (role === 'hidden') return false;
    // A grid's cells are text unless the page made them pressable.
    if (role === 'gridcell') return el.hasAttribute('tabindex') || el.hasAttribute('onclick');
    if (CONTROL_ROLES.has(role) || role === 'file-input' || role.endsWith('-picker')) return true;
    if (el.hasAttribute('onclick')) return true;
    // tabindex on a plain element makes it a control; on a region or dialog it only moves the focus there.
    const tabindex = attr(el, 'tabindex');
    return tabindex !== '' && Number(tabindex) >= 0 && ['generic', 'image', 'listitem', 'canvas'].includes(role);
  }

  /** A pointer cursor with no control around it: a div or span the page listens to (game tiles, cards). */
  function pointerOnly(el) {
    if (!(el instanceof HTMLElement) || PHRASING.has(el.tagName) && el.tagName !== 'SPAN') return false;
    if (getComputedStyle(el).cursor !== 'pointer') return false;
    const parent = el.parentElement;
    return !parent || getComputedStyle(parent).cursor !== 'pointer';
  }

  function nameOf(el, role) {
    const helper = tools();
    const named = helper ? helper.nameOf(el) : tidy(attr(el, 'aria-label') || attr(el, 'title') || attr(el, 'alt') || el.textContent, LIMITS.name);
    if (role === 'image' && !attr(el, 'alt') && !attr(el, 'aria-label') && !attr(el, 'title')) return '';
    return tidy(named, LIMITS.name);
  }

  function landmarkName(el) {
    const label = attr(el, 'aria-label');
    if (label) return tidy(label, LIMITS.name);
    const by = attr(el, 'aria-labelledby').split(/\s+/).filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent || '').join(' ');
    return tidy(by, LIMITS.name);
  }

  function secretField(el) {
    // A box a verification code was typed into (codeField): the user's own from then on, like a password's.
    if (el?.getAttribute?.('data-jester-secret')) return true;
    const helper = tools();
    if (helper) return helper.secret(el);
    return /password|one-time-code|cc-/i.test(`${el.type || ''} ${attr(el, 'autocomplete')}`);
  }

  function fieldValue(el) {
    if (secretField(el)) return '';
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      if (['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'hidden'].includes((el.type || '').toLowerCase())) return '';
      return tidy(el.value, 80);
    }
    if (el.isContentEditable) return tidy(el.innerText, 80);
    return '';
  }

  function states(el, role, inView, filter, about = []) {
    const out = [];
    if (el.disabled === true || attr(el, 'aria-disabled') === 'true') out.push('disabled');
    if (role === 'checkbox' || role === 'radio' || role === 'switch' || role === 'menuitemcheckbox' || role === 'menuitemradio') {
      const checked = typeof el.checked === 'boolean' && el.tagName === 'INPUT' ? el.checked : attr(el, 'aria-checked') === 'true';
      out.push(checked ? 'checked' : 'unchecked');
    }
    if (attr(el, 'aria-selected') === 'true' || (el.tagName === 'OPTION' && el.selected)) out.push('selected');
    const expanded = attr(el, 'aria-expanded');
    if (expanded === 'true') out.push('expanded'); else if (expanded === 'false') out.push('collapsed');
    if (attr(el, 'aria-pressed') === 'true') out.push('pressed');
    const current = attr(el, 'aria-current');
    if (current && current !== 'false') out.push('current');
    if (el.required || attr(el, 'aria-required') === 'true') out.push('required');
    if (el.readOnly === true && /^(INPUT|TEXTAREA)$/.test(el.tagName)) out.push('readonly');
    if (attr(el, 'aria-invalid') === 'true') out.push('invalid');
    if (deepActive() === el) out.push('focused');
    if (/^(INPUT|TEXTAREA)$/.test(el.tagName) && secretField(el)) out.push('sensitive: the user types here, never Jester');
    const state = attr(el, 'data-state');
    if (state && /^[\w-]{1,20}$/.test(state)) out.push(`state: ${state}`);
    const classes = typeof el.className === 'string' ? el.className.split(/\s+/) : [];
    const looks = [...new Set(classes.map((name) => CLASS_STATE.exec(name)?.[1]?.toLowerCase()).filter(Boolean))].slice(0, 2);
    if (looks.length) out.push(`looks ${looks.join(', ')}`);
    out.push(...about);
    if (filter === 'all' && !inView) out.push('offscreen');
    return out.length ? ` (${out.join(', ')})` : '';
  }

  function deepActive() {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active === document.body ? null : active;
  }

  function shortHref(el) {
    const raw = attr(el, 'href');
    if (!raw || /^javascript:/i.test(raw)) return '';
    const safe = tools()?.safeUrl?.(raw) ?? raw;
    if (!safe) return '';
    try {
      const url = new URL(safe, location.href);
      const shown = url.origin === location.origin ? `${url.pathname}${url.search}${url.hash}` : url.href;
      return tidy(shown, LIMITS.href);
    } catch { return tidy(safe, LIMITS.href); }
  }

  function mediaState(el) {
    const time = (seconds) => {
      if (!Number.isFinite(seconds)) return '';
      const s = Math.round(seconds);
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    };
    const parts = [el.ended ? 'ended' : el.paused ? 'paused' : 'playing'];
    if (Number.isFinite(el.currentTime)) parts.push(`at ${time(el.currentTime)}${Number.isFinite(el.duration) ? ` of ${time(el.duration)}` : ''}`);
    if (el.muted) parts.push('muted');
    return ` ${parts.join(' ')}`;
  }

  // ---------------------------------------------------------------------------
  // Visibility
  // ---------------------------------------------------------------------------
  function shown(el, filter) {
    if (el.hidden && el.tagName !== 'DIALOG') return 'no';
    if (filter !== 'all' && attr(el, 'aria-hidden') === 'true') return 'no';
    if (typeof el.checkVisibility === 'function') {
      if (el.checkVisibility({ checkOpacity: filter !== 'all', checkVisibilityCSS: true })) return 'yes';
      // An element with no box of its own (display: contents) still holds ones that have.
      return getComputedStyle(el).display === 'contents' ? 'through' : 'no';
    }
    const style = getComputedStyle(el);
    if (style.display === 'contents') return 'through';
    return style.display !== 'none' && style.visibility !== 'hidden' && (filter === 'all' || style.opacity !== '0') ? 'yes' : 'no';
  }

  function inViewport(rect) {
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
  }

  function ownLayer(el) {
    return /^jester-/i.test(el.id || '') || el.hasAttribute?.('data-jester');
  }

  // ---------------------------------------------------------------------------
  // read: the outline
  // ---------------------------------------------------------------------------
  function directText(el) {
    let text = '';
    for (const node of el.childNodes) if (node.nodeType === 3) text += node.nodeValue;
    return tidy(text, LIMITS.text);
  }

  /** The end of a text that says that what comes next is hidden (agent-page.js redact, which has it on one line). */
  const SECRET_NAME = /\b(?:api[_ -]?key|access[_ -]?token|password|secret)\s*[:=]\s*$/i;

  /** Only inline children: the element's whole text is one line, and what's under it adds only controls. */
  function textBlock(el) {
    for (const child of el.children) if (!PHRASING.has(child.tagName)) return false;
    return true;
  }

  // How a thing looks, in a word or two: what a person takes in at a glance and a list of names leaves out.
  const NUMBER = /-?\d*\.?\d+/g;
  /** A colour by name, when it's one a person would name: '' for black, white and greys, and for ones Chrome gives another way. */
  function colourName(value) {
    if (!/^rgba?\(/.test(String(value))) return '';
    const [r, g, b, a = 1] = (String(value).match(NUMBER) || []).map(Number);
    if (a < 0.5) return '';
    const high = Math.max(r, g, b), low = Math.min(r, g, b);
    if (high < 70 || high - low < 70) return '';
    const turn = high === r ? ((g - b) / (high - low) + 6) % 6 : high === g ? (b - r) / (high - low) + 2 : (r - g) / (high - low) + 4;
    const hue = turn * 60;
    return hue < 16 || hue >= 345 ? 'red' : hue < 45 ? 'orange' : hue < 70 ? 'yellow' : hue < 165 ? 'green' : hue < 195 ? 'teal' : hue < 255 ? 'blue' : hue < 290 ? 'purple' : 'pink';
  }

  function looksOf(el, control, baseSize) {
    const style = getComputedStyle(el);
    const out = [];
    if (control) {
      const fill = colourName(style.backgroundColor);
      if (fill) out.push(`filled ${fill}`);
      else if (/gradient/.test(style.backgroundImage || '')) out.push('filled');
      else if (colourName(style.color) === 'red') out.push('red');
      if (Number(style.opacity) < 0.6) out.push('dimmed');
      return out;
    }
    // "<p><strong>…</strong></p>": the look is the one child's.
    const only = el.children.length === 1 && !directText(el) ? getComputedStyle(el.children[0]) : style;
    const size = parseFloat(only.fontSize);
    if (size >= baseSize * 1.5) out.push('large'); else if (size <= baseSize * 0.8) out.push('small');
    if (Number(only.fontWeight) >= 600) out.push('bold');
    const colour = colourName(only.color);
    if (colour) out.push(colour);
    if (/line-through/.test(only.textDecorationLine || '')) out.push('struck through');
    return out;
  }

  const PRICE = /(?:US\$|CA\$|A\$|[$€£¥₹])\s?\d[\d.,]*(?:\s?\/\s?(?:mo|month|yr|year|night|day|week))?|\d[\d.,]*\s?(?:€|£|USD|EUR|GBP|kr|zł)(?![\p{L}])/gu;
  const TAKES = /\b(?:add|buy|cart|basket|bag|book|select|choose|reserve|order|subscribe|get|rent|upgrade|start|join)\b/i;

  /** What a button to buy or choose is for: the card's heading and price. Two "Add to cart"s are told apart by nothing else. */
  function beside(el, name) {
    if (!TAKES.test(name) || (name.match(PRICE) || []).length) return '';
    for (let card = el.parentElement, up = 0; card && up < 5 && card !== document.body; card = card.parentElement, up++) {
      if (card.hasAttribute?.('data-jester-secret-area')) return '';
      const words = tidy(card.innerText, 401);
      if (words.length > 400) return '';
      const headings = card.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]');
      if (headings.length > 1) return '';
      const prices = [...new Set(words.match(PRICE) || [])];
      if (prices.length > 2) return '';
      if (!prices.length) continue;
      const was = [...card.querySelectorAll('s,del,strike')].flatMap((node) => String(node.textContent || '').match(PRICE) || []);
      const now = prices.filter((price) => !was.includes(price));
      const title = headings.length ? tidy(headings[0].innerText, 60) : '';
      const redact = tools()?.redact || tidy;
      return ` for ${title ? `${quote(redact(title, 60))}, ` : ''}${(now.length ? now : prices).join(' or ')}${now.length && was.length ? ` (was ${was[0]})` : ''}`;
    }
    return '';
  }

  /** Whether something else is on top of a control everywhere it could be pressed. */
  function coveredNow(el, rect) {
    if (typeof document.elementFromPoint !== 'function') return false;
    const left = Math.max(rect.left, 0), right = Math.min(rect.right, innerWidth), top = Math.max(rect.top, 0), bottom = Math.min(rect.bottom, innerHeight);
    if (right - left < 4 || bottom - top < 4) return false;
    const label = el.closest?.('label') || null;
    for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5], [0.5, 0.2], [0.5, 0.8]]) {
      const hit = topAt(el, left + (right - left) * fx, top + (bottom - top) * fy);
      // Its own holder there is a control that takes no presses itself, not one something lies over.
      if (!hit || hit === el || el.contains(hit) || hit.contains(el) || ownLayer(hit) || hit.closest?.('[id^="jester-"]')) return false;
      if ((label && label.contains(hit)) || Array.from(el.labels || []).some((own) => own.contains(hit))) return false;
    }
    return true;
  }

  /**
   * What's under these elements, by region: each line with what it is, kept apart so that a region can be cut without
   * the others losing by it. No more lines are kept than could be shown; the rest are counted.
   */
  function scan(roots, filter, { keep = LIMITS.visibleChars, timeMs = LIMITS.timeMs, looks = true, whole = null } = {}) {
    const links = new Set();
    const regions = [];
    const away = { above: 0, below: 0, side: 0 };
    const helper = tools();
    const started = performance.now();
    let visited = 0;
    let stopped = false;
    let coverTests = 0;
    let coverMs = 0;
    let priced = 0;
    const baseSize = parseFloat(getComputedStyle(document.body || document.documentElement).fontSize) || 16;
    const region = (kind, el, within) => {
      if (regions.length >= LIMITS.regions) return within;
      const one = { kind, el, name: el ? landmarkName(el) : '', within: within && within.kind !== 'page' ? within.kind : '', entries: [], size: 0, controls: 0, left: 0, leftControls: 0, order: regions.length };
      regions.push(one);
      return one;
    };
    const page = region('page', null, null);

    /** A line kept in its region, or counted. */
    function emit(into, el, depth, role, name, inView, { extra = '', control = false, about = [], card = '', covered = false } = {}) {
      const line = (more, after) => `${'  '.repeat(Math.min(depth, 12))}${role}${name ? ` ${quote(name)}` : ''} [${refFor(el)}]${states(el, role, inView, filter, more)}${extra}${after}`;
      const text = line(about, card);
      if (control) into.controls++;
      if (into.size + text.length > keep) {
        into.left++;
        if (control) into.leftControls++;
        return;
      }
      into.size += text.length + 1;
      // `plain`: without its looks or its card, which is what a step's before and after are compared by (changes).
      into.entries.push({ el, text, plain: about.length || card ? line([], '') : text, control, covered });
    }

    function controlExtra(el, role) {
      let extra = '';
      const href = role === 'link' ? shortHref(el) : '';
      if (href) {
        extra += ` → ${href}`;
        // Where the page links to, for the worker: a site seen linked may be opened without asking.
        try { if (links.size < 400) links.add(new URL(attr(el, 'href'), location.href).href); } catch { /* not an address */ }
      }
      const value = fieldValue(el);
      if (value) extra += ` value=${quote(value)}`;
      const placeholder = attr(el, 'placeholder');
      if (placeholder && !value) extra += ` placeholder=${quote(tidy(placeholder, 60))}`;
      if (el.tagName === 'SELECT') {
        const options = Array.from(el.options || []).slice(0, LIMITS.options)
          .map((option) => `${option.selected ? '*' : ''}${tidy(option.textContent, 40)}`).filter(Boolean);
        if (options.length) extra += ` options: ${options.join(' | ')}${el.options.length > LIMITS.options ? ` | …${el.options.length - LIMITS.options} more` : ''}`;
      }
      if (role === 'slider' || role === 'spinbutton') {
        const now = el.value ?? attr(el, 'aria-valuenow');
        if (now !== '' && now !== undefined) extra += ` value=${quote(tidy(now, 20))}`;
      }
      return extra;
    }

    /** The text before this one ended in the name of something hidden. */
    let namesSecret = false;

    function cardOf(el, role, name) {
      if (!looks || !name || priced >= LIMITS.prices || (role !== 'button' && role !== 'link')) return '';
      const card = beside(el, name);
      if (card) priced++;
      return card;
    }

    /** An element's own words, as a line; how what's under it is to be read. */
    function sayText(el, depth, at, inView) {
      // Inline-only children: the element's whole text is one line, and what's under it adds only controls.
      const block = textBlock(el);
      // A menu that is only its links says nothing of its own: "MugsPlatesBowls" and then each of them.
      if (block && el.children.length && !directText(el) && Array.from(el.children).every((child) => isControl(child, roleOf(child)))) return 'normal';
      const said = tidy(block ? el.innerText || '' : directText(el), LIMITS.text * 2);
      const safe = tidy(helper ? helper.redact(said, LIMITS.text) : said, LIMITS.text);
      if (!safe) return 'normal';
      // "Password:" on its own, and the password after a Copy button, in an element of its own: hidden as in one line.
      const text = namesSecret ? safe.replace(/^\S+/, '[redacted]') : safe;
      namesSecret = SECRET_NAME.test(said);
      const was = looks && block ? [...el.querySelectorAll('s,del,strike')].map((node) => tidy(node.textContent, 40)).filter(Boolean).join(' ') : '';
      emit(at, el, depth, 'text', text, inView, { about: looks ? looksOf(el, false, baseSize) : [], card: was && was !== text ? ` struck through: ${quote(was)}` : '' });
      return block ? 'text' : 'normal';
    }

    function walk(el, depth, mode, into) {
      if (stopped) return;
      if (++visited > LIMITS.maxNodes || performance.now() - started > timeMs) { stopped = true; return; }
      if (el.nodeType !== 1 || SKIP.has(el.tagName) || ownLayer(el)) return;
      const visibility = shown(el, filter);
      if (visibility === 'no') return;
      // Where a texted code was typed (codeField): one line, and nothing of what it shows.
      if (el.hasAttribute('data-jester-secret-area')) {
        emit(into, el, depth, 'group', 'Verification code, typed by Jester (never shown)', inViewport(el.getBoundingClientRect()));
        return;
      }
      const role = roleOf(el);
      // A part of the page of its own: a dialog wherever it is; an aside or a footer of an article stays in it.
      const inside = into.kind === 'page' || into.kind === 'banner';
      let at = into;
      if (mode !== 'control' && (role === 'dialog' || role === 'alertdialog' || role === 'navigation' || ((role === 'banner' || role === 'main' || role === 'complementary' || role === 'contentinfo') && inside))) {
        at = region(role, el, into);
      }
      const opened = at !== into;
      if (opened) depth = 1;
      if (visibility === 'through') {
        for (const child of el.children) walk(child, depth, mode, at);
        if (el.shadowRoot) for (const child of el.shadowRoot.children) walk(child, depth, mode, at);
        return;
      }
      const rect = el.getBoundingClientRect();
      const inView = inViewport(rect);
      const wanted = filter === 'all' || inView || el === whole;
      if (!inView && filter !== 'all' && rect.width > 0 && rect.height > 0) {
        if (rect.bottom <= 0) away.above++; else if (rect.top >= innerHeight) away.below++; else away.side++;
      }
      let control = isControl(el, role);
      if (!control && !opened && mode !== 'control' && role === 'generic' && inView && pointerOnly(el)) control = 'clickable';
      let childDepth = depth;
      let childMode = mode;

      if (control) {
        if (wanted) {
          const name = nameOf(el, role);
          let covered = false;
          if (looks && inView && coverTests < LIMITS.coverTests && coverMs < LIMITS.coverMs) {
            const from = performance.now();
            covered = coveredNow(el, rect);
            coverTests++;
            coverMs += performance.now() - from;
          }
          emit(at, el, depth, control === 'clickable' ? 'clickable' : role, name, inView,
            { extra: controlExtra(el, role), card: cardOf(el, role, name), control: true, covered, about: looks && role !== 'link' ? looksOf(el, true, baseSize) : [] });
          childDepth = depth + 1;
        }
        childMode = 'control';
      } else if (role === 'iframe') {
        if (wanted && filter !== 'interactive') emit(at, el, depth, 'iframe', tidy(attr(el, 'title') || attr(el, 'name'), LIMITS.name), inView, { extra: ' (its content isn’t read; use a screenshot)' });
        return;
      } else if (role === 'video' || role === 'audio') {
        if (wanted) emit(at, el, depth, role, tidy(attr(el, 'aria-label') || attr(el, 'title'), LIMITS.name), inView, { extra: mediaState(el) });
      } else if (filter !== 'interactive') {
        if (opened) {
          if (mode === 'normal' && wanted) childMode = sayText(el, depth, at, inView);
        } else if (role === 'heading') {
          if (wanted && mode !== 'control') {
            const level = /^H([1-6])$/.exec(el.tagName)?.[1] || attr(el, 'aria-level');
            emit(at, el, depth, 'heading', nameOf(el, role), inView, { extra: level ? ` level=${level}` : '' });
          }
          childMode = mode === 'control' ? 'control' : 'text';
        } else if (role === 'image' || role === 'canvas') {
          const name = role === 'canvas' ? tidy(attr(el, 'aria-label') || attr(el, 'title'), LIMITS.name) : nameOf(el, role);
          if (wanted && mode !== 'control' && (name || role === 'canvas') && rect.width >= 8 && rect.height >= 8) {
            emit(at, el, depth, role, name, inView, { extra: role === 'canvas' ? ' (drawn: use a screenshot to see it)' : '' });
          }
          if (el.tagName.toUpperCase() === 'SVG') return;
        } else if (LANDMARKS.has(role) && (landmarkName(el) || ALWAYS_SHOWN.has(role) || LIVE.has(role))) {
          // A status or alert is what it says ("Correct!", "Not a word"): its words are its name, said once.
          const live = LIVE.has(role) && !landmarkName(el);
          const name = live ? tidy(helper ? helper.redact(el.innerText || '', LIMITS.text) : el.innerText, LIMITS.text) : landmarkName(el);
          if (wanted && mode !== 'control' && (name || !live)) {
            emit(at, el, depth, REGION_NAMES[role] || role, name, inView);
            childDepth = depth + 1;
            if (live) childMode = 'text';
          }
        } else if (mode === 'normal' && wanted) {
          childMode = sayText(el, depth, at, inView);
        }
      }
      if (role === 'select' || el.tagName === 'SELECT') return;
      for (const child of el.children) walk(child, childDepth, childMode, at);
      if (el.shadowRoot) for (const child of el.shadowRoot.children) walk(child, childDepth, childMode, at);
    }

    const run = () => { for (const root of roots) walk(root, 0, 'normal', page); };
    if (helper?.readSnapshot) helper.readSnapshot(run); else run();
    // The newest dialog first (it's what the page is asking about now), then the rest as the page has them.
    const dialog = (one) => one.kind === 'dialog' || one.kind === 'alertdialog';
    // One with nothing in it to read is told only where it can be seen: a basket kept off the side of the page isn't open.
    const told = regions.filter((one) => one.entries.length || one.left || (dialog(one) && (filter === 'all' || inViewport(one.el.getBoundingClientRect()))));
    return { regions: [...told.filter(dialog).reverse(), ...told.filter((one) => !dialog(one))], away, links: [...links], stopped };
  }

  /** The regions as lines, within a length: each gets a little, and what's left goes to the ones that matter most. */
  function laidOut(regions, budget) {
    const rank = (one) => REGIONS.indexOf(one.kind);
    const room = new Map();
    let left = budget;
    for (const one of [...regions].sort((a, b) => rank(a) - rank(b))) {
      const least = Math.min(one.size, LIMITS.regionLeast, left);
      room.set(one, least);
      left -= least;
    }
    for (const one of [...regions].sort((a, b) => rank(a) - rank(b))) {
      const more = Math.min(one.size - room.get(one), left);
      room.set(one, room.get(one) + more);
      left -= more;
    }
    const alone = regions.length === 1 && regions[0].kind === 'page';
    const lines = [];
    let cut = 0;
    for (const one of regions) {
      const tested = one.entries.filter((entry) => entry.control);
      const behind = one.kind !== 'page' && tested.length > 2 && tested.every((entry) => entry.covered);
      if (!alone) {
        const name = REGION_NAMES[one.kind] || one.kind;
        lines.push(one.kind === 'page' ? 'the rest of the page:' : `${name}${one.name ? ` ${quote(one.name)}` : ''} [${refFor(one.el)}]${one.within ? ` (in the ${REGION_NAMES[one.within] || one.within})` : ''}${behind ? ' (covered by what’s on top of it)' : ''}`);
      }
      let size = 0;
      let kept = 0;
      let controls = 0;
      for (const { text, control, covered } of one.entries) {
        // One line that's a little over is kept rather than a region with nothing in it.
        if (size + text.length + 1 > room.get(one) && kept) break;
        size += text.length + 1;
        kept++;
        if (control) controls++;
        lines.push(`${text}${covered && !behind ? ' (covered)' : ''}`);
      }
      const out = one.entries.length - kept + one.left;
      if (out) {
        cut += out;
        const press = one.controls - controls;
        lines.push(`${alone ? '' : '  '}…${out} more here${press ? `, ${press} of them to press or type into` : ''}${one.el ? `: read_page with ref ${refFor(one.el)}` : ': use find, or the "interactive" filter'}`);
      }
    }
    return { lines, cut };
  }

  function outline({ filter = 'visible', ref = null, maxChars } = {}) {
    if (!['visible', 'interactive', 'all'].includes(filter)) filter = 'visible';
    const budget = Math.min(LIMITS.maxChars, Math.max(500, Number(maxChars) || (filter === 'all' ? LIMITS.allChars : LIMITS.visibleChars)));
    let root = document.body || document.documentElement;
    if (ref) {
      const found = lookup(ref);
      if (found.error) return { ok: false, detail: found.error };
      root = found.el;
    }
    const { regions, away, links, stopped } = scan([root], filter, { keep: budget, whole: ref ? root : null });
    const { lines, cut } = laidOut(regions, budget);
    prune();
    const scroller = document.scrollingElement || document.documentElement;
    const head = [
      `Page: ${tidy(document.title, 160) || '(untitled)'}`,
      `URL: ${tools()?.safeUrl?.(location.href) || location.href}`,
      `Viewport: ${innerWidth}×${innerHeight} · scrolled ${Math.round(scroller.scrollTop)} of ${Math.max(0, Math.round(scroller.scrollHeight - innerHeight))} down`
        + (scroller.scrollWidth > innerWidth + 4 ? `, ${Math.round(scroller.scrollLeft)} of ${Math.round(scroller.scrollWidth - innerWidth)} right` : ''),
      ''
    ];
    const tail = [];
    if (!lines.length) tail.push(filter === 'interactive' ? '(nothing to press or type into is in view)' : '(nothing readable is in view)');
    if (cut) tail.push(`[${cut} lines left out to fit ${budget} characters: use a ref, the "interactive" filter, find, or a larger max_chars]`);
    if (stopped) tail.push('[the page is very big, so only its first part was gone through: use find for the rest]');
    if (filter !== 'all' && (away.below || away.above)) {
      tail.push(`[more of the page is ${[away.above ? 'above' : '', away.below ? 'below' : ''].filter(Boolean).join(' and ')} the view: scroll, use find, or read with filter "all"]`);
    }
    return { ok: true, text: [...head, ...lines, ...tail].join('\n'), url: location.href, title: document.title, lines: lines.length, left: cut, links };
  }

  // ---------------------------------------------------------------------------
  // find: lines that match words, anywhere on the page
  // ---------------------------------------------------------------------------
  function find({ query, limit = 20 } = {}) {
    const words = tidy(query, 200).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    if (!words.length) return { ok: false, detail: 'Say what to look for.' };
    const helper = tools();
    const found = [];
    let visited = 0;
    const started = performance.now();
    const consider = (el) => {
      const role = roleOf(el);
      const control = isControl(el, role);
      const name = control || role === 'heading' || role === 'image' ? nameOf(el, role) : '';
      const text = name || (textBlock(el) ? tidy(el.innerText, LIMITS.text) : directText(el));
      if (!text && !control) return;
      const hay = `${text} ${attr(el, 'placeholder')} ${attr(el, 'title')} ${attr(el, 'id')} ${attr(el, 'name')} ${role}`.toLowerCase();
      const hits = words.filter((word) => hay.includes(word)).length;
      if (!hits) return;
      const rect = el.getBoundingClientRect();
      const inView = inViewport(rect);
      const exact = hay.includes(words.join(' ')) ? 2 : 0;
      const score = hits * 10 + exact * 10 + (control ? 6 : 0) + (inView ? 3 : 0) - (text.length > 120 ? 2 : 0);
      found.push({ el, role: control === 'clickable' ? 'clickable' : role, text: tidy(helper ? helper.redact(text, LIMITS.text) : text, LIMITS.text), inView, score, control: !!control });
    };
    const walk = (el) => {
      if (++visited > LIMITS.maxNodes * 2 || performance.now() - started > LIMITS.timeMs * 2) return;
      if (el.nodeType !== 1 || SKIP.has(el.tagName) || ownLayer(el) || el.hasAttribute('data-jester-secret-area')) return;
      const visibility = shown(el, 'visible');
      if (visibility === 'no') return;
      if (visibility === 'yes') consider(el);
      if (el.tagName.toUpperCase() === 'SVG' || el.tagName === 'SELECT') return;
      for (const child of el.children) walk(child);
      if (el.shadowRoot) for (const child of el.shadowRoot.children) walk(child);
    };
    const run = () => walk(document.body || document.documentElement);
    if (helper?.readSnapshot) helper.readSnapshot(run); else run();
    // A control and the text inside it are one thing: keep the control.
    const kept = found.sort((a, b) => b.score - a.score).filter((entry, index, list) =>
      !list.slice(0, index).some((other) => other.control && other.el.contains(entry.el)));
    const shownList = kept.slice(0, Math.min(40, Math.max(1, Number(limit) || 20)));
    if (!shownList.length) return { ok: true, count: 0, text: `Nothing on the page matches ${quote(tidy(query, 80))}.` };
    const text = shownList.map((entry) => `${entry.role} ${quote(entry.text)} [${refFor(entry.el)}]${states(entry.el, entry.role, entry.inView, 'all')}`).join('\n');
    return { ok: true, count: kept.length, text: kept.length > shownList.length ? `${text}\n[${kept.length - shownList.length} more match: say more of what you want]` : text };
  }

  // ---------------------------------------------------------------------------
  // point: where a press reaches an element
  // ---------------------------------------------------------------------------
  const CONTROL_SELECTOR = 'a[href],button,input,select,textarea,summary,[contenteditable],[role="button"],[role="link"],'
    + '[role="menuitem"],[role="option"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[role="combobox"],'
    + '[role="textbox"],[role="searchbox"],[role="slider"],[onclick],[tabindex]:not([tabindex="-1"])';
  function controlOf(el) {
    return el?.closest?.(tools()?.actionable || CONTROL_SELECTOR) || el;
  }

  function topAt(el, x, y) {
    const root = el?.getRootNode?.();
    const hit = typeof root?.elementFromPoint === 'function' ? root.elementFromPoint(x, y) : document.elementFromPoint(x, y);
    return hit;
  }

  function reaches(el, hit) {
    if (!hit) return false;
    if (hit === el || el.contains(hit)) return true;
    // The press lands on what holds it (a button around an icon), which is what it's part of.
    return hit.contains(el) && controlOf(el) === controlOf(hit);
  }

  function describeBlocker(hit) {
    if (!hit) return 'something else';
    const el = controlOf(hit);
    const role = roleOf(el);
    const name = nameOf(el, role) || tidy(el.innerText, 60);
    return `${role}${name ? ` ${quote(tidy(name, 60))}` : ''} [${refFor(el)}]`;
  }

  function pointAt(el) {
    let rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return { ok: false, detail: 'It has no size on the page right now (hidden or collapsed).' };
    }
    const fully = rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth;
    if (!fully) {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      rect = el.getBoundingClientRect();
    }
    if (!inViewport(rect)) return { ok: false, detail: 'It can’t be scrolled into view.' };
    const left = Math.max(rect.left, 0), right = Math.min(rect.right, innerWidth);
    const top = Math.max(rect.top, 0), bottom = Math.min(rect.bottom, innerHeight);
    const candidates = [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7], [0.2, 0.2], [0.8, 0.8], [0.2, 0.8], [0.8, 0.2]];
    let blocker = null;
    for (const [fx, fy] of candidates) {
      const x = left + (right - left) * fx;
      const y = top + (bottom - top) * fy;
      const hit = topAt(el, x, y);
      if (reaches(el, hit)) return { ok: true, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
      blocker ||= hit;
    }
    return { ok: false, covered: true, detail: `It’s covered by ${describeBlocker(blocker)}: deal with that first (close it, scroll, or press that instead).` };
  }

  function point(ref) {
    const found = lookup(ref);
    if (found.error) return { ok: false, gone: true, detail: found.error };
    const role = roleOf(found.el);
    const at = pointAt(found.el);
    return { ...at, role, name: nameOf(found.el, role) };
  }

  function scrollTo(ref) {
    const found = lookup(ref);
    if (found.error) return { ok: false, gone: true, detail: found.error };
    found.el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const rect = found.el.getBoundingClientRect();
    return inViewport(rect) ? { ok: true, detail: `Scrolled ${ref} into view.` } : { ok: false, detail: `${ref} couldn’t be brought into view (it may be hidden).` };
  }

  // ---------------------------------------------------------------------------
  // about: what an action at a place would act on, for approvals and the chooser guard
  // ---------------------------------------------------------------------------
  const EDITABLE = (el) => !!el && ((el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color', 'hidden'].includes((el.type || '').toLowerCase()))
    || el.tagName === 'TEXTAREA' || el.isContentEditable);

  function stackAt(x, y) {
    const stack = document.elementsFromPoint?.(x, y) || [document.elementFromPoint(x, y)].filter(Boolean);
    let top = stack.find((node) => !ownLayer(node) && !node.closest?.('[id^="jester-"]')) || null;
    // Into open shadow roots, where the page's real controls often are.
    for (let depth = 0; top?.shadowRoot && depth < 8; depth++) {
      const inner = top.shadowRoot.elementFromPoint?.(x, y);
      if (!inner || inner === top) break;
      top = inner;
    }
    return top;
  }

  const DRAWN = /^(?:CANVAS|I?FRAME|VIDEO|EMBED|OBJECT)$/;
  const dialogOf = (el) => el?.closest?.('dialog,[role="dialog"],[role="alertdialog"]') || null;
  /**
   * Whether what a step acts on is painted, or another document: nothing it does there is an element of this page, so
   * "nothing changed" would be said of every one that worked (a canvas game, a document drawn on a canvas, a player).
   */
  function drawnAt(el, target, where = {}) {
    if (DRAWN.test(target?.tagName || '') || DRAWN.test(el?.tagName || '')) return true;
    if (target && isControl(target, roleOf(target)) && !where.focused) return false;
    const large = (canvas) => { const rect = canvas.getBoundingClientRect(); return inViewport(rect) && rect.width >= 100 && rect.height >= 100; };
    // Keys go to whatever listens: on a page with a canvas to speak of, that may well be it (a sheet's own grid).
    if (where.focused) return Array.from(document.querySelectorAll('canvas')).some(large);
    return Number.isFinite(where.x) && (document.elementsFromPoint?.(where.x, where.y) || []).some((node) => node.tagName === 'CANVAS' && large(node));
  }

  function about(where = {}, kind = 'click', extra = {}) {
    try {
      const helper = tools();
      if (!helper) return { ok: false, detail: 'The page tools aren’t loaded. Reload the tab.' };
      let el = null;
      if (where.ref) {
        const found = lookup(where.ref);
        if (found.error) return { ok: false, gone: true, detail: found.error };
        el = found.el;
      } else if (Number.isFinite(where.x) && Number.isFinite(where.y)) {
        if (where.x < 0 || where.y < 0 || where.x >= innerWidth || where.y >= innerHeight) {
          return { ok: false, detail: `(${Math.round(where.x)}, ${Math.round(where.y)}) is outside the page’s view.` };
        }
        el = stackAt(where.x, where.y);
      } else if (where.focused) {
        el = deepActive();
      }
      let target = el ? controlOf(el) : null;
      const drawn = drawnAt(el, target, where);
      // A frame from another site (a payment form, a sign-in box) can't be looked into: whatever is pressed or typed
      // there is asked about first. One of this page's own is looked into like the page.
      if (/^I?FRAME$/.test(target?.tagName || '')) {
        const inner = sameOriginInside(target, where);
        if (!inner) {
          const host = frameHost(target);
          return { ok: true, drawn, category: 'sensitive', label: `something inside an embedded frame${host ? ` from ${host}` : ''}`, ref: refFor(target),
            role: 'iframe', name: tidy(attr(target, 'title'), LIMITS.name) || host || 'embedded frame', agentId: '', chooser: false, field: kind === 'type',
            // Whose frame it is, for a game that's in one: never one that takes a payment, signs someone in or tells people from machines.
            ...(host && !PAYMENT_FRAME.test(host) && !/(?:^|[.-])(?:accounts?|auth|login|signin|sso|id|pay|payments?|checkout)[.-]|captcha|challenges/i.test(host) ? { frame: host } : {}) };
        }
        target = controlOf(inner);
      }
      // Keys and typing land where the focus is; with no field there, they're keys the page listens to.
      const field = EDITABLE(target) ? target : null;
      let asKind = kind;
      let asExtra = extra;
      if (kind === 'type' && !field) { asKind = 'press_key'; asExtra = { key: 'a' }; }
      const classified = helper.classifyElement(asKind, asKind === 'press_key' && !where.ref && !Number.isFinite(where.x) ? null : target, asExtra);
      if (!classified?.ok) return { ...classified, sensitive: /sensitive/i.test(String(classified?.detail || '')) };
      const role = target ? roleOf(target) : 'page';
      const name = target ? nameOf(target, role) : '';
      const chooserText = `${document.title} ${name} ${Array.from(document.querySelectorAll('h1,h2,[role="heading"]')).slice(0, 6).map((node) => node.textContent).join(' ')}`;
      return { ...classified, ok: true, ref: target ? refFor(target) : '', role, name: name || classified.label || '', agentId: classified.elementId || '',
        chooser: CHOOSER_HINT.test(tidy(chooserText, 600)) || CHOOSER_HINT.test(name), field: !!field, ...(drawn ? { drawn } : {}),
        ...(dialogOf(target) ? { dialog: refFor(dialogOf(target)) } : {}),
        ...(classified.category === 'sensitive' && target && kind !== 'select' ? { draft: draftOf(target, field) } : {}) };
    } catch (error) {
      const detail = String(error?.message || error);
      return { ok: false, detail, sensitive: /sensitive/i.test(detail) };
    }
  }

  /**
   * What a step that would send, buy or delete is about, for the worker's record of what a task has done already: the
   * words waiting to go, who to, the row it's in. Return in the box and the Send button give the same answer. Never a
   * password's or a payment field's value, and kept only in the worker's memory for as long as the task.
   */
  const ROWS = 'li,tr,article,[role="row"],[role="listitem"],[role="alertdialog"]';
  /** A Delete over a list is about the rows that are picked in it: two files deleted in turn are two. */
  const pickedRows = () => Array.from(document.querySelectorAll('[aria-selected="true"],input[type="checkbox"]')).filter((el) => el.tagName !== 'INPUT' || el.checked)
    .map((el) => el.closest?.(ROWS)).filter((el, index, all) => el && all.indexOf(el) === index).slice(0, 5);
  function draftOf(target, field) {
    const helper = tools();
    const clean = (value, max) => (helper ? helper.redact(value, max) : tidy(value, max));
    const editables = (box) => Array.from(box.querySelectorAll('textarea,input,[contenteditable]')).filter((el) => EDITABLE(el) && !secretField(el));
    let box = target.closest?.('dialog,[role="dialog"],form');
    for (let up = target.parentElement, tries = 0; !box && up && tries < 8 && up !== document.body; up = up.parentElement, tries++) if (editables(up).length) box = up;
    const fields = box ? editables(box).slice(0, 30) : field ? [field] : [];
    const value = (el) => clean(el.isContentEditable ? el.innerText : el.value, 400);
    const said = (el) => `${attr(el, 'aria-label')} ${attr(el, 'placeholder')} ${attr(el, 'name')} ${attr(el, 'id')}`;
    const people = fields.filter((el) => /\b(?:to|recipients?)\b/i.test(said(el).replace(/[_-]/g, ' ')));
    const chips = box ? Array.from(box.querySelectorAll('[email]')).slice(0, 5).map((el) => attr(el, 'email')) : [];
    const words = fields.filter((el) => !people.includes(el)).map(value).sort((a, b) => b.length - a.length)[0] || '';
    const row = target.closest?.(ROWS);
    const picked = row ? [] : pickedRows();
    const submit = box?.tagName === 'FORM' ? Array.from(box.querySelectorAll('button,input')).find((el) => ['submit', 'image'].includes(el.type)) : null;
    return { text: words, to: [...new Set([...people.map(value), ...chips])].filter(Boolean).join(', ').slice(0, 200),
      row: row ? clean(row.innerText, 120) : clean(picked.map((el) => clean(el.innerText, 40)).join('; '), 200), submit: submit ? nameOf(submit, 'button') : '', path: location.pathname.slice(0, 200) };
  }

  /** Words as the same words however they're typed: as paths.js sameText, which a page's script can't import. */
  const plain = (text) => (String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’‘`´]/g, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' ') || tidy(text, 400);
  /** What was there just before a press that would send, buy or delete: the elements themselves, and only until it's looked at again. */
  let stood = null;
  /** The rows a Delete is about, kept while the page asks "are you sure?": the button that answers it is in none of them. */
  let doomed = [];

  /** A box a one-time code goes in: by its own say, or by its name. A promo code, or a post code, is none. */
  function wantsCode(el) {
    if (/one-time-code/i.test(attr(el, 'autocomplete'))) return true;
    const said = `${nameOf(el, roleOf(el))} ${attr(el, 'placeholder')} ${attr(el, 'name')} ${attr(el, 'id')}`.replace(/[_-]/g, ' ');
    return /\b(?:code|otp|passcode|one.time)\b/i.test(said) && !/\b(?:promo\w*|gift|discount|coupon|voucher|zip|post(?:al)?|country|area|referral|sort|dial\w*)\b/i.test(said);
  }

  /** The page's text, without what a texted code was typed into (codeField), whatever it draws. */
  function rawText(root) {
    let raw = root?.innerText || '';
    for (const area of root?.querySelectorAll?.('[data-jester-secret-area]') || []) {
      const shownThere = area.innerText || '';
      if (shownThere.trim()) raw = raw.replace(shownThere, '[verification code, typed by Jester]');
    }
    return raw;
  }
  // A page read to be set beside itself: whole, so that nothing far down it is new only for having come within a limit.
  const READ = Object.freeze({ chars: 200000, nodes: 60000, ms: 500, deep: 400, line: 4000, label: 100, frames: 12, roots: 30 });
  /** What's in these isn't written on the page, though they may have a label of their own. */
  const UNWRITTEN = new Set(['AUDIO', 'VIDEO', 'CANVAS', 'OBJECT', 'EMBED', 'DATALIST', 'PROGRESS', 'METER']);
  /** A drawing's own notes (an svg's), its title among them, which is its label. */
  const NOTES = new Set(['TITLE', 'DESC', 'DEFS', 'METADATA']);
  const LETTER = /[\p{L}\p{N}]/u;
  /** A time, a count or a mark, and nothing in words. */
  const ONLY_TIME = /^[\s\p{N}\p{P}\p{S}]*(?:[ap]\.?m\.?)?[\s\p{P}\p{S}]*$/iu;

  /**
   * What stands written under an element, a line for each, as innerText has it but for four things that leaves out. On
   * 2026-12-24 a message that had failed was down as sent for want of each: the label of a picture or an icon ("Failed to
   * send"), here in [brackets] where it stands; what's in a web component; what's in one of the page's own frames, and
   * that there's one that can't be read; and the end of a long line, which is kept whole here (agent-ways.js cuts what
   * it sends). What a box to write in holds is left out, an editable one's as a plain one's: that isn't on the page yet.
   * @returns {{lines:string[], words:string, cut:boolean, roots:object[]}}  `words`: the text alone, no labels in it, for
   *   looking for a message; `roots`: the frames' documents and the web components' roots it was read from
   */
  function written(top) {
    const helper = tools();
    const until = performance.now() + READ.ms;
    const out = [];
    const roots = [];
    let [chars, nodes, frames, lettered, cut] = [READ.chars, READ.nodes, READ.frames, 0, false];
    const say = (text) => {
      if ((chars -= text.length) < 0) cut = true; else out.push(text);
      if (LETTER.test(text)) lettered++;
    };
    const tell = (label) => { if ((chars -= label.length) < 0) cut = true; else out.push({ label }); };
    const labelOf = (el) => {
      const by = attr(el, 'aria-labelledby').split(/\s+/).filter(Boolean).slice(0, 4).map((id) => el.ownerDocument?.getElementById?.(id)?.textContent || '').join(' ');
      const drawing = el.tagName.toUpperCase() === 'SVG' ? Array.from(el.children).find((child) => child.tagName.toUpperCase() === 'TITLE')?.textContent : '';
      return [attr(el, 'aria-label'), by, attr(el, 'alt'), drawing, attr(el, 'title')].map((label) => tidy(label)).filter(Boolean).map((label) => (label.length > READ.label ? `${label.slice(0, READ.label * 0.4)} … ${label.slice(-READ.label * 0.6)}` : label))[0] || '';
    };
    /**
     * What can't be seen though it's in the page: a notice that waits there to be faded, slid or grown into view. Read as
     * there all along, "Your message couldn't be sent" was no news when it came up, and the message was down as sent
     * (2026-12-24). Not one kept for screen readers, which is a pixel wide.
     */
    const unseen = (node, own) => {
      if (Number(own.opacity) <= 0.01) return true;
      const clips = [own.overflowX, own.overflowY].some((flow) => /^(?:hidden|clip|auto|scroll)$/.test(flow));
      const moved = [own.transform, own.scale].some((change) => !!change && change !== 'none');
      if (!clips && !moved && own.position !== 'fixed') return false;
      const rect = node.getBoundingClientRect();
      if ((clips || (moved && node.offsetHeight > 0)) && own.display !== 'contents' && !/^inline$/.test(own.display) && (rect.height < 0.5 || rect.width < 0.5)) return true;
      const view = node.ownerDocument.defaultView;
      return own.position === 'fixed' && rect.width > 0 && !!view && (rect.bottom <= 0 || rect.right <= 0 || rect.top >= view.innerHeight || rect.left >= view.innerWidth);
    };
    const walk = (node, style, deep) => {
      if (cut) return;
      if (node.nodeType === 3) {
        if (!node.nodeValue || style?.visibility === 'hidden' || style?.visibility === 'collapse') return;
        // A line break shows only where the page keeps its spaces as they are.
        if (/^(?:pre|break)/.test(style?.whiteSpace || '')) node.nodeValue.split(/\r\n|\r|\n/).forEach((line, index) => { if (index) out.push('\n'); say(line); });
        else say(node.nodeValue.replace(/\s+/g, ' '));
        return;
      }
      if (node.nodeType !== 1 || ownLayer(node)) return;
      if (--nodes < 0 || deep > READ.deep || (nodes % 200 === 0 && performance.now() > until)) return void (cut = true);
      const tag = node.tagName.toUpperCase();
      if (SKIP.has(tag) || NOTES.has(tag)) return;
      if (tag === 'BR') return void out.push('\n');
      const own = getComputedStyle(node);
      if (own.display === 'none' || (own.display !== 'contents' && node.checkVisibility?.() === false)) return;
      if (node !== top && unseen(node, own)) return;
      const seen = own.visibility !== 'hidden' && own.visibility !== 'collapse';
      // Side by side, a button's name and the words before it aren't one word.
      const edge = /^(?:inline$|contents|ruby)/.test(own.display) ? '' : /^(?:inline|table-cell)/.test(own.display) ? ' ' : '\n';
      if (edge) out.push(edge);
      const from = out.length;
      const letters = lettered;
      if (node.hasAttribute('data-jester-secret-area')) say('[verification code, typed by Jester]');
      else if (/^I?FRAME$/.test(tag)) {
        let inner = null;
        try { inner = node.contentDocument; } catch { inner = null; }
        const rect = node.getBoundingClientRect();
        if (inner?.body && frames-- > 0) {
          roots.push(inner);
          out.push('\n');
          if (!inner.body.isContentEditable) for (const child of inner.body.childNodes) walk(child, null, deep + 1);
          out.push('\n');
        } else if (seen && rect.width >= 30 && rect.height >= 30) tell(`a frame${frameHost(node) ? ` from ${tidy(frameHost(node), 60)}` : ''} that can’t be read`);
        return;
      } else if (tag === 'INPUT') {
        if (seen && ['submit', 'button', 'reset'].includes(node.type)) say(String(node.value || ''));
        else if (seen && node.type === 'image') tell(labelOf(node));
      } else if (tag === 'SELECT') {
        if (seen && !secretField(node)) say(Array.from(node.selectedOptions || []).map((option) => option.textContent).join(', '));
      } else if (!(node.isContentEditable && node !== top) && tag !== 'TEXTAREA') {
        if (node.shadowRoot && roots.length < READ.roots) roots.push(node.shadowRoot);
        const slotted = tag === 'SLOT' ? node.assignedNodes?.({ flatten: true }) || [] : [];
        if (!UNWRITTEN.has(tag)) for (const child of slotted.length ? slotted : (node.shadowRoot || node).childNodes) walk(child, own, deep + 1);
        // Nothing written in it, or only a "!": what it's called is what it says. One around it called the same says no more.
        // Nor does a time say what's said of it ("Not delivered", over 10:42), nor a row's words all that its label does.
        if (seen && node !== top) {
          const inside = out.slice(from);
          const own = lettered === letters ? '' : node.hasAttribute('aria-label') || node.hasAttribute('title') ? inside.filter((piece) => typeof piece === 'string').join(' ') : null;
          if (own === '' || (own !== null && (ONLY_TIME.test(own) || node.matches(ROWS)))) {
            const label = labelOf(node);
            const has = new Set(plain(own).split(' '));
            if (LETTER.test(label) && !inside.some((piece) => piece.label === label) && (!own || plain(label).split(' ').some((word) => !has.has(word)))) tell(label);
          }
        }
      }
      if (edge) out.push(edge);
    };
    walk(top, null, 0);
    const lines = [];
    const hide = (text) => (helper ? helper.redact(text, text.length * 2 + 20) : text);
    for (const raw of out.map((piece) => (piece.label ? `\uE000${piece.label.replace(/[\n\uE000\uE001]/g, ' ')}\uE001` : piece.label === '' ? '' : piece)).join('').split('\n')) {
      const labelled = tidy(raw.replace(/\uE000/g, ' [').replace(/\uE001/g, '] '));
      // "Password: [Copy] hunter2": the label stood where the password is looked for, and that was given. A line with
      // something to hide in it is told without them, and they come after it.
      const labels = raw.match(/\uE000[^\uE001]*\uE001/g) || [];
      const bare = labels.length ? tidy(raw.replace(/\uE000[^\uE001]*\uE001/g, ' ')) : labelled;
      const line = labels.length && hide(bare) !== bare ? `${hide(bare)} ${labels.map((label) => `[${hide(label.slice(1, -1))}]`).join(' ')}` : hide(labelled);
      if (line) lines.push(line.length > READ.line ? `${line.slice(0, READ.line / 2)} … ${line.slice(-READ.line / 2)}` : line);
    }
    return { lines, words: out.filter((piece) => typeof piece === 'string').join(''), cut, roots };
  }

  /**
   * How something that would be sent, bought or deleted stands. "The page changed" is no proof that it went: "Please add
   * a subject line" is a change, and so is somebody else's message coming in (2026-12-24, each had it down as sent).
   * So it's asked of the thing itself: whether its box is empty again, or back to what was in it before the typing
   * (`typed`); whether the words now stand on the page as content, not in a dialog that came up or on a button; whether
   * the row is gone from its list; whether the button pressed is still there; and what the page asks first. `on`: it
   * goes on with what was asked about, so the rows are the ones it was begun about. All of it is asked of the documents
   * that `page` is the text of, frames and web components too, so that the two never tell of different ones.
   */
  function stand({ ref = '', text: words = '', before = false, typed = false, on = false } = {}) {
    const helper = tools();
    const clean = (value) => plain(helper ? helper.redact(value, 400) : tidy(value, 400));
    const el = ref ? refs.get(ref)?.deref() || null : null;
    const all = written(document.body);
    // A button gone with its dialog has that dialog for a root, still holding the words it quoted: only what's in the page.
    const roots = [...new Set([document, el?.ownerDocument, el?.isConnected ? el.getRootNode?.() : null, deepActive()?.getRootNode?.(), ...all.roots])].filter((root) => root?.querySelectorAll);
    const every = (selector) => [...new Set(roots.flatMap((root) => Array.from(root.querySelectorAll(selector))))].filter((one) => !ownLayer(one) && shown(one, 'visible') === 'yes');
    const boxes = every('textarea,input,[contenteditable]').filter((one) => EDITABLE(one));
    const fields = boxes.filter((one) => !secretField(one));
    const buttons = every('button,[role="button"],input[type="submit"],input[type="button"],a[href]').slice(0, 1500);
    const dialogs = every('dialog,[role="dialog"],[role="alertdialog"]');
    const was = before ? null : stood;
    const fresh = (kind, list) => (was ? list.filter((one) => !was[kind].has(one)) : list);
    const newDialogs = was ? fresh('dialogs', dialogs) : [];

    const valueOf = (one) => clean(one.isContentEditable ? one.innerText : one.value);
    const want = words ? clean(words) : '';
    const holding = (one) => { const has = valueOf(one); return has === want || (want.length > 20 && has.includes(want)); };
    const held = !!want && fields.some(holding);
    // The box they're in: the one typed into, which may hold something already, or whichever holds them now.
    const mine = before ? (typed ? [el && EDITABLE(el) ? el : deepActive()].filter((one) => EDITABLE(one)) : want ? fields.filter(holding) : []).map((one) => ({ el: one, had: typed ? valueOf(one) : '' })) : was?.mine || [];

    // Long ones are looked for by their beginning: a page may show no more of them.
    const probe = want.slice(0, 120);
    const times = (value) => {
      if (String(value || '').length < probe.length / 2) return 0;
      const hay = ` ${plain(value)} `;
      const needle = ` ${probe}${want.length > probe.length ? '' : ' '}`;
      let found = 0;
      for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length - 1)) found++;
      return found;
    };
    // As content: what a box holds isn't, nor a button's name ("OK"), nor a dialog that quotes the message to ask about
    // it. One the box itself is in (a chat in a dialog) is where they'd show.
    const quoting = dialogs.filter((one) => newDialogs.includes(one) || !mine.some((box) => holds(one, box.el)));
    const apart = want ? [...quoting.filter((one) => !quoting.some((other) => other !== one && holds(other, one))),
      ...buttons.filter((one) => one.tagName !== 'A' && (one.textContent || '').length >= probe.length / 2 && !quoting.some((other) => holds(other, one)))] : [];
    const outside = want ? times(all.words) - apart.reduce((sum, one) => sum + times(written(one).words), 0) : 0;

    // A row by how it begins; two that begin alike are told apart by how many there are.
    const headOf = (one) => plain(String(one.innerText || '').slice(0, 200)).slice(0, 60);
    const rows = every(ROWS).filter((one) => attr(one, 'role') !== 'alertdialog').slice(0, 1500);
    const alike = (head) => rows.filter((one) => headOf(one) === head).length;
    const rowsIn = (list) => rows.filter((one) => one.parentElement === list);
    const isShown = (one) => !!one?.isConnected && shown(one, 'visible') === 'yes';
    const there = isShown(el);
    const name = there ? nameOf(el, roleOf(el)) : '';
    if (before) {
      if (!on) {
        const own = el?.closest?.(ROWS);
        doomed = (own ? [own] : pickedRows()).filter((one) => rows.includes(one)).map((one) => ({ el: one, list: one.parentElement, head: headOf(one) }))
          .map((one, _, gone) => ({ ...one, count: alike(one.head), others: rowsIn(one.list).filter((other) => !gone.some(({ el: row }) => row === other)).map(headOf) }));
      }
      stood = { url: location.href, name, outside, mine, boxes: new WeakSet(boxes), buttons: new WeakSet(buttons), dialogs: new WeakSet(dialogs), toWrite: fields.filter(toWrite).length, filled: fields.filter((one) => toWrite(one) && valueOf(one)), lines: all.lines, handsIn: handsIn(el) };
      return { ok: true, page: all.lines.join('\n'), cut: all.cut };
    }
    stood = null;
    const dialog = newDialogs[0] || null;
    const newBoxes = was ? fresh('boxes', fields).filter(toWrite) : [];
    const code = fresh('boxes', boxes).some(wantsCode);
    // "Post", or "Send a message", that only brought up the box to write it in, and is still there or has it in a dialog.
    // One more box than there was: a chat that draws its own anew has sent what was in the old one. And a form that was
    // handed in ("Submit" under a choice) may well have gone, whatever it asks for next. Nor when anything else came of
    // it: a post in a feed has a box for comments of its own, and "You waved at Sam" one to write to them in.
    const only = () => {
      if (was.filled.some((one) => !isShown(one) || !valueOf(one))) return false;
      const left = new Map();
      for (const line of was.lines) left.set(line, (left.get(line) || 0) + 1);
      const its = new Set(newDialogs.filter((one) => newBoxes.some((box) => holds(one, box))).flatMap((one) => written(one).lines));
      const names = [...fresh('buttons', buttons), ...newBoxes].slice(0, 80).flatMap((one) => [nameOf(one, roleOf(one)), one.innerText, ...Array.from(one.labels || []).map((label) => label.innerText)]).map(plain).filter((name) => LETTER.test(name)).sort((a, b) => b.length - a.length);
      return all.lines.every((line) => {
        if (left.get(line) > 0) return !!left.set(line, left.get(line) - 1);
        return its.has(line) || !LETTER.test(names.reduce((rest, name) => rest.split(` ${name} `).join('  '), ` ${plain(line).replace(/ /g, '  ')} `.replace(/ {2}/g, ' ')));
      });
    };
    const opener = !code && !was?.handsIn && newBoxes.length > 0 && fields.filter(toWrite).length > was.toWrite && (there || newBoxes.some((box) => newDialogs.some((one) => holds(one, box)))) && only();
    // One that stands with a box to write in is that box's, not one that asks about what was written.
    const beside = (one) => {
      for (let up = one.parentElement, tries = 0; up && tries < 3 && up !== document.body; up = up.parentElement, tries++) if (fields.some((box) => up.contains(box))) return true;
      return false;
    };
    // The ones in a dialog first: there may be a whole new page of the others.
    const asks = fresh('buttons', buttons).sort((a, b) => !!dialogOf(b) - !!dialogOf(a)).slice(0, 80)
      .map((one) => ({ ref: refFor(one), name: tidy(nameOf(one, roleOf(one)), 60), ...(dialog?.contains(one) ? { dialog: true } : {}), ...(one.closest?.(ROWS) ? { row: true } : {}), ...(beside(one) ? { box: true } : {}), ...(one.tagName === 'A' && attr(one, 'role') !== 'button' ? { link: true } : {}) }));
    // Gone from a list the rest of which is still there. Until 2026-12-24's third review a row with "Delete this file? Yes
    // No" put in its place, and a whole list with a loading picture in its place, were each a row that had gone.
    const rowGone = (one) => !isShown(one.el) && alike(one.head) < one.count && isShown(one.list) && (!one.others.length || one.others.some((head) => alike(head) > 0)) && rowsIn(one.list).length <= one.others.length;
    const rowThere = (one) => isShown(one.el) || alike(one.head) >= one.count;
    return { ok: true, page: all.lines.join('\n'), cut: all.cut, same: !!was, held,
      box: !mine.length ? '' : mine.some((one) => !isShown(one.el)) ? 'gone' : mine.every((one) => { const has = valueOf(one.el); return !has || has === one.had; }) ? 'clear' : 'held',
      shown: outside > 0, more: !!was && outside > was.outside,
      row: !was || !doomed.length ? '' : doomed.every(rowGone) ? 'gone' : doomed.some(rowThere) ? 'there' : '',
      control: !was || !ref ? '' : !there ? 'gone' : name === was.name ? 'there' : 'renamed',
      opened: !!was && fresh('boxes', boxes).length > 0, opener, writes: newBoxes.slice(0, 3).map((one) => tidy(nameOf(one, roleOf(one)), 60)), unread: unreadable(el), code, asks, dialog: dialog ? { ref: refFor(dialog), text: tidy(helper ? helper.redact(dialog.innerText, 300) : dialog.innerText, 300) } : null };
  }

  /** Whether one thing is in another, out of web components and the page's own frames as well: contains() stops at both. */
  function holds(outer, inner) {
    for (let up = inner, tries = 0; up && tries < 2000; tries++) {
      if (up === outer) return true;
      const root = up.parentElement ? null : up.getRootNode?.();
      let frame = null;
      try { frame = root?.defaultView?.frameElement || null; } catch { frame = null; }
      up = up.parentElement || root?.host || frame;
    }
    return false;
  }

  /** A box for words of one's own: not one to search with, or to give an address or a number in. */
  const toWrite = (el) => !el.readOnly && !el.disabled && (el.tagName === 'TEXTAREA' || el.isContentEditable || (el.type === 'text' && !/^(?:searchbox|combobox)$/.test(attr(el, 'role'))));

  /** Whether pressing it hands in what was filled in, or picked, in the form it's in. */
  const handsIn = (el) => ['submit', 'image'].includes(el?.type) && Array.from(el.form?.elements || []).some((one) => /^(?:INPUT|SELECT|TEXTAREA)$/.test(one.tagName) && !['submit', 'button', 'reset', 'image', 'hidden'].includes(one.type));

  /** 'frame' or 'drawing' for one whose insides can't be read, so that what a press there did isn't on the page's text. */
  function unreadable(el) {
    if (/^(?:CANVAS|EMBED|OBJECT)$/.test(el?.tagName || '')) return 'drawing';
    if (!/^I?FRAME$/.test(el?.tagName || '')) return '';
    try { return el.contentDocument?.body ? '' : 'frame'; } catch { return 'frame'; }
  }

  function frameHost(frame) {
    try { return new URL(frame.src || attr(frame, 'src'), location.href).hostname; } catch { return ''; }
  }

  /** What's under a point, or has the focus, inside one of this page's own frames; null for another site's. */
  function sameOriginInside(frame, where) {
    let inner;
    try { inner = frame.contentDocument; } catch { return null; }
    if (!inner) return null;
    if (where.focused) {
      let active = inner.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      return active && active !== inner.body ? active : null;
    }
    if (!Number.isFinite(where.x)) return null;
    const box = frame.getBoundingClientRect();
    return inner.elementFromPoint(where.x - box.left - frame.clientLeft, where.y - box.top - frame.clientTop);
  }

  /** The agent-page element (by its own ID) as a point to press: for the chooser guard's own pick. */
  function pointForAgent(id) {
    const el = tools()?.nodeOf?.(id);
    if (!el) return { ok: false, detail: 'That choice is no longer on the page.' };
    const role = roleOf(el);
    return { ...pointAt(el), role, name: nameOf(el, role), ref: refFor(el) };
  }

  // ---------------------------------------------------------------------------
  // setValue: a field, box or list set directly (form_input)
  // ---------------------------------------------------------------------------
  function nativeSet(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value); else el.value = value;
  }
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));

  function setValue(ref, value) {
    const found = lookup(ref);
    if (found.error) return { ok: false, gone: true, detail: found.error };
    const el = found.el;
    if (secretField(el)) return { ok: false, sensitive: true, detail: 'That’s a password or payment field: only the user fills those.' };
    if (el.disabled) return { ok: false, detail: 'That field is disabled.' };
    const role = roleOf(el);
    if (el.tagName === 'SELECT') {
      const wanted = tidy(value, 200).toLowerCase();
      const options = Array.from(el.options);
      const match = options.find((option) => option.value.toLowerCase() === wanted) || options.find((option) => tidy(option.textContent, 200).toLowerCase() === wanted)
        || options.find((option) => tidy(option.textContent, 200).toLowerCase().includes(wanted));
      if (!match) return { ok: false, detail: `No option matches ${quote(tidy(value, 60))}. The options are: ${options.slice(0, 12).map((option) => tidy(option.textContent, 40)).join(' | ')}` };
      el.focus?.();
      nativeSet(el, match.value);
      fire(el, 'input'); fire(el, 'change');
      return { ok: true, detail: `Chose ${quote(tidy(match.textContent, 60))}.` };
    }
    if (role === 'checkbox' || role === 'radio' || role === 'switch') {
      const want = typeof value === 'boolean' ? value : !/^(false|off|no|0|unchecked)$/i.test(String(value).trim());
      const now = el.tagName === 'INPUT' ? el.checked : attr(el, 'aria-checked') === 'true';
      // A box's own click toggles it and tells the page, as a person's would.
      if (now !== want) el.click();
      const after = el.tagName === 'INPUT' ? el.checked : attr(el, 'aria-checked') === 'true';
      return after === want ? { ok: true, detail: `${want ? 'Checked' : 'Unchecked'} it.` } : { ok: false, detail: 'It didn’t change: click it instead.' };
    }
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      el.focus?.();
      nativeSet(el, String(value));
      fire(el, 'input'); fire(el, 'change');
      return { ok: true, detail: `Set it to ${quote(tidy(value, 60))}.` };
    }
    if (el.isContentEditable) {
      el.focus?.();
      el.textContent = String(value);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: String(value) }));
      return { ok: true, detail: `Set it to ${quote(tidy(value, 60))}.` };
    }
    return { ok: false, detail: 'That isn’t a field, box or list: click or type instead.' };
  }

  // ---------------------------------------------------------------------------
  // text, view
  // ---------------------------------------------------------------------------
  function text({ maxChars } = {}) {
    const max = Math.min(60000, Math.max(500, Number(maxChars) || 20000));
    const root = document.querySelector('main,[role="main"],article') || document.body || document.documentElement;
    const clean = rawText(root).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    const helper = tools();
    const safe = helper ? helper.redact(clean, max) : clean.slice(0, max);
    return { ok: true, text: `${safe}${clean.length > max ? `\n[cut short at ${max} characters]` : ''}`, from: root === document.body ? 'the whole page' : 'the main content' };
  }

  /** Card forms live in their provider's frame: what's typed there is greyed out like a password field. */
  const PAYMENT_FRAME = /(?:^|\.)(?:stripe\.com|stripe\.network|braintreegateway\.com|braintree-api\.com|paypal\.com|paypalobjects\.com|adyen\.com|checkout\.com|squareup\.com|squarecdn\.com|recurly\.com|chargebee\.com|klarna\.com|affirm\.com|authorize\.net|worldpay\.com|cybersource\.com|spreedly\.com|basistheory\.com|vgs\.io)$/i;
  function masks() {
    const out = [];
    for (const el of document.querySelectorAll('[data-jester-secret-area]')) {
      const rect = el.getBoundingClientRect();
      if (inViewport(rect)) out.push({ x: rect.left, y: rect.top, w: rect.width, h: rect.height });
    }
    for (const el of document.querySelectorAll('input,textarea,iframe')) {
      if (out.length >= 20) break;
      if (el.tagName === 'IFRAME' ? !PAYMENT_FRAME.test(frameHost(el)) : !secretField(el)) continue;
      const rect = el.getBoundingClientRect();
      if (!inViewport(rect)) continue;
      out.push({ x: rect.left, y: rect.top, w: rect.width, h: rect.height });
    }
    return out;
  }

  function view(at = null) {
    const hit = at && Number.isFinite(at.x) ? stackAt(at.x, at.y) : null;
    const scroller = document.scrollingElement || document.documentElement;
    return { ok: true, width: innerWidth, height: innerHeight, scrollX: scroller.scrollLeft, scrollY: scroller.scrollTop,
      docWidth: scroller.scrollWidth, docHeight: scroller.scrollHeight, dpr: devicePixelRatio || 1,
      visible: document.visibilityState === 'visible', url: location.href, masks: masks(), ...(hit && drawnAt(hit, controlOf(hit), at) ? { drawn: true } : {}) };
  }

  // ---------------------------------------------------------------------------
  // mark and changes: what a step did to the page
  // ---------------------------------------------------------------------------
  // Until 2026-12-24 a step waited 80 ms and said only whether the address had changed: a menu that opened, a "Not a
  // word" or a page drawn a second later took another turn of the model to be seen, or wasn't. The observer only says
  // when the page has stopped moving; what changed is the page read before set against the page read after, which also
  // catches a menu shown by a class, a box ticked and words typed, none of which is a node added.
  let watched = null;
  // A mark was let go of before anyone asked what changed since it: the page isn't new, and what's new on it isn't known.
  let lapsed = false;
  // Things that never stop being added to (a live chat, a ticker), found out the first time they're waited for.
  const streams = new WeakSet();

  const hash = (text) => {
    let sum = 2166136261;
    for (let at = 0; at < text.length; at++) sum = Math.imul(sum ^ text.charCodeAt(at), 16777619);
    return sum >>> 0;
  };
  /**
   * A line as it's compared: a player's clock ticks by itself, and is nothing a step did. Nor is the focus, which any
   * press on a button takes: "Send (focused)" had a dead button down as working. It's told apart (changes).
   */
  const steady = (text) => text.replace(/\b\d{1,2}(?::\d{2}){1,2}\b/g, '#').replace(/ \(focused\)|, focused(?=[,)])|focused, /g, '');
  const focusedRef = () => { const el = deepActive(); return el && el !== document.body && el !== document.documentElement && !ownLayer(el) ? refFor(el) : ''; };

  /** ref → [hash of its line, a short name for one that goes]: figures and names, never the page's text. */
  function pictureOf({ regions }) {
    const picture = new Map();
    for (const one of regions) {
      for (const { el, plain, control } of one.entries) {
        if (picture.size >= WATCH.entries) return picture;
        picture.set(refFor(el), [hash(steady(plain.trim())), control ? tidy(plain.replace(/ \[ref_\d+\][\s\S]*$/, ''), WATCH.label) : '']);
      }
    }
    return picture;
  }

  const scrolledTo = () => {
    const scroller = document.scrollingElement || document.documentElement;
    return Math.round(scroller?.scrollTop || 0);
  };

  function unwatch() {
    watched?.observer?.disconnect();
    clearTimeout(watched?.timer);
    watched = null;
  }

  /** Begins to notice changes: when the last was, and what never stops moving. No node and no text is held on to. */
  function watching() {
    const state = { last: 0, count: 0, settled: 0, streamed: 0, slices: new WeakMap(), added: new WeakMap(), observer: null };
    if (typeof MutationObserver !== 'function') return state;
    state.observer = new MutationObserver((records) => {
      const now = performance.now();
      const slice = Math.floor(now / 100);
      for (const record of records) {
        const el = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        if (!el || ownLayer(el) || el.closest?.('[data-jester],[id^="jester-"]')) continue;
        const elements = record.type === 'childList' && [...record.addedNodes, ...record.removedNodes].some((node) => node.nodeType === 1 && !ownLayer(node));
        // A clock, a spinner, a progress bar: the same thing changing a little, over and over, holds nothing up.
        if (!elements) {
          const seen = state.slices.get(el) || [0, -1];
          if (seen[1] !== slice) state.slices.set(el, [seen[0] + 1, slice]);
          if (seen[0] >= 4) continue;
        } else {
          // The same with things added over and over, given longer: a list of results filling is what's waited for.
          const seen = state.added.get(el) || [0, -1];
          if (seen[1] !== slice) state.added.set(el, [seen[0] + 1, slice]);
          if (seen[0] >= (streams.has(el) ? WATCH.known : WATCH.streams)) {
            streams.add(el);
            state.streamed = now;
            continue;
          }
        }
        state.count++;
        state.last = now;
      }
    });
    const options = { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'open', 'disabled', 'value', 'checked', 'src', 'aria-hidden', 'aria-expanded', 'aria-checked', 'aria-selected', 'aria-pressed', 'aria-disabled', 'aria-busy', 'aria-invalid', 'aria-label', 'data-state'] };
    state.observer.observe(document.documentElement, options);
    // A web component's own insides aren't its page's: each open one is watched too, up to a few.
    let roots = 0;
    for (const el of document.querySelectorAll('*')) {
      if (roots >= 30) break;
      if (el.shadowRoot && !ownLayer(el)) { state.observer.observe(el.shadowRoot, options); roots++; }
    }
    return state;
  }

  // A page come back to with "back" is as it was left, its old mark with it: that mark was for the step that left it.
  globalThis.addEventListener?.('pageshow', (event) => { if (event.persisted) { unwatch(); lapsed = false; stood = null; } });

  function mark() {
    unwatch();
    const read = scan([document.body || document.documentElement], 'visible', { keep: LIMITS.maxChars, timeMs: WATCH.scanMs, looks: false });
    // The very object the observer counts in: a copy of it never hears of a change (it was one, until 2026-12-24's review).
    watched = Object.assign(watching(), { url: location.href, scroll: scrolledTo(), focus: focusedRef(), picture: read.stopped ? null : pictureOf(read) });
    lapsed = false;
    // A step that never came back to ask leaves nothing watching.
    watched.timer = setTimeout(() => { unwatch(); lapsed = true; }, WATCH.keepMs);
    return { ok: true };
  }

  /** The page says it's still at work: loading, or its own bar is up (YouTube's stays up while nothing in it moves). */
  function stillLoading(ms) {
    if (document.readyState === 'loading') return true;
    const bar = document.querySelector?.('yt-page-navigation-progress');
    if (bar && !bar.hidden && !(Number(attr(bar, 'aria-valuenow')) >= 100)) return true;
    // Some pages leave this on for good, so it's believed only for a while.
    const busy = ms < 1500 ? document.querySelector?.('main[aria-busy="true"],[role="main"][aria-busy="true"],[role="feed"][aria-busy="true"]') : null;
    return !!busy && shown(busy, 'visible') === 'yes';
  }

  /** Waits until the page has done what the step made it do. A page out of view isn't waited on: its timers barely run. */
  async function settle(state, { quick = false, maxMs = WATCH.maxMs } = {}) {
    const started = performance.now();
    const longest = quick ? Math.min(400, maxMs) : maxMs;
    // Since the last time it was waited on: in a batch, an earlier step's changes say nothing of this one's.
    const from = state.settled;
    const url = state.seenUrl ?? state.url;
    let movedAt = 0;
    let countAtMove = 0;
    const over = (still) => {
      state.settled = state.count;
      state.seenUrl = location.href;
      return still;
    };
    while (true) {
      const now = performance.now();
      const ms = now - started;
      const count = state.count - from;
      if (document.visibilityState === 'hidden') return over(true);
      const moved = !!url && location.href !== url;
      if (moved && !movedAt) { movedAt = now; countAtMove = state.count; }
      if (ms >= longest) return over(!(count && now - state.last < WATCH.quietMs));
      if (!stillLoading(ms)) {
        const quiet = now - Math.max(state.last, started);
        // An address that changed with nothing drawn yet: the page is on its way (YouTube's came 1.2 s later).
        const coming = moved && !quick && state.count - countAtMove < 3 && now - movedAt < 1600;
        if (!coming && (count || moved) && quiet >= (quick ? WATCH.quickMs : moved ? WATCH.movedQuietMs : WATCH.quietMs)) return over(true);
        if (!coming && !count && !moved && ms >= (quick ? WATCH.quickMs : WATCH.firstMs)) return over(true);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /** Whether there's something to tell already: another address, another place on the page, a field gone into, a line that's not as it was. */
  function movedOn(state) {
    if (location.href !== state.url || scrolledTo() !== state.scroll) return true;
    const onto = focusedRef();
    if (onto !== state.focus && EDITABLE(deepActive())) return true;
    const read = scan([document.body || document.documentElement], 'visible', { keep: LIMITS.maxChars, timeMs: WATCH.scanMs, looks: false });
    if (read.stopped) return true;
    const lines = read.regions.flatMap((one) => one.entries);
    const flowing = lines.filter(({ el }) => byItself(el)).length;
    if (!flowing && lines.length !== state.picture.size) return true;
    return lines.some(({ el, plain: line }) => !byItself(el) && state.picture.get(refFor(el))?.[0] !== hash(steady(line.trim())));
  }

  /** Part of something that never stops being added to: what's new there isn't what a step did. */
  function byItself(el) {
    for (let up = el, tries = 0; up && tries < 8; up = up.parentElement, tries++) if (streams.has(up)) return true;
    return false;
  }

  async function changes({ quick = false, maxMs, late = false } = {}) {
    const state = watched;
    const limit = Math.min(6000, Math.max(50, Number(maxMs) || WATCH.maxMs));
    if (!state) {
      // A document of its own since the step: what's in it is all new, and is read as a page.
      const fresh = Object.assign(watching(), { url: '' });
      const expired = lapsed;
      lapsed = false;
      try { await settle(fresh, { quick, maxMs: limit }); } finally { fresh.observer?.disconnect(); }
      if (expired) return { ok: true, lapsed: true, moved: false, url: location.href, text: 'It took a while, so what it changed can’t be told: read the page.', news: '', links: [] };
      return { ok: true, fresh: true, changed: true, moved: false, url: location.href, text: '', news: '', links: [] };
    }
    const settled = await settle(state, { quick, maxMs: limit });
    const still = !settled || (state.streamed > 0 && performance.now() - state.streamed < 300);
    // One of several steps in a row: the page before the first is kept, and what they all did is said after the last.
    if (quick) return { ok: true, changed: state.count > 0, quick: true, moved: location.href !== state.url, url: location.href, text: '', news: '', links: [] };
    // Nothing to be seen yet is most often a page waiting on its server: a basket that filled half a second after the
    // press was "nothing changed", and the model pressed it again. Looked at once more when something moves.
    if (!late && settled && state.picture && document.visibilityState !== 'hidden' && !movedOn(state)) {
      const before = state.count;
      const from = performance.now();
      while (state.count === before && performance.now() - from < WATCH.lateMs && watched === state) await new Promise((resolve) => setTimeout(resolve, 25));
      if (state.count !== before && watched === state) return changes({ maxMs: Math.max(300, limit - WATCH.lateMs), late: true });
    }
    const { url, scroll, focus, picture, count } = state;
    unwatch();
    const moved = location.href !== url;
    const read = scan([document.body || document.documentElement], 'visible', { keep: LIMITS.maxChars, timeMs: WATCH.scanMs * 2 });
    const notes = [];
    const at = scrolledTo();
    if (at !== scroll) notes.push(`The page is scrolled to ${at} (it was ${scroll}).`);
    if (still) notes.push('It’s still changing.');
    const onto = focusedRef();
    const field = onto && onto !== focus ? deepActive() : null;
    const focused = !field ? '' : `The focus is on ${roleOf(field)}${nameOf(field, roleOf(field)) ? ` ${quote(nameOf(field, roleOf(field)))}` : ''} [${onto}] now.`;
    const answer = (changed, text, news = '') => ({ ok: true, changed, ...(field ? { focus: EDITABLE(field) ? 'field' : 'control' } : {}), moved, still, url: location.href, text: [text, ...notes, !changed || EDITABLE(field) ? focused : ''].filter(Boolean).join('\n'), news, links: read.links });
    // Nothing to set it against. That something moved is no sign that the step did it, nor stillness that it didn't.
    if (!picture || read.stopped) return answer(moved || at !== scroll || undefined, 'The page is too big to say what changed: look at the part that matters (find, or read_page with a ref).');
    const fresh = [];
    const altered = [];
    let ticks = 0;
    const now = new Set();
    for (const one of read.regions) {
      for (const entry of one.entries) {
        const ref = refFor(entry.el);
        now.add(ref);
        const before = picture.get(ref);
        if (!before) fresh.push([one, entry]);
        // Compared without the looks: a button's colour under the pointer is no news. And what moves by itself (a
        // counter) isn't what the step did.
        else if (before[0] !== hash(steady(entry.plain.trim()))) {
          if ((state.slices.get(entry.el)?.[0] || 0) >= 4) ticks++; else altered.push(entry);
        }
      }
    }
    const left = [...picture].filter(([ref]) => !now.has(ref));
    const gone = left.filter(([, [, name]]) => name);
    const own = fresh.filter(([, entry]) => !byItself(entry.el)).length;
    const changed = fresh.length > 0 || altered.length > 0 || left.length > 0 || moved || at !== scroll;
    // Only a chat going by: whether the step did anything can't be told from it.
    const certain = own > 0 || altered.length > 0 || moved || at !== scroll || (left.length > 0 && !fresh.length) || undefined;
    // Out of view, it was read the moment after the step: that nothing shows yet is no sign that nothing was done.
    if (!changed && document.visibilityState === 'hidden') return answer(undefined, 'The page is out of view, so it wasn’t waited for: what the step did may not show yet. Read the page.');
    if (!changed) return answer(false, `Nothing on the page seems to have changed${count > ticks ? ' that shows' : ''}.`);
    // Mostly new: said as the page it is now, by region, rather than as a list of additions.
    if (fresh.length > 25 && fresh.length > now.size * 0.5) {
      return answer(certain, `The page is different now:\n${laidOut(read.regions, WATCH.movedChars).lines.join('\n')}`, fresh.slice(0, 200).map(([, entry]) => entry.text).join('\n').slice(0, 4000));
    }
    const lines = [];
    let size = 0;
    const say = (mark, text) => {
      const line = `${mark} ${text.trim()}`;
      if (size + line.length > WATCH.chars) return false;
      size += line.length + 1;
      lines.push(line);
      return true;
    };
    const told = (list, most, tell) => {
      let kept = 0;
      for (const item of list) if (kept >= most || !tell(item)) break; else kept++;
      return list.length - kept;
    };
    // A dialog that came up is first in read.regions, so it's first here.
    const dialogs = [...new Set(fresh.map(([one]) => one))].filter((one) => /dialog/.test(one.kind) && fresh.filter(([own]) => own === one).length === one.entries.length);
    for (const one of dialogs) say('+', `${one.kind}${one.name ? ` ${quote(one.name)}` : ''} [${refFor(one.el)}], with:`);
    const moreAltered = told(altered, WATCH.fewer, (entry) => say('~', entry.text));
    const moreFresh = told(fresh, WATCH.lines, ([, entry]) => say('+', `${entry.text}${entry.covered ? ' (covered)' : ''}`));
    const moreGone = told(gone, WATCH.fewer, ([ref, [, name]]) => say('−', `${name} [${ref}]`));
    const more = [moreFresh ? `${moreFresh} more new` : '', moreAltered ? `${moreAltered} more altered` : '', moreGone ? `${moreGone} more gone` : ''].filter(Boolean);
    const news = [...altered, ...fresh.map(([, entry]) => entry)].slice(0, 60).map((entry) => entry.text).join('\n').slice(0, 4000);
    return answer(certain, `What changed on the page (+ new, ~ altered, − gone):\n${lines.join('\n')}${more.length ? `\n…and ${more.join(', ')}: read the page for them.` : ''}`, news);
  }

  // ---------------------------------------------------------------------------
  // The agent's cursor and glowing edge
  // ---------------------------------------------------------------------------
  let host = null;
  let parts = null;
  let cursorAt = null;
  let doneTimer = 0;

  function ensureLayer() {
    if (host?.isConnected) return parts;
    host = document.createElement('div');
    host.id = 'jester-agent-layer';
    host.setAttribute('data-jester', '');
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;contain:strict;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      :host { all: initial; }
      .glow { position: fixed; inset: 0; pointer-events: none; opacity: 0; transition: opacity .3s ease;
        box-shadow: inset 0 0 0 2px ${ACCENT}e6, inset 0 0 26px 4px ${ACCENT}59; }
      .glow.on { opacity: 1; animation: breathe 2.6s ease-in-out infinite; }
      @keyframes breathe { 0%, 100% { opacity: .75; } 50% { opacity: 1; } }
      .cursor { position: fixed; left: 0; top: 0; width: 24px; height: 24px; pointer-events: none; opacity: 0;
        transition: transform 160ms cubic-bezier(.2,.7,.3,1), opacity .2s ease; will-change: transform;
        filter: drop-shadow(0 2px 4px rgba(0,0,0,.45)); }
      .cursor.on { opacity: 1; }
      .ripple { position: fixed; left: 0; top: 0; width: 30px; height: 30px; margin: -15px 0 0 -15px; border-radius: 50%;
        border: 2px solid ${ACCENT}; pointer-events: none; opacity: 0; }
      .ripple.go { animation: ripple 380ms ease-out; }
      @keyframes ripple { from { opacity: .95; transform: var(--at) scale(.3); } to { opacity: 0; transform: var(--at) scale(1.5); } }
    </style>
    <div class="glow"></div>
    <div class="ripple"></div>
    <div class="cursor"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
      <path d="M3 2 L3 19 L7.6 14.8 L10.6 21.6 L13.6 20.3 L10.7 13.6 L17 13.4 Z" fill="#ffffff" stroke="#5b3fc4" stroke-width="1.6" stroke-linejoin="round"/>
    </svg></div>`;
    parts = { glow: root.querySelector('.glow'), cursor: root.querySelector('.cursor'), ripple: root.querySelector('.ripple') };
    document.documentElement.append(host);
    return parts;
  }

  const frames = (count = 2) => new Promise((done) => {
    if (document.visibilityState !== 'visible') { done(); return; }
    const step = (left) => left ? requestAnimationFrame(() => step(left - 1)) : done();
    step(count);
    setTimeout(done, 120);
  });

  async function layer({ glow, cursor, hidden, done } = {}) {
    if (done) {
      clearTimeout(doneTimer);
      if (!host?.isConnected) return { ok: true };
      parts.glow.classList.remove('on');
      parts.cursor.classList.remove('on');
      cursorAt = null;
      doneTimer = setTimeout(() => { host?.remove(); host = null; parts = null; }, 600);
      return { ok: true };
    }
    clearTimeout(doneTimer);
    const view = ensureLayer();
    if (typeof hidden === 'boolean') {
      host.style.visibility = hidden ? 'hidden' : 'visible';
      if (hidden) await frames(2);
      return { ok: true };
    }
    if (typeof glow === 'boolean') view.glow.classList.toggle('on', glow);
    if (cursor && Number.isFinite(cursor.x) && Number.isFinite(cursor.y)) {
      const x = Math.round(cursor.x), y = Math.round(cursor.y);
      const visible = document.visibilityState === 'visible';
      const first = !cursorAt;
      if (first) {
        view.cursor.style.transition = 'none';
        view.cursor.style.transform = `translate(${x - 3}px, ${y - 2}px)`;
        void view.cursor.offsetWidth;
        view.cursor.style.transition = '';
      } else {
        view.cursor.style.transform = `translate(${x - 3}px, ${y - 2}px)`;
      }
      view.cursor.classList.add('on');
      const moved = first ? 0 : Math.hypot(x - cursorAt.x, y - cursorAt.y);
      cursorAt = { x, y };
      if (visible && moved > 2) await new Promise((resolve) => setTimeout(resolve, 170));
      if (cursor.press) {
        view.ripple.style.setProperty('--at', `translate(${x}px, ${y}px)`);
        view.ripple.style.transform = `translate(${x}px, ${y}px)`;
        view.ripple.classList.remove('go');
        void view.ripple.offsetWidth;
        view.ripple.classList.add('go');
      }
    }
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // A verification code's field (agent-hands.js enter_code)
  // ---------------------------------------------------------------------------
  /** One box a figure, in a row: inputs that take a single character, together, in order from this one. */
  function codeBoxes(el) {
    const single = (box) => box.tagName === 'INPUT' && (Number(box.maxLength) === 1 || Number(attr(box, 'size')) === 1);
    if (!single(el)) return [el];
    let group = el.parentElement;
    for (let up = 0; up < 4 && group; up++, group = group.parentElement) {
      const row = Array.from(group.querySelectorAll('input')).filter((box) => single(box) && !box.disabled && String(box.type).toLowerCase() !== 'hidden');
      if (row.length >= 4 && row.includes(el)) return row.slice(row.indexOf(el));
    }
    return [el];
  }

  function codeField(ref) {
    const found = lookup(ref);
    if (found.error) return { ok: false, gone: true, detail: found.error };
    const el = found.el;
    if (!/^(INPUT|TEXTAREA)$/.test(el.tagName) && !el.isContentEditable) return { ok: false, detail: 'That isn’t a text field: give the ref of the box the code goes in.' };
    const type = String(el.type || '').toLowerCase();
    if (type === 'password' || /current-password|new-password|cc-/i.test(attr(el, 'autocomplete'))) return { ok: false, detail: 'That’s a password or payment field: only the user types there.' };
    if (el.disabled || el.readOnly) return { ok: false, detail: 'That field can’t be typed into.' };
    const boxes = codeBoxes(el);
    for (const box of boxes) box.setAttribute('data-jester-secret', 'code');
    // What draws the code beside the boxes (a figure a box, shown in its own text): the smallest wrapper of the boxes
    // with nothing in it to press or follow, up to three levels, is the user's own too.
    const pressable = 'button,a[href],[role="button"],[role="link"],input[type="submit"],input[type="button"],select';
    let area = null;
    let at = boxes.length > 1 ? boxes[0].parentElement : el.parentElement;
    for (let up = 0; at && up < 3 && at !== document.body; up++, at = at.parentElement) {
      if (!boxes.every((box) => at.contains(box)) || at.querySelector(pressable) || (at.innerText || '').replace(/[\s\d•*·]/g, '').length > 40) break;
      area = at;
    }
    if (area) area.setAttribute('data-jester-secret-area', 'code');
    el.scrollIntoView?.({ block: 'center', inline: 'center' });
    const points = boxes.map((box) => {
      const rect = box.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    });
    return { ok: true, name: nameOf(el, roleOf(el)) || 'the code field', points };
  }

  function codeFilled() {
    const boxes = Array.from(document.querySelectorAll('[data-jester-secret="code"]'));
    return { ok: true, boxes: boxes.length, filled: boxes.filter((box) => String(box.value ?? box.textContent ?? '').length > 0).length };
  }

  globalThis.__jesterRefs = Object.freeze({ version: 3, read: outline, mark, changes, stand, find, point, pointForAgent, about, setValue, text, view,
    scrollTo, layer, codeField, codeFilled });
})();
