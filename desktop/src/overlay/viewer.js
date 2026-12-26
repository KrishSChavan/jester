/**
 * The Mac's small viewer (src/main/viewer.js): the pictures or videos he found, small and to choose from, or one of
 * them large. Drawn as in his window (home/gallery.js); here are only the window's own bar, what he's asked to do
 * with it, and how much room it needs.
 */

import { createStage, galleryElement } from '../home/gallery.js';

const $ = (id) => document.getElementById(id);
const view = $('view');
/** The gallery it shows, and the one of it that's large, if one is. */
let card = null;
let stage = null;
let big = false;
/** They or he are talking: a video's turned down. */
let ducked = false;

const tell = (message) => chrome.runtime.sendMessage({ type: 'jester/gallery', ...message });

/** What's up, and the room it needs besides a video itself: the window is made that big, and comes up. */
function looks() {
  const mode = !stage ? 'grid' : big ? 'big' : 'play';
  document.body.dataset.mode = mode;
  $('all').hidden = !stage || card.items.length < 2;
  $('bigger').hidden = !stage;
  // The line round the window too, a pixel above and below.
  const around = $('bar').offsetHeight + (stage ? stage.el.querySelector('.gallery-bar').offsetHeight : view.firstElementChild.offsetHeight) + 2;
  const label = big ? 'Make it smaller' : 'Make it bigger';
  $('bigger').title = label;
  $('bigger').setAttribute('aria-label', label);
  tell({ op: 'look', mode, around });
}

function take(next) {
  card = next;
  const what = card.of === 'videos' ? 'Videos' : 'Pictures';
  $('title').textContent = card.query ? `${what}: ${card.query}` : what;
  $('all').title = `All ${what.toLowerCase()}`;
  $('all').setAttribute('aria-label', `All ${what.toLowerCase()}`);
}

/** The small ones. */
function showGrid() {
  stage?.close();
  stage = null;
  big = false;
  view.replaceChildren(galleryElement(card, { onOpen: (n) => (open(n), tell({ op: 'opened', id: card.id, n })) }));
  looks();
}

/** One of them, large. @returns {Promise<{ok:boolean, text?:string}>} once it's really up, or can't be, with why */
function open(n) {
  if (stage) return stage.show(n);
  view.replaceChildren();
  // The window can't fill the screen: "bigger" is as far as it goes.
  stage = createStage({ host: view, card, n, fullScreen: false, onShow: (now, { byHand }) => byHand && tell({ op: 'opened', id: card.id, n: now }) });
  stage.duck(ducked);
  looks();
  return stage.ready;
}

/** What he's asked of it. */
async function asked({ op, card: next, n }) {
  if (op === 'show' || op === 'open') {
    if (next.id !== card?.id) {
      stage?.close();
      stage = null;
    }
    take(next);
    if (op === 'open') return open(n);
    showGrid();
    return { ok: true };
  }
  if (!card) return { ok: false };
  const video = card.of === 'videos';
  // "Play it", with none of them large yet: the first. "Pause" and "next" are the music's then (main/gallery.js act).
  if (!stage) return op === 'play' && video ? open(card.items[0].n) : { ok: false, grid: true };
  if (op === 'next' || op === 'back') return stage[op]();
  if (op === 'bigger') {
    big = true;
    looks();
    return { ok: true };
  }
  if (op === 'play' || op === 'pause') return (await stage[op]()) ? { ok: true } : { ok: false, text: video ? `I couldn’t ${op} it from here.` : 'That’s a picture.' };
  return { ok: false };
}

chrome.runtime.onMessage.addListener((message) => {
  // Only what the viewer was asked: a message to his window's page is numbered another way (src/main/viewer.js).
  if (message?.type !== 'jester/gallery' || !String(message.ask).startsWith('viewer-')) return;
  if (message.op === 'duck') {
    ducked = message.on === true;
    stage?.duck(ducked);
    return;
  }
  if (message.op === 'did') return;
  asked(message)
    .catch(() => ({ ok: false }))
    .then(({ ok, text, grid }) => {
      const n = stage?.n;
      // Up all the same, with why it isn't playing: "close it" is about this from now on.
      if (!ok && message.op === 'open' && n) tell({ op: 'opened', id: card.id, n });
      tell({ op: 'did', ask: message.ask, ok: ok === true, ...(grid ? { grid } : {}), ...(n ? { n } : {}), ...(text ? { text } : {}) });
    });
});

$('all').addEventListener('click', showGrid);
$('bigger').addEventListener('click', () => {
  big = !big;
  looks();
});
$('close').addEventListener('click', () => tell({ op: 'shut' }));
