/**
 * Which of the browser agent's steps need no asking, though the page's own rules say to ask: a move in a game the user
 * asked him to play, and the same button again for other choices once they've said yes to it here (common/game.js has
 * why). The hands (agent-hands.js) and the older way of working (service-worker.js executeAgent) both go by it.
 */
import { keepOf } from '../common/allowed.js';
import { atGame, gameAsked, gameMove, handsInName, personalBox, wantsAsking } from '../common/game.js';

const placeOf = (address) => { try { return new URL(address); } catch { return null; } };
const site = (url) => url.hostname.replace(/^www\./, '');
const OWN_PAGES = /(?:^|[/_-])(?:accounts?|subscri\w*|check-?out|cart|basket|log-?in|sign-?(?:in|up|out)|auth(?:orize|enticat\w*)?|oauth\w*|openid|sso|billing|payments?|purchase|orders?|register|donate|delete|settings|profile)(?:[/_.-]|$)/i;
/** A page that signs in to another site with this one's account. */
const HANDS_ON = /(?:^|[/_.-])(?:auth(?:orize)?|oauth\w*|openid|sso|connect|consent)(?:[/_.-]|$)/i;
/** Whether it leads off this site, or he's on an account's, a shop's or a sign-in's page of it, or it leads to one. */
function elsewhere(about, here) {
  if (about.external || (here && OWN_PAGES.test(here.pathname))) return true;
  const to = about.url ? placeOf(about.url) : null;
  if (!to || !here) return !!about.url;
  return site(to) !== site(here) || (to.pathname !== here.pathname && OWN_PAGES.test(to.pathname));
}
/** Whether something of the user's own, or something to be read by others, goes with it. */
const personal = (near, inGame = false) => near.writes || near.boxes.some((names) => personalBox(names, inGame));

/** The game the task is to play, when the page it's on looks like it; null otherwise. */
export function gameHere(run, tab) {
  const game = gameAsked(run.goal, run.meant);
  return game && atGame(game, tab?.url, tab?.title) ? game : null;
}

/**
 * Whether this step is a move in that game.
 * @param {object} about  what the page says of it (page-refs.js about, agent-page.js classify)
 * @param {{enter?:boolean, typing?:boolean, text?:string}} [how]
 */
export function isMove(run, about, tab, { enter = false, typing = false, text = '' } = {}) {
  const near = about?.near;
  if (about?.category !== 'sensitive' || !near || near.marked || near.signs || near.unsure || about.chooser || run.asking || !gameHere(run, tab)) return false;
  const game = gameHere(run, tab);
  const at = { text, personal: personal(near, true), money: near.money, elsewhere: elsewhere(about, placeOf(tab?.url)) };
  // Keys with nothing focused go to the page, which has no name but all its words ("Subscribe Log in q w e r t y"): in
  // Wordle that's how a word is put in.
  if (about.role === 'page' && !about.field && !near.dialog) return gameMove({ ...at, enter, typing: !enter });
  // Enter on a tile hands in the form it's in.
  const tile = enter && !about.field && /^(?:checkbox|radio|switch|option)$/.test(about.role || '') && !!near.submit;
  // A press on a box only goes into it.
  const into = !!about.field && !enter;
  return gameMove({ ...at, name: (enter && about.field) || tile ? near.submit : about.name || about.label || '', enter: enter && !!about.field, typing: typing || into, box: about.field ? about.name || about.label || '' : '', dialog: near.dialog, row: near.row || game.removes });
}

/** Which page it is, by its address: all of it but which question of the same set it's at, so that another quiz is another page. */
const AT = /^(?:page|p|q|question|step|n|index|i|item|pos)$/i;
function pageOf(here) {
  const search = [...new URLSearchParams(here.search)].filter(([name]) => !AT.test(name)).map((one) => one.join('=')).join('&');
  return `${here.host}${here.pathname}${search ? `?${search}` : ''}${here.hash.replace(/((?:question|page|step|q)[/=-]?)\d+$/i, '$1')}`;
}
/**
 * What a yes to this step covers besides it, as a key to keep it by; '' for nothing. A quiz's Submit, a filter's Check:
 * the same button on the same page, with something else picked. Never where anything's written, bought or sent to
 * someone, nor when the user said to be asked. And a game in another site's frame, whose insides can't be read.
 */
export function coveredBy(run, about, effect, tab) {
  if (about?.category !== 'sensitive' || wantsAsking(run.goal, run.meant)) return '';
  const here = placeOf(tab?.url);
  if (!here) return '';
  if (about.frame) return gameHere(run, tab) ? `frame ${about.frame} on ${pageOf(here)}` : '';
  const near = about.near;
  if (!near || !effect?.picks || effect.kind !== 'send' || effect.words || !handsInName(effect.text)) return '';
  if (personal(near) || near.money || near.dialog || near.unsure || near.frames || elsewhere(about, here)) return '';
  return `${effect.text} on ${pageOf(here)}`;
}
const ONLY_OPENS = /^(?:sign in|log ?in|account|my account|account settings)$/i;
const LOOKS_UP = /^(?:search|find|look up|filter|show results)$/i;
/**
 * What a yes to this step may be kept as for good (common/allowed.js), or null: a box typed in, a search, a link to a
 * sign-in page. Never a Submit, however plain its page: what it hands in is another thing the next time, and no list of
 * words tells the ones that matter (the reviews, 2026-12-25: a yes to Bob's timecard would have approved Ana's). A yes to
 * one stands for its page while the task goes on (coveredBy), which the question says. Nor a choice from a list:
 * "Friends" for one album isn't "Public" for another.
 */
export function keepFor(run, about, tab, { enter = false, typing = false, text = '', value } = {}) {
  const near = about?.near;
  const here = placeOf(tab?.url);
  if (about?.category !== 'sensitive' || !near || !here || about.chooser || about.frame || about.external || near.money || wantsAsking(run.goal, run.meant)) return null;
  const name = String(about.name || about.label || '').trim();
  const where = site(here);
  if (typing && OWN_PAGES.test(here.pathname)) return null;
  if (typing && value !== undefined && (/^(?:select|combobox|listbox|radio)$/.test(about.role || '') || !about.role)) return null;
  if (typing) return keepOf('type', [name, where], `Type in “${name}” on ${where}`);
  if (near.dialog) return null;
  const button = enter && about.field ? near.submit : name;
  if (about.field && !enter) return null;
  // Which of an address's pages it is goes by more than its path, often as not ("?assignment=2"): never kept.
  if (here.search || here.hash || near.unsure || near.frames || (elsewhere(about, here) && !ONLY_OPENS.test(button))) return null;
  if (ONLY_OPENS.test(button)) {
    const to = about.role === 'link' && !near.boxes.length && !OWN_PAGES.test(here.pathname) ? placeOf(about.url) : null;
    return to && !HANDS_ON.test(to.pathname) ? keepOf('go', [button, where, `${site(to)}${to.pathname}`], `Open “${button}” on ${where}`) : null;
  }
  if (personal(near) || String(text).length > 200 || /[\r\n]/.test(text)) return null;
  if (!LOOKS_UP.test(button) || !enter || near.boxes.length !== 1) return null;
  return keepOf('press', [button, `${where}${here.pathname}`], `Press “${button}” on ${where}${here.pathname === '/' ? '' : here.pathname}`);
}
/** Added to the question, so that it says what the yes is to. */
export const covers = (key) => (!key ? '' : key.startsWith('frame ') ? ', and go on playing there' : ', now and for your other answers on this page');
