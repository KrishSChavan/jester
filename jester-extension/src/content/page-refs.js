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
 *   read({filter: 'visible'|'interactive'|'all', ref?, maxChars?}) → {ok, text, url, title}
 *   find({query, limit?}) → {ok, text, count}
 *   point(ref) → {ok, x, y, role, name} — scrolled into view if it isn't, at a point where a press reaches it
 *   about({ref}|{x, y}|{focused: true}, kind, extra?) → {ok, category, label, url?, ref, role, name, agentId,
 *     chooser, field} — what an action there would act on, for the worker's approval rules
 *   setValue(ref, value) → {ok, detail}
 *   text({maxChars?}) → {ok, text}
 *   view() → {ok, width, height, scrollX, scrollY, docWidth, docHeight, dpr, visible, url, masks}
 *   scrollTo(ref) → {ok, detail}
 *   layer({glow?, cursor?: {x, y, press?}, hidden?, done?}) → {ok}
 *   codeField(ref) → {ok, name, points} — a verification code's box (or row of boxes, a figure each), marked the
 *     user's own (never read out again, greyed in pictures), with where each is to be pressed; never its value
 *   codeFilled() → {ok, boxes, filled} — how many of those boxes hold something: never what
 */
(() => {
  'use strict';
  // 2: codeField and codeFilled (2026-12-04). An older copy already in the page is replaced.
  if (globalThis.__jesterRefs?.version === 2) return;

  const LIMITS = Object.freeze({ visibleChars: 12000, allChars: 30000, maxChars: 60000, maxNodes: 12000, timeMs: 600,
    name: 100, text: 200, href: 90, options: 12 });
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'BASE', 'PARAM', 'SOURCE', 'TRACK']);
  const PHRASING = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'BR', 'CITE', 'CODE', 'DATA', 'DFN', 'EM', 'I', 'KBD', 'MARK',
    'Q', 'S', 'SAMP', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TIME', 'U', 'VAR', 'WBR', 'IMG', 'FONT', 'LABEL']);
  const CONTROL_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
    'menuitemradio', 'option', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'treeitem', 'listbox', 'gridcell']);
  const LANDMARKS = new Set(['dialog', 'alertdialog', 'navigation', 'main', 'form', 'search', 'banner', 'contentinfo',
    'region', 'complementary', 'alert', 'status', 'menu', 'tablist', 'toolbar', 'grid', 'table', 'list', 'tree']);
  // Landmarks worth a line even without a name of their own: what they are says where the lines under them are.
  const ALWAYS_SHOWN = new Set(['dialog', 'alertdialog', 'alert', 'menu', 'tablist']);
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
    const tag = el.tagName;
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

  function states(el, role, inView, filter) {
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

  /** Only inline children: the element's whole text is one line, and what's under it adds only controls. */
  function textBlock(el) {
    for (const child of el.children) if (!PHRASING.has(child.tagName)) return false;
    return true;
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
    const lines = [];
    const links = new Set();
    let size = 0;
    let visited = 0;
    let truncated = false;
    const started = performance.now();
    const away = { above: 0, below: 0, side: 0 };
    const helper = tools();
    const emit = (line) => {
      if (size + line.length + 1 > budget) { truncated = true; return false; }
      lines.push(line);
      size += line.length + 1;
      return true;
    };

    function line(el, depth, role, name, inView, extra = '') {
      const indent = '  '.repeat(Math.min(depth, 12));
      return `${indent}${role}${name ? ` ${quote(name)}` : ''} [${refFor(el)}]${states(el, role, inView, filter)}${extra}`;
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

    function walk(el, depth, mode) {
      if (truncated) return;
      if (++visited > LIMITS.maxNodes || performance.now() - started > LIMITS.timeMs) { truncated = true; return; }
      if (el.nodeType !== 1 || SKIP.has(el.tagName) || ownLayer(el)) return;
      const visibility = shown(el, filter);
      if (visibility === 'no') return;
      // Where a texted code was typed (codeField): one line, and nothing of what it shows.
      if (el.hasAttribute('data-jester-secret-area')) {
        emit(line(el, depth, 'group', 'Verification code, typed by Jester (never shown)', inViewport(el.getBoundingClientRect()), ''));
        return;
      }
      if (visibility === 'through') {
        for (const child of el.children) walk(child, depth, mode);
        if (el.shadowRoot) for (const child of el.shadowRoot.children) walk(child, depth, mode);
        return;
      }
      const role = roleOf(el);
      const rect = el.getBoundingClientRect();
      const inView = inViewport(rect);
      const wanted = filter === 'all' || inView || (el === root && !!ref);
      if (!inView && filter !== 'all' && rect.width > 0 && rect.height > 0) {
        if (rect.bottom <= 0) away.above++; else if (rect.top >= innerHeight) away.below++; else away.side++;
      }
      let control = isControl(el, role);
      if (!control && mode !== 'control' && role === 'generic' && inView && pointerOnly(el)) control = 'clickable';
      let childDepth = depth;
      let childMode = mode;

      if (control) {
        if (wanted) {
          const shownRole = control === 'clickable' ? 'clickable' : role;
          if (emit(line(el, depth, shownRole, nameOf(el, role), inView, controlExtra(el, role)))) childDepth = depth + 1;
        }
        childMode = 'control';
      } else if (role === 'iframe') {
        if (wanted && filter !== 'interactive') emit(line(el, depth, 'iframe', tidy(attr(el, 'title') || attr(el, 'name'), LIMITS.name), inView, ' (its content isn’t read; use a screenshot)'));
        return;
      } else if (role === 'video' || role === 'audio') {
        if (wanted) emit(line(el, depth, role, tidy(attr(el, 'aria-label') || attr(el, 'title'), LIMITS.name), inView, mediaState(el)));
      } else if (filter !== 'interactive') {
        if (role === 'heading') {
          if (wanted && mode !== 'control') {
            const level = /^H([1-6])$/.exec(el.tagName)?.[1] || attr(el, 'aria-level');
            emit(line(el, depth, 'heading', nameOf(el, role), inView, level ? ` level=${level}` : ''));
          }
          childMode = mode === 'control' ? 'control' : 'text';
        } else if (role === 'image' || role === 'canvas') {
          const name = role === 'canvas' ? tidy(attr(el, 'aria-label') || attr(el, 'title'), LIMITS.name) : nameOf(el, role);
          if (wanted && mode !== 'control' && (name || role === 'canvas') && rect.width >= 8 && rect.height >= 8) {
            emit(line(el, depth, role, name, inView, role === 'canvas' ? ' (drawn: use a screenshot to see it)' : ''));
          }
          if (el.tagName === 'SVG') return;
        } else if (LANDMARKS.has(role) && (landmarkName(el) || ALWAYS_SHOWN.has(role) || LIVE.has(role))) {
          // A status or alert is what it says ("Correct!", "Not a word"): its words are its name, said once.
          const live = LIVE.has(role) && !landmarkName(el);
          const name = live ? tidy(helper ? helper.redact(el.innerText || '', LIMITS.text) : el.innerText, LIMITS.text) : landmarkName(el);
          if (wanted && mode !== 'control' && (name || !live)) {
            if (emit(line(el, depth, role, name, inView))) childDepth = depth + 1;
            if (live) childMode = 'text';
          }
        } else if (mode === 'normal' && wanted) {
          // Inline-only children: the element's whole text is one line, and what's under it adds only controls.
          const block = textBlock(el);
          const text = block ? tidy(helper ? helper.redact(el.innerText || '', LIMITS.text) : el.innerText, LIMITS.text) : directText(el);
          if (text) {
            emit(line(el, depth, 'text', text, inView));
            if (block) childMode = 'text';
          }
        }
      }
      if (role === 'select' || el.tagName === 'SELECT') return;
      for (const child of el.children) walk(child, childDepth, childMode);
      if (el.shadowRoot) for (const child of el.shadowRoot.children) walk(child, childDepth, childMode);
    }

    const run = () => walk(root, 0, 'normal');
    if (helper?.readSnapshot) helper.readSnapshot(run); else run();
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
    if (truncated) tail.push(`[cut short at ${budget} characters: use a ref, the "interactive" filter, find, or a larger max_chars]`);
    if (filter !== 'all' && (away.below || away.above)) {
      tail.push(`[more of the page is ${[away.above ? 'above' : '', away.below ? 'below' : ''].filter(Boolean).join(' and ')} the view: scroll, use find, or read with filter "all"]`);
    }
    return { ok: true, text: [...head, ...lines, ...tail].join('\n'), url: location.href, title: document.title, lines: lines.length, links: [...links] };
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
      if (el.tagName === 'SVG' || el.tagName === 'SELECT') return;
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
      // A frame from another site (a payment form, a sign-in box) can't be looked into: whatever is pressed or typed
      // there is asked about first. One of this page's own is looked into like the page.
      if (/^I?FRAME$/.test(target?.tagName || '')) {
        const inner = sameOriginInside(target, where);
        if (!inner) {
          const host = frameHost(target);
          return { ok: true, category: 'sensitive', label: `something inside an embedded frame${host ? ` from ${host}` : ''}`, ref: refFor(target),
            role: 'iframe', name: tidy(attr(target, 'title'), LIMITS.name) || host || 'embedded frame', agentId: '', chooser: false, field: kind === 'type' };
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
        chooser: CHOOSER_HINT.test(tidy(chooserText, 600)) || CHOOSER_HINT.test(name), field: !!field };
    } catch (error) {
      const detail = String(error?.message || error);
      return { ok: false, detail, sensitive: /sensitive/i.test(detail) };
    }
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
    let raw = root.innerText || '';
    // Where a texted code was typed (codeField): left out, whatever it draws.
    for (const area of root.querySelectorAll('[data-jester-secret-area]')) {
      const shownThere = area.innerText || '';
      if (shownThere.trim()) raw = raw.replace(shownThere, '[verification code, typed by Jester]');
    }
    const clean = raw.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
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

  function view() {
    const scroller = document.scrollingElement || document.documentElement;
    return { ok: true, width: innerWidth, height: innerHeight, scrollX: scroller.scrollLeft, scrollY: scroller.scrollTop,
      docWidth: scroller.scrollWidth, docHeight: scroller.scrollHeight, dpr: devicePixelRatio || 1,
      visible: document.visibilityState === 'visible', url: location.href, masks: masks() };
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

  globalThis.__jesterRefs = Object.freeze({ version: 2, read: outline, find, point, pointForAgent, about, setValue, text, view,
    scrollTo, layer, codeField, codeFilled });
})();
