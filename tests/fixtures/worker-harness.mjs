/**
 * The extension's real service worker against a small fake Chrome: a fake chrome.debugger, page replies a test
 * scripts (h.pageReply), and model replies it scripts (h.modelReplies: JSON turns for assistant.js, tool calls for
 * the paid browser agent). Written by the extension's reviewer on 2026-12-11 from tests/worker-browser.test.mjs's
 * fakes. One boot a process: the worker is a module, loaded once.
 *   const h = await boot({ settings }); await h.say('…'); await h.until(() => …);
 */
import assert from 'node:assert/strict';

export async function boot({ settings = {}, tabs: firstTabs = null, quiet = true } = {}) {
  const event = () => {
    const listeners = [];
    return { listeners, addListener(fn) { listeners.push(fn); }, removeListener(fn) { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
      fire(...args) { for (const fn of [...listeners]) fn(...args); } };
  };
  const local = { settings: { enabled: true, voiceEnabled: true, agentPermissionBoundary: 'entertainment', agentRealInput: false, agentLikeClaude: false, ...settings },
    modelConnectionConfigured: true };
  const session = {};
  const area = (data) => ({
    async get(key) { return typeof key === 'string' ? { [key]: structuredClone(data[key]) } : Array.isArray(key) ? Object.fromEntries(key.filter(k => k in data).map(k => [k, structuredClone(data[k])])) : structuredClone(data); },
    async set(values) { Object.assign(data, structuredClone(values)); }, async remove(key) { delete data[key]; }, async setAccessLevel() {} });
  const h = { local, session, sent: [], broadcasts: [], badges: [], notifications: [], created: [], focused: [], tabUpdates: [], debuggerCalls: [],
    modelReplies: [], modelRequests: [], pageReply: null, videos: {}, log: [] };
  h.tabs = firstTabs || [
    { id: 7, windowId: 1, index: 0, active: true, url: 'https://shop.example/cart', title: 'Cart' },
    { id: 8, windowId: 1, index: 1, active: false, url: 'chrome://newtab/', title: 'New Tab' },
    { id: 9, windowId: 1, index: 2, active: false, url: 'https://www.youtube.com/watch?v=1', title: 'Music - YouTube' }
  ];
  let nextId = 100;
  const runtimeMessages = event(), onUpdated = event(), onCreated = event(), onActivated = event(), onRemoved = event(), commands = event();
  const storageChanged = event();
  const activate = (id) => {
    const tab = h.tabs.find((entry) => entry.id === id);
    for (const other of h.tabs) if (other.windowId === tab.windowId) other.active = other.id === id;
    onActivated.fire({ tabId: id, windowId: tab.windowId });
  };
  h.activate = activate;
  const readable = (tab) => /^https?:/.test(tab?.url || '');
  h.loadDelay = 1;
  const loadLater = (id) => setTimeout(() => onUpdated.fire(id, { status: 'complete' }), h.loadDelay);
  const debuggerDetach = event();
  h.attached = new Set();
  globalThis.chrome = {
    runtime: { id: 'extension-test', getURL: (path = '') => `chrome-extension://extension-test/${path}`,
      getContexts: async () => [{ contextType: 'OFFSCREEN_DOCUMENT' }], getManifest: () => ({ version: '0.4.2' }),
      sendMessage: async (message) => { h.broadcasts.push(structuredClone(message)); },
      onMessage: runtimeMessages, onStartup: event(), onInstalled: event() },
    storage: { local: area(local), session: area(session), onChanged: storageChanged },
    offscreen: { createDocument: async () => {}, closeDocument: async () => {} },
    action: { setBadgeText: async ({ text }) => { h.badges.push(text); }, setBadgeBackgroundColor: async () => {} },
    permissions: { contains: async (what) => (what?.permissions || []).includes('nativeMessaging') ? false : true },
    notifications: { create: async (id, options) => { h.notifications.push({ id, ...options }); return id; }, clear: async () => {}, onClicked: event(), onClosed: event() },
    commands: { onCommand: commands },
    debugger: {
      attach: async ({ tabId }) => { h.debuggerCalls.push(['attach', tabId]); h.attached.add(tabId); },
      detach: async ({ tabId }) => { h.debuggerCalls.push(['detach', tabId]); h.attached.delete(tabId); },
      sendCommand: async ({ tabId }, method, params) => { h.debuggerCalls.push(['cmd', tabId, method, structuredClone(params || {})]); if (method === 'Page.captureScreenshot') return { data: '/9j/4AAQ' }; return {}; },
      onDetach: debuggerDetach
    },
    tabs: {
      onUpdated, onCreated, onActivated, onRemoved,
      remove: async (ids) => {
        for (const id of [].concat(ids)) {
          const index = h.tabs.findIndex((tab) => tab.id === id);
          const [gone] = h.tabs.splice(index, 1);
          onRemoved.fire(id, { windowId: gone.windowId });
          if (gone.active && h.tabs.length) activate(h.tabs[Math.min(index, h.tabs.length - 1)].id);
        }
      },
      query: async (info = {}) => h.tabs.filter((tab) => (info.active === undefined || tab.active === info.active) &&
        (info.windowId === undefined || tab.windowId === info.windowId) && (info.audible === undefined || !!tab.audible === info.audible) &&
        (info.url === undefined)).map((tab) => structuredClone(tab)),
      get: async (id) => { const tab = h.tabs.find((entry) => entry.id === id); if (!tab) throw new Error('No tab'); return structuredClone(tab); },
      update: async (id, patch) => {
        h.tabUpdates.push({ id, patch: structuredClone(patch) });
        const tab = h.tabs.find((entry) => entry.id === id);
        if (patch.active) activate(id);
        if (patch.url) { tab.url = patch.url; tab.title = new URL(patch.url).hostname; loadLater(id); }
        return structuredClone(tab);
      },
      create: async (props) => {
        const tab = { id: nextId++, windowId: props.windowId ?? 1, index: props.index ?? h.tabs.length, active: true,
          url: props.url || 'chrome://newtab/', title: props.url ? new URL(props.url).hostname : 'New Tab', ...(props.openerTabId ? { openerTabId: props.openerTabId } : {}) };
        h.tabs.push(tab); h.created.push(structuredClone(props)); onCreated.fire(structuredClone(tab)); activate(tab.id); loadLater(tab.id);
        return structuredClone(tab);
      },
      reload: async (id) => { loadLater(id); },
      getZoom: async () => 1,
      sendMessage: async (tabId, message, options) => {
        const tab = h.tabs.find((entry) => entry.id === tabId);
        if (!readable(tab)) throw new Error('Receiving end does not exist');
        h.sent.push({ tabId, message: structuredClone(message), options });
        const custom = h.pageReply ? await h.pageReply(tabId, message, tab) : undefined;
        if (custom !== undefined) return custom;
        if (message.type === 'jester/agent-observe') return { ok: true, pageId: `doc${tabId}`, revision: 1, url: tab.url, title: tab.title, elements: [], text: `Page: ${tab.title}` };
        if (message.type === 'jester/agent-classify') return { ok: true, category: 'browse', label: 'Control', pageId: `doc${tabId}` };
        if (message.type === 'jester/agent-execute') return { ok: true, detail: 'Done' };
        if (message.type === 'jester/do-action') return { ok: true, detail: message.action === 'PAUSE' ? 'Paused' : message.action };
        if (message.type === 'jester/probe') return h.videos[tabId] || { hasVideo: false };
        if (message.type === 'jester/refs') {
          if (message.op === 'read') return { ok: true, text: `Page: ${tab.title}\nURL: ${tab.url}\n`, url: tab.url, title: tab.title, links: [] };
          if (message.op === 'view') return { ok: true, width: 1000, height: 700, scrollX: 0, scrollY: 0, docWidth: 1000, docHeight: 2000, dpr: 1, visible: true, url: tab.url, masks: [] };
          return { ok: true };
        }
        return { ok: true };
      },
      setZoomSettings: async () => {}, setZoom: async () => {}
    },
    windows: { getLastFocused: async () => ({ id: 1, focused: true, state: 'normal', type: 'normal' }),
      get: async () => ({ id: 1, state: 'normal' }), update: async (id, patch) => (h.focused.push({ id, patch }), {}),
      onFocusChanged: event(), onBoundsChanged: event(), onRemoved: event() },
    scripting: { executeScript: async ({ target, files }) => {
      const tab = h.tabs.find((entry) => entry.id === target.tabId);
      if (!readable(tab)) throw new Error('Cannot access a chrome:// URL');
      if (files) return [];
      return [{ frameId: 0, result: h.videos[target.tabId] || { hasVideo: false } }];
    } },
    sessions: { restore: async () => { throw new Error('Nothing to restore'); } },
    search: { query: async () => {} },
    bookmarks: { search: async () => [] },
    alarms: { create() {}, clear() {}, onAlarm: event() }
  };
  // Scripted model: an entry {calls:[{name,input}]} is a tool-calling turn (paid agent); anything else is the JSON turn of assistant.js.
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('chrome-extension:')) return new Response('', { status: 404 });
    const reply = h.modelReplies.shift();
    if (!reply) throw new Error('No model may be asked');
    h.modelRequests.push(JSON.parse(options.body));
    if (typeof reply === 'function') return reply(url, options);
    if (reply.calls) return Response.json({ choices: [{ message: { content: reply.text || null,
      tool_calls: reply.calls.map((call, index) => ({ id: `call_${h.modelRequests.length}_${index}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input || {}) } })) }, finish_reason: 'tool_calls' }] });
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] });
  };
  if (quiet) { console.info = () => {}; console.log = () => {}; }
  await import(new URL('../../jester-extension/src/background/service-worker.js', import.meta.url).href);
  const handler = runtimeMessages.listeners[0];
  h.engineSender = { id: chrome.runtime.id, url: chrome.runtime.getURL('src/offscreen/offscreen.html') };
  h.uiSender = { id: chrome.runtime.id, url: chrome.runtime.getURL('src/popup/popup.html') };
  h.tick = (ms = 2) => new Promise((done) => setTimeout(done, ms));
  h.until = async (predicate, label = 'the expected state', tries = 800) => {
    for (let attempt = 0; attempt < tries; attempt++) { if (await predicate()) return true; await h.tick(); }
    assert.fail(`Worker did not reach ${label}`);
  };
  h.message = (payload, sender = h.uiSender) => new Promise((resolve) => {
    const async = handler(payload, sender, resolve);
    if (async !== true) resolve(undefined);
  });
  h.say = (text) => h.message({ type: 'jester/voice-command', text }, h.engineSender);
  h.answers = () => h.sent.filter((entry) => entry.message.voice?.phase === 'answer');
  h.history = () => session.history || [];
  h.setSettings = async (patch) => {
    const old = structuredClone(local.settings);
    local.settings = { ...local.settings, ...patch };
    for (const listener of storageChanged.listeners) listener({ settings: { oldValue: old, newValue: local.settings } }, 'local');
    await h.tick();
  };
  h.approval = () => h.broadcasts.findLast((entry) => entry.type === 'jester/approval-state')?.approval || null;
  h.saveModel = async (plan = 'free') => {
    await h.message({ type: 'jester/model-clear' });
    const saved = await h.message({ type: 'jester/model-save', connection: { provider: 'groq', model: 'test-model', key: 'gsk_test_key_0123456789', plan } });
    delete session.modelPacing;
    return saved;
  };
  h.detachEvent = debuggerDetach;
  h.onRemoved = onRemoved; h.onUpdated = onUpdated;
  await h.tick(5);
  return h;
}
