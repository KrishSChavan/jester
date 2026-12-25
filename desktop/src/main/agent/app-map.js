/**
 * Where things are in the apps he's worked in: which button led to what, and which menu commands were there. A plan is
 * made from the window in front, so what's a click further on was a guess every time ("the playlist must be somewhere
 * under Library"); told what a click there showed before, it's a step that can be planned.
 *
 * Names of controls only, and only ones made wholly of the common words apps name their own things with (APP_WORDS):
 * "New Playlist", "Do Not Disturb", File > Export. Nothing on a screen says whether a button's name is the app's or
 * somebody's: a tab is called by its document, a menu lists folders to move to, a page inside an app has buttons of its
 * own. Until its review (2026-12-24) those were kept, a person's name and a letter's title among them, and told to the
 * planner. A name with one word that isn't on the list is left out, whatever it was. Nor is a row, a message or
 * anything typed kept, nor the button of a step that was asked about. What's remembered is told to a planner as data.
 *
 * Pure but for `storage`. The app keeps it sealed, as it does what it learned (chrome-bridge.js PRIVATE_KEYS), and
 * Settings › Assistant clears it.
 */
import { browserApp } from './actions.js';
import { hasWord, plain } from './screen.js';

export const APP_MAP_KEY = 'desktopAppMap';
export const APP_MAP_LIMITS = Object.freeze({ apps: 30, each: 24, shows: 8, chars: 700, name: 32, words: 4, unusedDays: 60 });
const DAY_MS = 86_400_000;

/** Controls that may be the app's own. A row, a cell or a link is what's in it. */
const CONTROLS = new Set(['button', 'popup', 'tab', 'checkbox', 'radiobutton', 'switch', 'toggle']);
const FIELDS = new Set(['searchfield', 'textfield', 'combobox']);
/** Parts of a window that hold what's in it, whatever the control: a chat's list, a menu that was opened. */
const CONTENT = new Set(['list', 'menu']);
/** What a terminal or a chat shows is someone's; and what a browser does is a site's (browserApp). */
const NOT_THESE = /\b(?:browser|terminal|iterm2?|warp|ghostty|messages|whatsapp|telegram|signal|messenger|1password|bitwarden|keychain access|passwords)\b/i;

/**
 * The words apps name their own controls and commands with. None that's also a person's name or what a private thing
 * is likely to be called: a name left out costs a plan a look; one kept is told to a model.
 */
const APP_WORDS = new Set(`a about accessibility account action activity add advanced album alert align all always and app appearance apply archive arrange artist
as at attach attachment audio auto automatic automatically available back background badge balance bar battery below bold bookmark border bottom brightness browse
bullet button by calendar camera cancel caption category center centre change chapter check checklist choose clean clear clock close collapse collection color colour column
command comment compact compare complete compose connect contact content continue control copy cover create crop current custom customise customize cut dark dashboard
data date day default delay desktop detail developer device dialog dictation disconnect display do dock document done down download draft draw duplicate duration
edit editor effect emoji empty end enter equalizer erase event expand export extension extra family favorite favourite feature feed feedback field file fill filter find
finish first fit flag focus folder font for format forward front full fullscreen gallery general go graph grid group header heading height help hidden hide highlight history
home icon image import in inbox indent info information input insert inspector install integration italic item join justify keyboard label language large last later
latest layer layout learn left less library light like line link list live location lock login loop lower lyric magnify main maximize media member menu merge
message microphone minimize minute mode month more mouse move music mute navigation navigator network new next night no none normal not note notification number off on
only open option order organize orientation original other out outline output overview page pane panel paragraph paste path pause people permission photo pin picture
play playback player playlist plugin podcast pointer popular position post preference preset presentation preview previous print privacy profile project properties property
queue quick quit radio read recent recently record recording redo refresh reload remind reminder remove rename repeat replace reply report reset resize resolution restore
resume review right rotate row rule ruler run save scale scan schedule screen screenshot scroll search section security select selection send sent service session set setting
setup shape share sheet shortcut show shuffle side sidebar sign size slide slideshow small sort sound source space speaker speed spelling split spotlight star start
status stop storage strikethrough style subscribe subtitle summary support switch sync system tab table tag task template text theme this thread thumbnail time timer
title to today toggle tool toolbar top touch track transition translate trash trim turn type underline undo unread up update upgrade upload use user
version vibration video view voice volume wallpaper week widget width wi fi window with word workspace wrap year yes your zoom
bluetooth airdrop airplay disturb hotspot vpn ethernet trackpad screensaver saver siri finder applications downloads pictures movies liked songs song albums artists discover explore
trending recommended followed following channel channels inboxes junk spam snooze snoozed starred important mailbox mailboxes subject cc bcc body untitled blank
smart lists list lists table tables cell cells chart charts pivot formula sum average number numbers currency percent percentage merge unmerge freeze unfreeze gridlines
bibliography footnote footnotes margin margins portrait landscape`.split(/\s+/).filter(Boolean));
const appWord = (word) => [word, word.replace(/s$/, ''), word.replace(/es$/, ''), word.replace(/ies$/, 'y'), word.replace(/(?:ed|ing)$/, ''), word.replace(/(?:ed|ing)$/, 'e')].some((form) => APP_WORDS.has(form));

const tidy = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
/** A control's name fit to keep, or ''. */
function nameOf(label) {
  const name = tidy(label);
  if (name.length < 2 || name.length > APP_MAP_LIMITS.name || name.split(' ').length > APP_MAP_LIMITS.words) return '';
  // Any of it that isn't an app's own word (a figure, an address, a possessive, a name) and all of it may be somebody's.
  const words = name.toLowerCase().replace(/(?:…|\.{3})$/, '').replace(/ & /g, ' ').split(/[ -]/);
  return words.every(appWord) ? name : '';
}

/** A menu command's path fit to keep, or ''. What's under File > Open Recent > and the like is theirs. */
function menuOf(path) {
  const parts = String(path || '').split('>').map(tidy);
  const kept = parts.map((part) => nameOf(part.replace(/(?:…|\.{3})$/, '')));
  if (parts.length < 2 || kept.some((part) => !part)) return '';
  return /\b(?:recent|history|bookmarks?|window|favou?rites?|share|(?:move|copy|add|send) to|services)\b/i.test(kept.join(' > ')) ? '' : kept.join(' > ');
}

/** The app's own controls on a screen, by name; none when which part each is in isn't known. */
function controlsOn(snapshot) {
  const names = new Map();
  const regions = new Map((snapshot?.landmarks || []).filter((mark) => mark?.id !== undefined).map((mark) => [mark.id, mark.region || 'main']));
  if (!regions.size) return names;
  for (const element of snapshot.elements || []) {
    if (!CONTROLS.has(element.role) && !FIELDS.has(element.role)) continue;
    if (!regions.has(element.id) || CONTENT.has(regions.get(element.id))) continue;
    const name = nameOf(element.label);
    if (name) names.set(element.id, name);
  }
  return names;
}

/**
 * @param {object} deps
 * @param {{get:Function, set:Function, remove?:Function}} deps.storage  chrome.storage-shaped
 * @param {() => number} [deps.now]
 */
export function createAppMap({ storage, now = Date.now }) {
  let apps = null;
  let changed = false;
  let writing = Promise.resolve();

  async function load() {
    if (apps) return;
    const { [APP_MAP_KEY]: saved } = await storage.get(APP_MAP_KEY);
    if (apps) return;
    apps = new Map();
    for (const [name, one] of Object.entries(saved?.apps && typeof saved.apps === 'object' ? saved.apps : {})) {
      if (!one || now() - one.at > APP_MAP_LIMITS.unusedDays * DAY_MS) continue;
      // By the rules as they are now: a name kept under older ones is let go of.
      const opens = Object.entries(one.opens || {}).filter(([pressed, shows]) => nameOf(pressed) && Array.isArray(shows)).map(([pressed, shows]) => [pressed, shows.filter((shown) => typeof shown === 'string' && nameOf(shown))]);
      apps.set(name, { at: one.at, menus: Array.isArray(one.menus) ? [...new Set(one.menus.map(menuOf).filter(Boolean))] : [], opens: Object.fromEntries(opens.filter(([, shows]) => shows.length)) });
    }
  }

  const appFor = (name) => {
    const one = apps.get(name) || { at: 0, menus: [], opens: {} };
    apps.delete(name);
    apps.set(name, { ...one, at: now() });
    while (apps.size > APP_MAP_LIMITS.apps) apps.delete(apps.keys().next().value);
    changed = true;
    return apps.get(name);
  };

  return {
    load,

    /**
     * A step that was done and changed the screen: what it showed is remembered.
     * @param {object} action  as it was done
     * @param {object} before  the screen it was chosen from
     * @param {object} after  the one it left
     */
    saw(action, before, after) {
      const name = tidy(before?.app?.name).slice(0, 60);
      if (!apps || !name || browserApp(name) || NOT_THESE.test(name) || before.desktop || before.panel) return;
      if (action.action === 'menu') {
        const path = menuOf(action.path);
        if (!path) return;
        const one = appFor(name);
        one.menus = [path, ...one.menus.filter((other) => other !== path)].slice(0, APP_MAP_LIMITS.each);
        return;
      }
      if (action.action !== 'click' || action.id === undefined || !after || tidy(after.app?.name).slice(0, 60) !== name) return;
      const had = controlsOn(before);
      const pressed = had.get(action.id);
      const element = before.elements.find(({ id }) => id === action.id);
      if (!pressed || FIELDS.has(element?.role)) return;
      const known = new Set(had.values());
      const shows = [...new Set(controlsOn(after).values())].filter((one) => !known.has(one)).slice(0, APP_MAP_LIMITS.shows);
      if (!shows.length) return;
      const one = appFor(name);
      const { [pressed]: _, ...rest } = one.opens;
      one.opens = Object.fromEntries([[pressed, shows], ...Object.entries(rest)].slice(0, APP_MAP_LIMITS.each));
    },

    /**
     * What's remembered of the apps a command is about: those it names, and the one in front. '' when nothing is.
     * @param {string} said
     * @param {string} [front]  the app in front
     */
    told(said, front = '') {
      if (!apps) return '';
      const words = plain(said);
      const lines = [];
      let used = 0;
      const about = [...apps].filter(([name]) => plain(name) === plain(front) || hasWord(words, plain(name)) || plain(name).split(' ').some((part) => part.length > 3 && !['microsoft', 'google', 'adobe', 'apple'].includes(part) && hasWord(words, part)));
      // The ones named before the one that only happens to be in front.
      about.sort(([a], [b]) => (plain(a) === plain(front)) - (plain(b) === plain(front)));
      for (const [name, one] of about.slice(0, 3)) {
        const parts = [
          ...Object.entries(one.opens).map(([pressed, shows]) => `“${pressed}” showed ${shows.join(', ')}`),
          ...(one.menus.length ? [`menus that worked: ${one.menus.slice(0, 8).join('; ')}`] : [])
        ];
        let line = `${name}:`;
        for (const part of parts) if (used + line.length + part.length + 2 <= APP_MAP_LIMITS.chars) line += ` ${part}.`;
        if (line.length > name.length + 1) {
          lines.push(line);
          used += line.length + 1;
        }
      }
      return lines.join('\n');
    },

    /** Written down, if there's anything new: at a task's end, not at each step. */
    save() {
      if (!apps || !changed) return writing;
      changed = false;
      const kept = { apps: Object.fromEntries(apps) };
      writing = writing.catch(() => undefined).then(() => storage.set({ [APP_MAP_KEY]: kept }));
      return writing;
    },

    /** How many apps he knows his way round, once it's loaded. */
    get size() {
      return apps?.size || 0;
    },

    async clear() {
      await load();
      apps.clear();
      changed = true;
      return this.save();
    }
  };
}
