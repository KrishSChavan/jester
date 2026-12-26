/**
 * His own browser for the web, with no window: Obscura (github.com/h4ckf0r0day/obscura, Apache-2.0), one program that
 * fetches a page, runs its scripts and gives back its words. The user, 2026-12-25: "… so
 * that Jester can search the internet fully". What's searched with it is web-search.js's; this only fetches it once
 * (a release named here, checked against its sha256), and runs it, a page at a time, each in a program of its own.
 *
 * A page is someone else's program, so each run is held in:
 * - only http and https addresses are ever given to it (asked for one straight out, it would open a file: address);
 * - it refuses addresses on this computer and its network itself, and nothing of ours is passed that turns that off:
 *   it gets none of Jester's environment, where his keys and settings are, and a home folder of its own, empty;
 * - it's stopped, with anything it began, at its time limit, and what it says is cut off past `most`.
 * It says it's a browser, and no more than that: its "stealth" build, which disguises it, isn't the one used, and a
 * page that asks for proof of a person is taken as a no (bing.js walled).
 */
import { execFile, spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { download } from './speech/model-fetch.js';

export const OBSCURA_VERSION = '0.2.9';
const RELEASES = 'https://github.com/h4ckf0r0day/obscura/releases/download';
/** The release for each computer, as its SHA256SUMS has them. */
export const OBSCURA_FILES = Object.freeze({
  'darwin-arm64': { file: 'obscura-aarch64-macos.tar.gz', size: 68043151, sha256: '4b3dbc9326c935954c6e7f7f119d5e0919b7e9c8647e713f415b87bd036813ca' },
  'darwin-x64': { file: 'obscura-x86_64-macos.tar.gz', size: 70265972, sha256: '0d5a69b6a6cdecb3632df354962fe539f51640b8e0b8f79476a9134ceab817ef' },
  'linux-arm64': { file: 'obscura-aarch64-linux.tar.gz', size: 70372192, sha256: 'ef709abd0ebe8f1c777c8bf6b143420a9469a4982e3426f3eb626adcf029a527' },
  'linux-x64': { file: 'obscura-x86_64-linux.tar.gz', size: 72493499, sha256: 'c96b3997f6a9993b113d3f680d4c0799583dace51bc6329803b34d9ec9c71b25' },
  'win32-x64': { file: 'obscura-x86_64-windows.zip', size: 72908826, sha256: '3f0b770e5eee4aa2f3de8c0fff871cab47f5ec3c315312f7659b420acc9554e9' }
});
/** How long before a fetch that failed is tried again by itself; the last is kept to. */
const RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000, 60 * 60_000];
/** Pages at once: a question reads a few together, and this computer (or a small server) has other work. */
const MOST_AT_ONCE = 5;
/** A page's words as read here: what the page reader gives (scraping/worker.py), no more. */
const PAGE_CHARS = 60_000;
const PAGE_LINKS = 80;

const failure = (code, detail) => ({ ok: false, code, detail });

/** The page's title, address, words and links, as its reader sees them once its scripts have run. */
const READ = `JSON.stringify({title:document.title||'',url:location.href,text:String((document.body&&document.body.innerText)||'').slice(0,${PAGE_CHARS}),links:Array.from(document.querySelectorAll('a[href]')).slice(0,600).map(function(a){return{url:a.href,text:String(a.textContent||'').replace(/\\s+/g,' ').trim().slice(0,160)}}).filter(function(l){return /^https?:/.test(l.url)&&l.text}).slice(0,${PAGE_LINKS})})`;

/** A page with fewer characters than this has nothing on it to read. */
const THIN = 140;

/**
 * A title that says the page isn't there, by a whole piece of it ("Page not found · GitHub"): the program doesn't say
 * what the site answered (0.2.9), and such a page has words enough, all of them its menu's. Not "404 Media", a paper.
 */
const GONE = /^(?:(?:http |error )*404(?: error)?|(?:(?:http |error )*404 )?(?:not found|(?:the |this |that )?(?:page|file|site) (?:(?:was |is )?not found|(?:can[’']?t|cannot|could not|couldn[’']t) be found|(?:does not|doesn[’']t) exist)))$/i;
const gone = (title) => title.slice(0, 300).split(/[-–—|:·•()!.,]/).some((piece) => GONE.test(piece.trim()));

/** An address it may be given: http or https, with no name or password in it. */
export function webAddress(value) {
  try {
    const url = new URL(String(value));
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

const linksOf = (links) => (Array.isArray(links) ? links : []).slice(0, PAGE_LINKS).map((link) => ({ url: webAddress(link?.url), text: typeof link?.text === 'string' ? link.text.slice(0, 160) : '' })).filter((link) => link.url && link.text);

/** What READ gave of a page, checked. `thin`: hardly a word on it yet, which more time may put right. */
function pageOf(came) {
  if (!came.ok) return { page: came };
  let said;
  try {
    said = JSON.parse(came.body);
  } catch {
    return { page: failure('unreadable', 'The page couldn’t be read.') };
  }
  // The page's own scripts ran before this was asked, and can put anything in it: held to its shape and size again.
  const text = String(said?.text || '').slice(0, PAGE_CHARS).replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const url = webAddress(said?.url);
  if (!url) return { page: failure('unreadable', 'The page couldn’t be read.') };
  const title = String(said.title || '');
  const walled = /^(?:just a moment|verify(?:ing)? (?:to continue|you)|access denied|are you a robot|attention required)/i.test(title) || /enable javascript and cookies|checking your browser|verify you are (?:a )?human/i.test(text.slice(0, 1500));
  if (!walled && gone(title)) return { page: { ...failure('http_error', 'That page isn’t there.'), url } };
  if (walled || text.length < THIN) return { thin: !walled, page: { ...failure('needs_browser', 'The page didn’t show its words to a reader in the background.'), url } };
  return { page: { ok: true, url, title: title.slice(0, 300), text, links: linksOf(said.links), fetchedAt: new Date().toISOString(), mode: 'obscura', status: 200 } };
}

function unpack(archive, into) {
  // macOS's and Windows' tar read a .zip too; Linux's tells gzip by itself.
  const tar = process.platform === 'win32' && process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
  return new Promise((resolve, reject) => {
    execFile(tar, ['-xf', archive, '-C', into], { windowsHide: true, maxBuffer: 1024 * 1024 }, (err, _out, stderr) => (err
      ? reject(new Error(`Couldn’t unpack it: ${String(stderr || err.message).trim().split('\n').pop().slice(0, 200)}`)) : resolve()));
  });
}

/**
 * @param {object} deps
 * @param {string} deps.dir  where it's kept, a folder for each release
 * @param {string} [deps.program]  another program to run in its place, never fetched (tests: JESTER_OBSCURA)
 * @param {boolean} [deps.fetches]  whether it may be fetched
 * @param {Record<string, {file:string, size:number, sha256:string}>} [deps.files]  the releases (tests: ones made up)
 */
export function createObscura({ dir, program = '', fetches = true, platform = process.platform, arch = process.arch, fetchImpl = globalThis.fetch, spawn = nodeSpawn, unpackImpl = unpack,
  onChange = () => undefined, log = () => undefined, retryMs = RETRY_MS, files = OBSCURA_FILES } = {}) {
  const release = files[`${platform}-${arch}`] || null;
  const home = path.join(dir, OBSCURA_VERSION);
  const own = path.join(home, platform === 'win32' ? 'obscura.exe' : 'obscura');
  const binary = program || own;
  const active = new Set();
  /** Places taken, one handed on to the next in `waiting` as it's left: counted before anything's begun, so a few asked for together aren't all let in. */
  let taken = 0;
  const waiting = [];
  let closed = false;
  let there = fs.existsSync(binary);
  let fetching = null;
  let got = 0;
  let error = '';
  let tries = 0;
  let again = null;
  const stopping = new AbortController();

  /** Only its own older releases go (0.2.8's folder, or half its download): never anything else that's in there. */
  function dropOlder() {
    for (const name of fs.readdirSync(dir)) {
      const version = /^(?:(\d+\.\d+\.\d+)(?:\.staging)?|obscura-(\d+\.\d+\.\d+)-[\w-]+\.(?:tar\.gz|zip)(?:\.part)?)$/.exec(name);
      if (!version || (version[1] || version[2]) === OBSCURA_VERSION) continue;
      try {
        fs.rmSync(path.join(dir, name), { recursive: true, force: true });
      } catch (err) {
        // Still in use, say: the new one's here all the same.
        log(`obscura: ${name} couldn’t be removed:`, err.message);
      }
    }
  }

  async function bring() {
    const staging = `${home}.staging`;
    const archive = path.join(dir, release.file.replace(/^obscura-/, `obscura-${OBSCURA_VERSION}-`));
    fs.mkdirSync(dir, { recursive: true });
    await download(`${RELEASES}/v${OBSCURA_VERSION}/${release.file}`, archive, { fetchImpl, signal: stopping.signal, size: release.size, sha256: release.sha256, onBytes: (bytes) => {
      const was = Math.floor((got / release.size) * 20);
      got = bytes;
      if (Math.floor((bytes / release.size) * 20) !== was) onChange();
    } });
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    await unpackImpl(archive, staging);
    const inside = path.join(staging, path.basename(own));
    if (!fs.existsSync(inside)) throw new Error('The download didn’t hold what it should.');
    if (platform !== 'win32') fs.chmodSync(inside, 0o755);
    fs.rmSync(home, { recursive: true, force: true });
    fs.renameSync(staging, home);
    fs.rmSync(archive, { force: true });
    dropOlder();
  }

  /** It's here, or it's fetched: once, tried again by itself when the network was away. */
  function ensure() {
    if (there || fetching || closed || program || !fetches) return fetching || Promise.resolve(there);
    if (!release) {
      error = 'There’s no Obscura for this kind of computer.';
      return Promise.resolve(false);
    }
    clearTimeout(again);
    error = '';
    log(`obscura: fetching ${OBSCURA_VERSION} (${Math.round(release.size / 1e6)} MB)`);
    fetching = bring().then(() => {
      there = true;
      tries = 0;
      log('obscura: ready');
      return true;
    }, (err) => {
      if (closed) return false;
      error = /fetch failed|network|ENOTFOUND|ECONN/i.test(`${err?.message} ${err?.cause?.code}`) ? 'No connection to download it over.' : String(err?.message || err).slice(0, 200);
      const wait = retryMs[Math.min(tries, retryMs.length - 1)];
      tries += 1;
      log(`obscura: couldn’t be fetched (${error}); trying again in ${Math.round(wait / 1000)} s`);
      again = setTimeout(() => void ensure(), wait);
      again.unref?.();
      return false;
    }).finally(() => {
      fetching = null;
      got = 0;
      onChange();
    });
    onChange();
    return fetching;
  }

  function stop(child) {
    // On its own process group (detached), so what it began goes too.
    if (platform !== 'win32' && Number.isInteger(child.pid)) {
      try {
        process.kill(-child.pid, 'SIGKILL');
        return;
      } catch {}
    }
    try {
      child.kill('SIGKILL');
    } catch {}
  }

  /** One of the few places to run in, or false if it was given up on first. */
  function place(signal) {
    if (taken < MOST_AT_ONCE) {
      taken += 1;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const next = () => {
        signal?.removeEventListener('abort', leave);
        resolve(true);
      };
      const leave = () => {
        waiting.splice(waiting.indexOf(next), 1);
        resolve(false);
      };
      waiting.push(next);
      signal?.addEventListener('abort', leave, { once: true });
    });
  }

  function leavePlace() {
    const next = waiting.shift();
    if (next) next();
    else taken -= 1;
  }

  async function run(address, args, options) {
    if (!there) return failure('setup_required', 'His browser for searching isn’t here yet.');
    if (options.signal?.aborted || !(await place(options.signal))) return failure('aborted', 'It was stopped.');
    try {
      // Stopped just as its turn came: the place goes on to the next all the same.
      return closed || options.signal?.aborted ? failure('aborted', 'It was stopped.') : await runIn(address, args, options);
    } finally {
      leavePlace();
    }
  }

  function runIn(address, args, { timeoutMs, most, signal }) {
    return new Promise((resolve) => {
      const seconds = String(Math.max(1, Math.ceil(timeoutMs / 1000)));
      const nest = path.join(dir, 'home');
      let child;
      const job = { stop: () => finish(failure('aborted', 'It was stopped.'), true) };
      active.add(job);
      let done = false;
      let timer = null;
      let bytes = 0;
      const chunks = [];
      const onAbort = () => job.stop();
      function finish(result, kill = false) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        active.delete(job);
        if (kill && child) stop(child);
        resolve(result);
      }
      try {
        fs.mkdirSync(nest, { recursive: true });
        child = spawn(binary, ['fetch', address, '--timeout', seconds, ...args], { cwd: nest, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, shell: false, detached: platform !== 'win32',
          // None of his own: only what a program needs to start.
          env: { HOME: nest, USERPROFILE: nest, TMPDIR: nest, TEMP: nest, TMP: nest, PATH: platform === 'win32' ? '' : '/usr/bin:/bin', LANG: 'en_US.UTF-8', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) } });
      } catch {
        return finish(failure('worker_failed', 'It couldn’t be started.'));
      }
      child.on('error', (err) => {
        // Gone from the disk (moved, deleted): fetched again.
        if (err.code === 'ENOENT' && !program) {
          there = false;
          void ensure();
        }
        finish(failure('worker_failed', 'It couldn’t be started.'));
      });
      child.stdout.on('data', (chunk) => {
        if (done) return;
        bytes += chunk.length;
        if (bytes > most) return finish(failure('too_large', 'The page was too long.'), true);
        chunks.push(chunk);
      });
      child.on('close', (code) => finish(code === 0 && bytes ? { ok: true, body: Buffer.concat(chunks).toString('utf8') } : failure('unreadable', 'The page couldn’t be opened.')));
      timer = setTimeout(() => finish(failure('timeout', 'The page took too long.'), true), timeoutMs + 500);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }

  return {
    ensure,
    /** It can be used now. */
    ready: () => there && !closed,
    /** For Settings: here, on its way, or why not. */
    state: () => ({ ready: there, fetching: !!fetching, share: fetching && release ? Math.min(1, got / release.size) : 0, error, version: OBSCURA_VERSION }),
    /**
     * A page exactly as its site sends it, none of its scripts run: what a search page's results are read from.
     * @returns {Promise<{ok:true, body:string}|{ok:false, code:string, detail:string}>}
     */
    raw(url, { signal, timeoutMs = 9000, most = 6 * 1024 * 1024 } = {}) {
      const address = webAddress(url);
      return address ? run(address, ['--dump', 'original'], { timeoutMs, most, signal }) : Promise.resolve(failure('invalid_url', 'That isn’t a web page’s address.'));
    },
    /**
     * A page read once its scripts have run, in the shape the page reader gives (scraping/worker.py's scrape). `settle`:
     * the seconds its scripts are given once the page itself is here. Waiting for everything a page loads, as it does
     * left to itself, took 5 to 11 seconds of a big site (2026-12-25), nearly all of it advertising: a second after the
     * page was here, ESPN's scoreboard had every game. A page with hardly a word on it by then is waited for in full.
     */
    async read(url, { signal, timeoutMs = 15_000, settle = 1 } = {}) {
      const address = webAddress(url);
      if (!address) return failure('invalid_url', 'That isn’t a web page’s address.');
      const by = Date.now() + timeoutMs;
      const quick = pageOf(await run(address, ['--wait-until', 'domcontentloaded', '--wait', String(settle), '--eval', READ], { timeoutMs, most: 2 * 1024 * 1024, signal }));
      const left = by - Date.now();
      if (!quick.thin || left < 2000 || signal?.aborted) return quick.page;
      return pageOf(await run(address, ['--eval', READ], { timeoutMs: left, most: 2 * 1024 * 1024, signal })).page;
    },
    close() {
      closed = true;
      clearTimeout(again);
      stopping.abort();
      for (const job of [...active]) job.stop();
    }
  };
}
