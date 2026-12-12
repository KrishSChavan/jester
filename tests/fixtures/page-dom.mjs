/**
 * A small DOM for the extension's page scripts (agent-page.js, and page-refs.js after it): it supplies the browser's
 * primitives, and all extraction, identity, budgeting, validation and permission logic runs from the production
 * scripts. Moved out of tests/agent-page.test.mjs on 2026-12-11 so page-refs.js could be tried too
 * (tests/extension-review.test.mjs).
 */
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

export const PAGE_SOURCE = await readFile(new URL('../../jester-extension/src/content/agent-page.js', import.meta.url), 'utf8');
export const REFS_SOURCE = await readFile(new URL('../../jester-extension/src/content/page-refs.js', import.meta.url), 'utf8');
const source = PAGE_SOURCE;

// A small DOM fixture supplies browser primitives; all extraction, identity,
// budgeting, validation and permission logic runs from the production script.
export function browser(script = source) {
  let doc;
  const metrics = { styles: 0, rects: 0, queries: 0 };
  class Text {
    constructor(value) { this.nodeType = 3; this.nodeValue = value; this.parentElement = null; }
    get textContent() { return this.nodeValue; }
  }
  class Element {
    constructor(tag, attributes = {}) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.attributes = new Map(Object.entries(attributes));
      this.childNodes = [];
      this.parentElement = null;
      this.style = { display: 'block', visibility: 'visible', opacity: '1', overflowY: 'visible' };
      this.rect = { left: 10, top: 10, width: 200, height: 35, right: 210, bottom: 45 };
      this.events = [];
      this.clientHeight = 600; this.clientWidth = 900; this.scrollHeight = 600;
      this.disabled = false; this.readOnly = false;
      this._value = attributes.value || '';
      this.scrolls = [];
    }
    get id() { return this.getAttribute('id') || ''; }
    set id(value) { this.setAttribute('id', value); }
    get type() { return this.getAttribute('type') || (this.tagName === 'INPUT' ? 'text' : this.tagName === 'BUTTON' ? 'submit' : ''); }
    get hidden() { return this.hasAttribute('hidden'); }
    get inert() { return this.hasAttribute('inert'); }
    get isContentEditable() { return this.getAttribute('contenteditable') === 'true' || this.getAttribute('contenteditable') === ''; }
    get isConnected() { return this === doc?.documentElement || !!this.parentElement?.isConnected; }
    get textContent() { return this.childNodes.map((node) => node.textContent).join(''); }
    set textContent(value) { this.childNodes = []; this.append(new Text(String(value))); }
    get form() { return this.closest('form'); }
    get options() { return this.querySelectorAll('option'); }
    get selected() { return this.parentElement?._value === this._value; }
    get labels() { return doc.querySelectorAll('label').filter((label) => label.getAttribute('for') === this.id && this.id); }
    get value() { return this._value; }
    set value(value) { this._value = String(value); }
    getAttribute(key) { return this.attributes.get(key) ?? null; }
    hasAttribute(key) { return this.attributes.has(key); }
    setAttribute(key, value) { this.attributes.set(key, String(value)); }
    append(...nodes) {
      for (let node of nodes) {
        if (typeof node === 'string') node = new Text(node);
        if (node.parentElement) node.remove();
        node.parentElement = this; this.childNodes.push(node);
      }
      return this;
    }
    remove() {
      if (this.parentElement) this.parentElement.childNodes = this.parentElement.childNodes.filter((node) => node !== this);
      this.parentElement = null;
    }
    matches(selector) {
      return selector.split(',').some((part) => {
        const item = part.trim();
        const tag = item.match(/^[a-z][a-z0-9]*/i)?.[0];
        if (tag && tag.toUpperCase() !== this.tagName) return false;
        const attrs = [...item.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
        return attrs.every(([, key, value]) => value === undefined ? this.hasAttribute(key) : this.getAttribute(key) === value);
      });
    }
    closest(selector) { for (let el = this; el; el = el.parentElement) if (el.matches(selector)) return el; return null; }
    contains(node) { for (let el = node; el; el = el.parentElement) if (el === this) return true; return false; }
    querySelectorAll(selector) {
      metrics.queries++;
      const result = [];
      const visit = (el) => {
        for (const child of el.childNodes) if (child.nodeType === 1) { if (child.matches(selector)) result.push(child); visit(child); }
      };
      visit(this); return result;
    }
    getBoundingClientRect() { metrics.rects++; return this.rect; }
    getClientRects() { return this.fragments || [this.rect]; }
    scrollIntoView() {}
    scrollBy(args) { this.scrolls.push(args); }
    scrollTo(args) { this.scrolls.push(args); }
    focus() { doc.activeElement = this; }
    dispatchEvent(event) { this.events.push(event.type); this.onEvent?.(event); return !event.defaultPrevented; }
    click() { this.clicked = (this.clicked || 0) + 1; if (this.type === 'checkbox') this.checked = !this.checked; this.events.push('click'); this.onClick?.(); }
    requestSubmit() { this.submitted = (this.submitted || 0) + 1; }
  }
  class Input extends Element {
    constructor(attributes) { super('input', attributes); }
    get value() { return this._value; }
    set value(value) { this.nativeSets = (this.nativeSets || 0) + 1; this._value = String(value); }
    select() { this.selection = [0, this._value.length]; }
    setSelectionRange(start, end) { this.selection = [start, end]; }
  }
  class TextArea extends Input { constructor(attributes) { super(attributes); this.tagName = 'TEXTAREA'; } }
  class Select extends Element { constructor(attributes) { super('select', attributes); } }
  class BrowserEvent {
    constructor(type, options = {}) { this.type = type; Object.assign(this, options); }
    preventDefault() { this.defaultPrevented = true; }
  }
  const html = new Element('html');
  const body = new Element('body');
  doc = { documentElement: html, body, title: 'Watch Rick & Morty', activeElement: body, scrollingElement: body,
    createElement(tag) { return new Element(tag); },
    querySelectorAll(selector) { return html.querySelectorAll(selector); },
    getElementById(id) { return [html, ...html.querySelectorAll('[id]')].find((el) => el.id === id) || null; }
  };
  html.append(body);
  const location = { href: 'https://watch.example/shows?token=private-token&query=rick' };
  // Window listeners, so a test can deliver the trusted mousemove a real (debugger) pointer makes.
  const listeners = new Map();
  const windowEvents = {
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); }
  };
  const trustedMove = (x, y) => { for (const fn of listeners.get('mousemove') || []) fn({ type: 'mousemove', isTrusted: true, clientX: x, clientY: y }); };
  const context = vm.createContext({ ...windowEvents, document: doc, location, innerWidth: 1200, innerHeight: 800,
    getComputedStyle: (el) => { metrics.styles++; return el.style; }, URL, Math, setTimeout, clearTimeout,
    Event: BrowserEvent, MouseEvent: BrowserEvent, PointerEvent: BrowserEvent, KeyboardEvent: BrowserEvent,
    HTMLInputElement: Input, HTMLTextAreaElement: TextArea, HTMLSelectElement: Select
  });
  vm.runInContext(script, context);
  function el(tag, attrs = {}, text = '') {
    const node = tag === 'input' ? new Input(attrs) : tag === 'textarea' ? new TextArea(attrs) : tag === 'select' ? new Select(attrs) : new Element(tag, attrs);
    if (text) node.append(text);
    return node;
  }
  return { api: context.__jesterAgentPage, context, doc, body, location, el, metrics, trustedMove, listeners };
}

/** The page with page-refs.js loaded after agent-page.js, as the paid agent has it: `refs` is its __jesterRefs. */
export function browserWithRefs() {
  const prelude = 'var performance = { now: () => Date.now() }; var HTMLElement = function HTMLElement() {}; var devicePixelRatio = 1;\n';
  const state = browser(`${prelude}${PAGE_SOURCE}\n${REFS_SOURCE}`);
  const proto = Object.getPrototypeOf(Object.getPrototypeOf(state.el('input')));
  Object.defineProperties(proto, {
    children: { get() { return this.childNodes.filter((node) => node.nodeType === 1); } },
    innerText: { get() { return this.textContent; } }
  });
  state.doc.visibilityState = 'visible';
  return { ...state, refs: state.context.__jesterRefs };
}
