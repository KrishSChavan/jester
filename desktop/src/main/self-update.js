/**
 * Jester bringing his own copy up to date, on his server and on a Mac that runs him from a checkout (the user,
 * 2026-12-17: a piece that's behind is updated on its own, at a calm moment, and they're told after). Before, every
 * update was by hand, and "Mac restart pending" or "server update refused" left the pieces out of step for days.
 *
 * Now and then (and soon after a linked piece says it's on something newer: build-stamp.js), origin's main is
 * fetched. If it has commits this copy hasn't:
 *
 *   - only ever a fast-forward. Changes not committed, commits of this copy's own that origin hasn't, or a branch
 *     other than main: nothing's touched, and the user is told once (for that commit) why not;
 *   - at a calm moment only (`busy` says why not: a task running or asking, him talking or listening to a turn, the
 *     acting lock held), and with nobody having touched anything, or talked to him, for a few minutes
 *     (`idleSeconds`, `activeAt`):
 *       git merge --ff-only <the commit>;
 *       when package-lock.json changed, npm ci into a folder of its own beside desktop/node_modules (on the server,
 *       Electron's sandbox helper is then made root's, as setup.sh does: that needs sudo without a password, asked
 *       first), swapped in only once it's whole: the packages he's running never go missing while it installs, and a
 *       failure puts the old ones back without the network;
 *       the driver built again (scripts/build-driver.mjs, what `npm run driver` runs) when its sources changed and
 *       cargo is there;
 *       and his Mac helpers (HELPERS) built again, each when its own source or build script changed. Until 2026-12-24
 *       only the driver was: an update that changed one of these left him on the old one until `npm run app`. He works
 *       without any of them (each has its fallback), so one that can't be built keeps the one he had, is said, and
 *       never stops the update;
 *   - then he starts again (`restart`: on the server systemd starts him again; on the Mac, as his menu's Restart does)
 *     as soon as nothing's going on (`busy`, and a short quiet): new files under the old Jester are worse than a
 *     restart, so it doesn't wait for minutes more. Once he's back he says what he did.
 *
 * The server, once a Mac of theirs comes back on something newer, doesn't wait for the minutes of quiet (`soon`): only
 * for nothing going on, and nobody having said or typed anything to him for a few seconds. On 2026-12-24 the Mac was
 * restarted for a fix and the server, which does his talking, stayed on the old version all through the user trying it
 * out: they were at the keyboard, and people were talking in the room, so three quiet minutes never came. What they saw
 * was the old talk, and the old slowness.
 *
 * An update that changes how two pieces talk (a link's number in build-stamp.js) can be held back (`linkHold`): the
 * server doesn't take one its Mac isn't on yet. The Mac goes first, and the server follows.
 *
 * A step that fails puts the files back as they were (git reset --keep, and the old packages swapped back), leaves
 * the running Jester as it is, and says so. Everything done is logged, and kept in `file` (its last few) so it's told
 * after the restart, a commit that failed isn't tried again for half a day (restarts included), and a "couldn't" is
 * told once, not every few hours.
 *
 * A downloaded (packaged) Jester has no git: when a linked piece is newer, the user's told where the new one is.
 *
 * No Electron here: tests run it in plain Node, on temporary git repositories, with npm and cargo faked.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanBuild, isNewer, RELEASES_URL, stampWords } from './build-stamp.js';

/** How often origin is looked at, with nothing to say it should be sooner. */
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** The first look, once he's settled after starting. */
export const FIRST_CHECK_MS = 3 * 60 * 1000;
/** How often a calm moment is looked for while an update waits for one. */
export const POLL_MS = 60 * 1000;
/** Nobody's touched anything for this long: part of a calm moment. */
export const IDLE_MIN_S = 3 * 60;
/** With the new files in, he starts again once nothing's going on and nobody's touched anything for this long. */
export const RESTART_IDLE_S = 20;
/** A linked piece on something newer brings a look forward, but not more often than this. */
const PEER_CHECK_MS = 10 * 60 * 1000;
/** Following a Mac that's ahead: how often the moment is looked for. */
const SOON_POLL_MS = 5 * 1000;
/** An update that failed isn't tried again for the same commit before this. */
const RETRY_FAILED_MS = 12 * 60 * 60 * 1000;
/** Asked to start again, how long he looks for a new version first. */
const QUICK_LOOK_MS = 12_000;
const KEEP_HISTORY = 40;
const KEEP_TOLD = 100;

const LOCK_FILE = 'desktop/package-lock.json';
const DRIVER_DIR = 'desktop/native/jester-driver/';
/**
 * His Mac helpers, built by swiftc or clang on the Mac they're for: where each comes from, what it's built by and
 * into, and what it does for him, in his words for when it couldn't be.
 */
export const HELPERS = Object.freeze([
  { name: 'ducker', dir: 'desktop/native/jester-ducker/', script: 'build-ducker.mjs', out: 'build/jester-ducker', does: 'turns other apps’ sound down' },
  { name: 'location', dir: 'desktop/native/jester-location/', script: 'build-location.mjs', out: 'build/jester-location.node', does: 'asks where this Mac is' },
  { name: 'messages', dir: 'desktop/native/jester-messages/', script: 'build-messages.mjs', out: 'build/jester-messages.node', does: 'reads names from Contacts' },
  { name: 'eyes', dir: 'desktop/native/jester-eyes/', script: 'build-eyes.mjs', out: 'build/jester-eyes', does: 'watches the screen while I work' },
  { name: 'glow', dir: 'desktop/native/jester-glow/', script: 'build-glow.mjs', out: 'build/jester-glow', does: 'draws the border round the screen while I work' }
]);
/** Swift, for two kinds of processor: about ten seconds each on an M-series Mac. */
const HELPER_BUILD_MS = 5 * 60_000;
/** Helpers never built here are built this long after a start, once he's settled. */
const MISSING_HELPERS_MS = 45_000;
const STAMP_SOURCE = 'desktop/src/main/build-stamp.js';
/** Where new packages are installed (in desktop/), and where the old ones wait until he's started again. */
export const STAGE_DIR = '.update-packages';
export const ASIDE_DIR = 'node_modules.before-update';

/** Each link's number, from build-stamp.js's text (LINKS): {cloud: 1, ...}; {} when it can't be read. */
export function linksIn(text) {
  const block = /LINKS\s*=\s*Object\.freeze\(\{([^}]*)\}\)/.exec(String(text || ''))?.[1] || '';
  return Object.fromEntries([...block.matchAll(/(\w+)\s*:\s*(\d+)/g)].map((match) => [match[1], Number(match[2])]));
}

/** A command run, never through a shell: {code, stdout, stderr}. */
export function runCommand(cmd, args, { cwd, env, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, env, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || err?.message || '') });
    });
  });
}

const executable = (file) => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/**
 * Where node and npm are, and cargo: started from Finder, his PATH is the system's bare one, which has neither
 * (the user's node is nvm's, their cargo rustup's in ~/.cargo/bin).
 * @returns {{node:string|null, cargo:string|null}}  node: the folder holding node and npm
 */
export function findTools({ env = process.env, home = os.homedir() } = {}) {
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean);
  dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  try {
    const nvm = path.join(home, '.nvm', 'versions', 'node');
    const versions = fs.readdirSync(nvm).filter((name) => /^v\d+/.test(name)).sort((a, b) => {
      const pa = a.slice(1).split('.').map(Number);
      const pb = b.slice(1).split('.').map(Number);
      return pb[0] - pa[0] || pb[1] - pa[1] || pb[2] - pa[2];
    });
    for (const version of versions) dirs.push(path.join(nvm, version, 'bin'));
  } catch {
    /* no nvm */
  }
  const node = dirs.find((dir) => executable(path.join(dir, 'node')) && executable(path.join(dir, 'npm'))) || null;
  const cargo = [env.CARGO, ...dirs.map((dir) => path.join(dir, 'cargo')), path.join(home, '.cargo', 'bin', 'cargo')].filter(Boolean).find(executable) || null;
  return { node, cargo };
}

/** "a", "a and b", "a, b and c". */
const listOf = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/** The end of what a command said, for the log: a few lines, never a wall. */
const tail = (text, lines = 6) => String(text || '').trim().split('\n').slice(-lines).join(' | ').slice(0, 600);

/**
 * @param {object} deps
 * @param {string} deps.root  the repository (the checkout he runs from)
 * @param {'mac'|'server'} [deps.role]
 * @param {{commit:string, time:number, packaged?:boolean}} deps.stamp  his own (build-stamp.js)
 * @param {() => string} [deps.busy]  why it isn't a calm moment ('' when it is)
 * @param {() => number} [deps.idleSeconds]  how long since anyone touched anything
 * @param {() => number} [deps.activeAt]  when someone last talked to him or he last spoke (ms; 0: not yet): a
 *   conversation by voice touches nothing, and is as much someone using him
 * @param {() => number} [deps.usedAt]  when he himself was last used, by voice or on a page of his (ms): what counts
 *   while the server follows a Mac that's ahead, when keys on the Mac and talk in the room don't
 * @param {(links:string[], to:{to:string, toTime:number}) => string} [deps.linkHold]  an update that changes these
 *   links' numbers: why not to take it yet, in words for the user ('' to take it)
 * @param {() => void} deps.restart  start him again on the new files
 * @param {(text:string) => void} [deps.tell]  to the user, in plain words
 * @param {string|null} [deps.file]  what was done, kept (JSON)
 * @param {typeof runCommand} [deps.run]
 * @param {() => {node:string|null, cargo:string|null}} [deps.tools]
 */
export function createSelfUpdate({
  root,
  role = 'mac',
  stamp,
  busy = () => '',
  idleSeconds = () => Infinity,
  activeAt = () => 0,
  usedAt = activeAt,
  linkHold = () => '',
  restart,
  tell = () => undefined,
  log = () => undefined,
  file = null,
  run = runCommand,
  tools = () => findTools(),
  platform = process.platform,
  execPath = process.execPath,
  env = process.env,
  now = Date.now,
  branch = 'main',
  remote = 'origin',
  idleMinS = IDLE_MIN_S,
  restartIdleS = RESTART_IDLE_S,
  checkEveryMs = CHECK_EVERY_MS,
  firstCheckMs = FIRST_CHECK_MS,
  pollMs = POLL_MS,
  soonPollMs = SOON_POLL_MS
}) {
  const desktop = path.join(root, 'desktop');
  const place = role === 'server' ? 'the server' : 'this Mac';
  let kept = { history: [], told: {} };
  if (file) {
    try {
      const read = JSON.parse(fs.readFileSync(file, 'utf8'));
      kept = { history: Array.isArray(read.history) ? read.history : [], told: read.told && typeof read.told === 'object' ? read.told : {} };
    } catch {
      /* the first time */
    }
  }
  /** Waiting for a calm moment: {from, to, toTime, lock, driver, helpers}, or the restart once it's done ({restart:true}). */
  let pending = null;
  let restartWaiting = false;
  let working = false;
  /** An update's going in right now (working is also only looking for one). */
  let applying = false;
  let lastCheck = 0;
  /** Following a Mac that's ahead: no waiting for minutes of quiet. The commit it was on, and the timer looking for the moment. */
  let soon = false;
  let peerOn = '';
  let soonTimer = null;
  /** The look being had, or null. */
  let looking = null;
  /** Commits whose update failed, and when: kept in the history, so a restart doesn't try the same one straight away. */
  const failed = new Map();
  for (const entry of kept.history) if (entry?.outcome === 'failed' && typeof entry.to === 'string' && Number.isFinite(entry.at)) failed.set(entry.to, Math.max(failed.get(entry.to) || 0, entry.at));
  const timers = [];

  function save() {
    if (!file) return;
    kept.history = kept.history.slice(-KEEP_HISTORY);
    const told = Object.entries(kept.told).sort((a, b) => b[1] - a[1]).slice(0, KEEP_TOLD);
    kept.told = Object.fromEntries(told);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(kept, null, 2)}\n`);
    } catch (err) {
      log('update: what was done couldn’t be kept:', err.message);
    }
  }

  function record(entry) {
    kept.history.push({ at: now(), ...entry });
    save();
  }

  /** Told once for each reason and commit, ever: a dirty checkout isn't news every six hours. */
  function tellOnce(key, text) {
    if (kept.told[key]) return false;
    kept.told[key] = now();
    save();
    tell(text);
    return true;
  }

  const git = (args, timeoutMs = 30_000) => run('git', ['-C', root, ...args], { cwd: root, env: { ...env, GIT_TERMINAL_PROMPT: '0' }, timeoutMs });
  const gitOut = async (args, timeoutMs) => {
    const done = await git(args, timeoutMs);
    if (done.code !== 0) throw new Error(`git ${args[0]} failed: ${tail(done.stderr, 2) || `exit ${done.code}`}`);
    return done.stdout.trim();
  };
  const words = (commit, time) => stampWords({ commit, time });

  /**
   * How long since anyone touched anything or talked to him (s). Following a Mac that's ahead, only since they said or
   * typed something to him: their keys on that Mac, and talk in the room, are nothing his starting again gets in the way of.
   */
  function quietFor() {
    let idle = soon ? Infinity : Number(idleSeconds());
    let talked = 0;
    try {
      talked = Number(soon ? usedAt() : activeAt()) || 0;
    } catch {
      talked = 0;
    }
    if (talked > 0) idle = Math.min(idle, Math.max(0, (now() - talked) / 1000));
    return idle;
  }

  /** Why now isn't the moment ('' when it is): `minS`, how long it's to have been quiet. */
  function notCalm(minS = soon ? restartIdleS : idleMinS) {
    let why = '';
    try {
      why = String(busy() || '');
    } catch (err) {
      why = `couldn’t tell (${err.message})`;
    }
    if (why) return why;
    const idle = quietFor();
    if (!(idle >= minS)) return `in use (idle ${Math.round(idle || 0)} s)`;
    return '';
  }

  /**
   * Looks at origin: {state, why?}. state: current | pending | held (told why not) | failed (the look itself) |
   * packaged | busy (already at it).
   */
  function check(options) {
    if (looking) return Promise.resolve({ state: 'busy' });
    const look = lookAt(options).finally(() => {
      if (looking === look) looking = null;
    });
    looking = look;
    return look;
  }
  async function lookAt({ reason = 'now and then' } = {}) {
    if (stamp?.packaged) return { state: 'packaged' };
    if (working) return { state: 'busy' };
    if (restartWaiting) return { state: 'pending', why: 'updated; starting again at a calm moment' };
    working = true;
    lastCheck = now();
    try {
      const head = await gitOut(['rev-parse', 'HEAD']);
      const on = await gitOut(['rev-parse', '--abbrev-ref', 'HEAD']);
      const fetched = await git(['fetch', '-q', remote, branch], 120_000);
      if (fetched.code !== 0) {
        log(`update: couldn’t look at ${remote}/${branch} (${reason}):`, tail(fetched.stderr, 2));
        return { state: 'failed', why: 'fetch' };
      }
      const to = await gitOut(['rev-parse', '--verify', `refs/remotes/${remote}/${branch}`]);
      if (to === head) {
        pending = null;
        log(`update: ${place} is up to date (${head.slice(0, 7)})`);
        return { state: 'current' };
      }
      const toTime = Number(await gitOut(['log', '-1', '--format=%ct', to])) * 1000 || 0;
      const newer = words(to, toTime);
      const ahead = Number(await gitOut(['rev-list', '--count', `${to}..HEAD`]));
      const behind = Number(await gitOut(['rev-list', '--count', `HEAD..${to}`]));
      if (!behind) {
        log(`update: ${place} has ${ahead} commit(s) ${remote} hasn’t, and none to take`);
        return { state: 'current' };
      }
      const held = (why, text) => {
        pending = null;
        log(`update: ${newer} is there, ${behind} commit(s) on; not taken: ${why}`);
        record({ outcome: 'held', to, why });
        tellOnce(`${why}:${to}`, text);
        return { state: 'held', why };
      };
      if (on !== branch) return held('branch', `There’s a newer Jester (${newer}), but my copy on ${place} is on the branch “${on}”, not ${branch}, so I left it as it is.`);
      if (ahead > 0) return held('local-commits', `There’s a newer Jester (${newer}), but my copy on ${place} has commits of its own that aren’t on GitHub, so I left it as it is. Push or move them, and I’ll update myself at a quiet moment.`);
      const dirty = await gitOut(['status', '--porcelain', '--untracked-files=no']);
      if (dirty) return held('uncommitted', `There’s a newer Jester (${newer}), but my copy on ${place} has changes that aren’t committed, so I left it as it is. Commit them or put them aside, and I’ll update myself at a quiet moment.`);
      if ((failed.get(to) || 0) > now() - RETRY_FAILED_MS) return { state: 'held', why: 'failed before' };
      const changed = (await gitOut(['diff', '--name-only', head, to])).split('\n').filter(Boolean);
      if (changed.includes(STAMP_SOURCE)) {
        // How two pieces talk changes with it: taken only when what it's linked to can follow (linkHold).
        const before = linksIn((await git(['show', `${head}:${STAMP_SOURCE}`])).stdout);
        const after = linksIn((await git(['show', `${to}:${STAMP_SOURCE}`])).stdout);
        const links = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => before[name] !== after[name]);
        let why = '';
        try {
          why = links.length ? String(linkHold(links, { to, toTime }) || '') : '';
        } catch (err) {
          log('update: couldn’t tell whether a changed link can be taken:', err.message);
        }
        if (why) return held('link', why);
      }
      pending = { from: head, to, toTime, lock: changed.includes(LOCK_FILE), driver: changed.some((name) => name.startsWith(DRIVER_DIR)), helpers: helpersIn(changed), files: changed.length };
      log(`update: ${newer} is there, ${behind} commit(s) on (${changed.length} files${pending.lock ? ', packages changed' : ''}${pending.driver ? ', the driver changed' : ''}${pending.helpers.length ? `, helpers changed: ${pending.helpers.map((helper) => helper.name).join(', ')}` : ''}); taken at a calm moment`);
      return { state: 'pending' };
    } catch (err) {
      log('update: couldn’t look for one:', err.message);
      return { state: 'failed', why: err.message };
    } finally {
      working = false;
    }
  }

  /** npm, with node's folder first on the PATH (npm's own scripts run node). */
  const npmEnv = (nodeDir) => {
    const next = { ...env, PATH: `${nodeDir}${path.delimiter}${env.PATH || ''}` };
    delete next.ELECTRON_RUN_AS_NODE;
    return next;
  };

  /**
   * The new packages, installed beside the ones he's running (STAGE_DIR) and swapped in once whole: the old ones wait
   * in ASIDE_DIR until he's started again. Returns how to put the old ones back.
   */
  async function npmCi(nodeDir, steps) {
    const stage = path.join(desktop, STAGE_DIR);
    const live = path.join(desktop, 'node_modules');
    const aside = path.join(desktop, ASIDE_DIR);
    await fs.promises.rm(stage, { recursive: true, force: true });
    await fs.promises.mkdir(stage, { recursive: true });
    for (const name of ['package.json', 'package-lock.json', '.npmrc']) {
      if (fs.existsSync(path.join(desktop, name))) await fs.promises.copyFile(path.join(desktop, name), path.join(stage, name));
    }
    const cleanStage = () => fs.promises.rm(stage, { recursive: true, force: true }).catch(() => undefined);
    try {
      const done = await run(path.join(nodeDir, 'npm'), ['ci', '--no-audit', '--no-fund'], { cwd: stage, env: npmEnv(nodeDir), timeoutMs: 20 * 60_000 });
      steps.push(`npm ci${done.code ? ' failed' : ''}`);
      if (done.code !== 0) throw Object.assign(new Error(tail(done.stderr) || `exit ${done.code}`), { step: 'npm ci' });
      const made = path.join(stage, 'node_modules');
      if (!fs.existsSync(made)) throw Object.assign(new Error('npm ci left no packages'), { step: 'npm ci' });
      if (role === 'server') {
        // As setup.sh: Electron's own download can be left undone, and its sandbox helper must be root's and setuid.
        const electron = path.join(made, 'electron');
        if (!executable(path.join(electron, 'dist', 'electron'))) {
          const fetched = await run(path.join(nodeDir, 'node'), [path.join(electron, 'install.js')], { cwd: stage, env: npmEnv(nodeDir), timeoutMs: 10 * 60_000 });
          if (fetched.code !== 0) throw Object.assign(new Error(tail(fetched.stderr) || `exit ${fetched.code}`), { step: 'Electron’s download' });
        }
        const sandbox = path.join(electron, 'dist', 'chrome-sandbox');
        for (const args of [['-n', 'chown', 'root:root', sandbox], ['-n', 'chmod', '4755', sandbox]]) {
          const done2 = await run('sudo', args, { cwd: stage, env, timeoutMs: 30_000 });
          if (done2.code !== 0) throw Object.assign(new Error(tail(done2.stderr) || `exit ${done2.code}`), { step: 'Electron’s sandbox helper' });
        }
        steps.push('sandbox helper made root’s');
      }
      // Swapped: two renames, a moment, where npm ci in place left none for minutes.
      await fs.promises.rm(aside, { recursive: true, force: true });
      const had = fs.existsSync(live);
      if (had) await fs.promises.rename(live, aside);
      try {
        await fs.promises.rename(made, live);
      } catch (err) {
        if (had) await fs.promises.rename(aside, live).catch(() => undefined);
        throw Object.assign(err, { step: 'putting the new packages in place' });
      }
      return async () => {
        await fs.promises.rm(live, { recursive: true, force: true });
        if (had) await fs.promises.rename(aside, live);
      };
    } finally {
      await cleanStage();
    }
  }

  /** The helpers whose source or build script is among these files. */
  function helpersIn(changed) {
    return HELPERS.filter((helper) => changed.some((name) => name.startsWith(helper.dir) || name === `desktop/scripts/${helper.script}`));
  }

  /**
   * These helpers built, on a Mac with the command line tools. Never throws, and never undoes anything: a build that
   * fails leaves the helper there was (each script swaps its own in whole). `again`: their stamp goes first, so one
   * whose build script alone changed is built too.
   */
  async function buildHelpers(helpers, { steps = [], notes = [], again = false } = {}) {
    if (platform !== 'darwin') return;
    try {
      // xcrun on a Mac without the tools puts up macOS's own window offering them: not at a quiet moment by itself.
      const tooled = await run('xcode-select', ['-p'], { cwd: desktop, env, timeoutMs: 15_000 });
      for (const helper of helpers) {
        if (!fs.existsSync(path.join(desktop, 'scripts', helper.script))) continue;
        if (tooled.code !== 0) {
          notes.push(`helper not built: ${helper.name}`);
          log(`update: ${helper.name}’s helper wasn’t built: this Mac has no command line tools (xcode-select --install)`);
          continue;
        }
        if (again) await fs.promises.rm(path.join(root, helper.dir, `${helper.out}.source`), { force: true }).catch(() => undefined);
        const built = await run(execPath, [path.join(desktop, 'scripts', helper.script)], { cwd: desktop, env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeoutMs: HELPER_BUILD_MS });
        steps.push(`${helper.name} helper built${built.code ? ' failed' : ''}`);
        if (built.code === 0) continue;
        notes.push(`helper not built: ${helper.name}`);
        log(`update: ${helper.name}’s helper couldn’t be built, so the old one stays:`, tail(built.stderr) || `exit ${built.code}`);
      }
    } catch (err) {
      log('update: a helper couldn’t be built:', err.message);
    }
  }

  /**
   * Helpers never built here: one an update brought with it before this file knew to build it (jester-eyes, taken by
   * the updater from before 2026-12-24), or a checkout started without `npm run app`. In the log only: what it does
   * goes on without it, and his checkup says it's missing.
   */
  async function buildMissing() {
    if (platform !== 'darwin' || role === 'server' || working || pending) return [];
    const missing = HELPERS.filter((helper) => fs.existsSync(path.join(root, helper.dir)) && !fs.existsSync(path.join(root, helper.dir, helper.out)));
    if (!missing.length) return [];
    working = true;
    const steps = [];
    try {
      await buildHelpers(missing, { steps });
    } finally {
      working = false;
    }
    if (steps.length) log('update: helpers that weren’t here:', steps.join('; '));
    return steps;
  }

  /**
   * The update itself, at a calm moment: true when it's in and he only has to start again. `asked`: he was asked to
   * start again (lookQuick), so he says he's back himself, and what was done isn't told on top of it.
   */
  async function apply({ asked = false } = {}) {
    const going = pending;
    if (!going || working) return false;
    working = true;
    applying = true;
    const steps = [];
    let found = {};
    let merged = false;
    /** Puts the old packages back, once the new ones are swapped in. */
    let unswap = null;
    const notes = [];
    try {
      // Still as it was looked at: nothing committed or changed by hand since.
      const head = await gitOut(['rev-parse', 'HEAD']);
      const dirty = await gitOut(['status', '--porcelain', '--untracked-files=no']);
      if (head !== going.from || dirty) {
        pending = null;
        log('update: the copy changed since it was looked at; looked at again later');
        return false;
      }
      found = tools() || {};
      if (going.lock && !found.node) {
        pending = null;
        record({ outcome: 'held', to: going.to, why: 'no-npm' });
        tellOnce(`no-npm:${going.to}`, `There’s a newer Jester (${words(going.to, going.toTime)}), and it needs its packages installed again, but I couldn’t find npm on ${place}, so I left it as it is.`);
        return false;
      }
      if (going.lock && role === 'server') {
        const sudo = await run('sudo', ['-n', 'true'], { cwd: root, env, timeoutMs: 15_000 });
        if (sudo.code !== 0) {
          pending = null;
          record({ outcome: 'held', to: going.to, why: 'no-sudo' });
          tellOnce(`no-sudo:${going.to}`, `There’s a newer Jester (${words(going.to, going.toTime)}), and it needs its packages installed again, which on the server needs sudo without a password. I left it as it is: run the setup line on the server to update it.`);
          return false;
        }
      }
      log(`update: taking ${words(going.to, going.toTime)} on ${place}, from ${going.from.slice(0, 7)}`);
      const merge = await git(['merge', '--ff-only', '-q', going.to], 120_000);
      steps.push(`fast-forward to ${going.to.slice(0, 7)}${merge.code ? ' failed' : ''}`);
      if (merge.code !== 0) throw Object.assign(new Error(tail(merge.stderr) || `exit ${merge.code}`), { step: 'the fast-forward' });
      merged = true;
      if (going.lock) unswap = await npmCi(found.node, steps);
      if (going.driver) {
        if (platform !== 'darwin' && platform !== 'win32') notes.push('driver: not built here');
        else if (!found.cargo) {
          notes.push('driver: no cargo');
          steps.push('driver not built (no Rust)');
        } else {
          const driverEnv = { ...env, CARGO: found.cargo, ELECTRON_RUN_AS_NODE: '1' };
          const built = await run(execPath, [path.join(desktop, 'scripts', 'build-driver.mjs')], { cwd: desktop, env: driverEnv, timeoutMs: 20 * 60_000 });
          steps.push(`driver built${built.code ? ' failed' : ''}`);
          if (built.code !== 0) throw Object.assign(new Error(tail(built.stderr) || `exit ${built.code}`), { step: 'building the driver' });
        }
      }
      // Last, once nothing else can put the files back: a new helper under the old files would be out of step.
      if (going.helpers?.length) await buildHelpers(going.helpers, { steps, notes, again: true });
      pending = null;
      restartWaiting = true;
      record({ outcome: 'updated', from: going.from, to: going.to, toTime: going.toTime, steps, notes, told: false, ...(asked ? { asked: true } : {}) });
      log('update: done:', steps.join('; '), notes.length ? `(${notes.join('; ')})` : '', asked ? '— starting again now' : '— starting again at a calm moment');
      return true;
    } catch (err) {
      const step = err.step || 'a step';
      log(`update: ${step} failed:`, err.message);
      // The files back as they were: the Jester running now is the old one, and the next start is too.
      let back = true;
      if (merged) {
        const reset = await git(['reset', '--keep', '-q', going.from], 60_000);
        back = reset.code === 0;
        if (!back) log('update: couldn’t put the files back:', tail(reset.stderr, 2));
      }
      if (unswap) {
        try {
          await unswap();
        } catch (again) {
          back = false;
          log('update: the old packages couldn’t be put back:', again.message);
        }
      }
      pending = null;
      failed.set(going.to, now());
      record({ outcome: 'failed', from: going.from, to: going.to, step, why: String(err.message).slice(0, 300), steps, back });
      tell(back
        ? `I tried to update myself on ${place} to ${words(going.to, going.toTime)}, but ${step} failed, so I’m still on ${going.from.slice(0, 7)}, as I was. The details are in my log.`
        : `I tried to update myself on ${place} to ${words(going.to, going.toTime)}, but ${step} failed, and I couldn’t put everything back as it was. I’m still running the old version for now; the details are in my log.`);
      return false;
    } finally {
      working = false;
      applying = false;
    }
  }

  /**
   * Asked to start again now (restart.js): an update that's there is taken first, as he's going anyway, with none of
   * the waiting for quiet. Only a quick one: packages to install, or a driver or helpers to build, take minutes, and
   * those wait for their calm moment as ever. No answer from origin in `limitMs`, and he starts again without it.
   *
   * Looked for here, and nothing changed: he may yet be told not to. What takes it is handed back, for once he's going.
   * @returns {Promise<(() => Promise<boolean>)|null>}  null with nothing to take
   */
  async function lookQuick({ limitMs = QUICK_LOOK_MS } = {}) {
    if (stamp?.packaged) return null;
    // The files are in already: starting again was all that was left.
    if (restartWaiting) return async () => true;
    let limit = null;
    const late = new Promise((resolve) => (limit = setTimeout(() => resolve('late'), limitMs)));
    // One being had already may be the one that finds it.
    const looked = await Promise.race([Promise.resolve(looking || check({ reason: 'asked to start again' })).catch(() => null), late]);
    clearTimeout(limit);
    if (looked === 'late') log('update: starting again without a look for a new version: it took too long');
    // (A driver and helpers are only ever built on the computer they're for: on his Linux server they're no wait at all.)
    const slow = pending?.lock || ((platform === 'darwin' || platform === 'win32') && (pending?.driver || pending?.helpers?.length));
    if (looked === 'late' || !pending || working || slow) return null;
    // It may have found its own calm moment in between.
    return async () => restartWaiting || apply({ asked: true });
  }

  /** What an update waiting needs, if now's a calm moment: the update, or the restart after it. */
  async function poll() {
    if (!pending && !restartWaiting) return 'nothing';
    const why = restartWaiting ? notCalm(restartIdleS) : notCalm();
    if (why) return `waiting: ${why}`;
    if (pending && !(await apply())) return 'not applied';
    if (!restartWaiting) return 'not applied';
    // Long steps (npm ci) take minutes: it's looked at again before he goes. With the files in, only for a short
    // quiet: the old Jester on new files (pages his website reads from disk) is worse than starting again.
    const still = notCalm(restartIdleS);
    if (still) return `waiting: ${still}`;
    log(`update: starting again on the new version, ${place} being quiet`);
    restartWaiting = false;
    restart();
    return 'restarted';
  }

  /** Back after an update: said what was done, once. */
  function tellDone() {
    let changed = false;
    for (const entry of kept.history) {
      if (entry.outcome !== 'updated' || entry.told) continue;
      entry.told = true;
      changed = true;
      const extra = [entry.steps?.some((step) => step === 'npm ci') && 'installed its packages again', entry.steps?.some((step) => step === 'driver built') && 'built my hands’ driver again', entry.steps?.some((step) => / helper built$/.test(step)) && 'built my Mac helpers again'].filter(Boolean);
      const missed = entry.notes?.includes('driver: no cargo') ? ' My hands’ driver changed too, but Rust isn’t installed here: run npm run driver in the desktop folder.' : '';
      const unbuilt = HELPERS.filter((helper) => entry.notes?.includes(`helper not built: ${helper.name}`));
      const which = unbuilt.length === 1 ? `helper that ${unbuilt[0].does}` : `helpers (${listOf(unbuilt.map((helper) => helper.name))})`;
      const stayed = unbuilt.length ? ` I couldn’t build my ${which}, so I’m on what I had: in the desktop folder, run ${unbuilt.map((helper) => `npm run ${helper.name}`).join(' && ')}.` : '';
      if (stamp?.commit && stamp.commit !== entry.to) {
        tell(`I updated my files on ${place} to ${words(entry.to, entry.toTime)}, but I’m still running ${stampWords(stamp)}. Restart me to finish it.`);
        continue;
      }
      // They asked for the restart that took it: he says he's back, on the newest version (restart.js).
      if (entry.asked) continue;
      tell(`I updated myself on ${place} while things were quiet: from ${entry.from.slice(0, 7)} to ${words(entry.to, entry.toTime)}${extra.length ? `, and ${listOf(extra)}` : ''}.${missed}${stayed}`);
    }
    if (changed) save();
  }

  /** A Mac of theirs is ahead: the update's looked for now, and its moment every few seconds till it's in. */
  async function follow(who) {
    // One being had already may be the one that finds it.
    if (looking) await looking;
    else await check({ reason: `${who} is newer` });
    if (role !== 'server' || !(pending || restartWaiting)) return void (await poll());
    soon = true;
    await poll();
    if (soonTimer) return;
    // In already, or it failed and is left for later: the next one waits for its quiet as any does.
    if (!(pending || restartWaiting)) return void (soon = false);
    soonTimer = setInterval(() => {
      void poll().then(() => {
        if (pending || restartWaiting) return;
        clearInterval(soonTimer);
        soonTimer = null;
        soon = false;
      });
    }, soonPollMs);
    soonTimer.unref?.();
    timers.push(soonTimer);
  }

  return {
    /** Says what was done before a restart, and looks now and then from here on. */
    start({ auto = true } = {}) {
      tellDone();
      // The packages an update swapped out, kept until now in case it had to put them back.
      void fs.promises.rm(path.join(desktop, ASIDE_DIR), { recursive: true, force: true }).catch(() => undefined);
      if (stamp?.packaged) return;
      const missing = setTimeout(() => void buildMissing(), MISSING_HELPERS_MS);
      missing.unref?.();
      timers.push(missing);
      if (!auto) return;
      const every = (fn, ms) => {
        const timer = setInterval(fn, ms);
        timer.unref?.();
        timers.push(timer);
      };
      const first = setTimeout(() => void check({ reason: 'at the start' }).then(() => poll()), firstCheckMs);
      first.unref?.();
      timers.push(first);
      every(() => void check().then(() => poll()), checkEveryMs);
      every(() => void poll(), pollMs);
    },
    check,
    poll,
    lookQuick,
    tellDone,
    /** Helpers this copy has never built, built now: what was done (start does it by itself, soon after). */
    buildMissing,
    /** Told the user once for `key`, ever (kept in the file): false when it had been. */
    tellOnce,
    /** Why now isn't a calm moment ('' when it is): for anything else that waits for one (the extension's reload). */
    quietNow: () => notCalm(),
    /**
     * A linked piece said what it's on (its hello or welcome): newer than this one brings a look forward, and the
     * server follows it without waiting for minutes of quiet (follow). A downloaded Jester can't take it itself, and
     * the user is told where the new one is, once.
     */
    peer(raw, who = 'a linked Jester') {
      const build = cleanBuild(raw);
      if (!build || !isNewer(build, stamp)) return false;
      log(`update: ${who} is on ${stampWords(build)}, newer than ${stampWords(stamp) || 'this'}`);
      if (stamp?.packaged) {
        tellOnce(`release:${build.commit}`, `There’s a newer Jester (${stampWords(build)}) than this downloaded copy. It can’t update itself: the new one is at ${RELEASES_URL}`);
        return true;
      }
      // Not again and again for the same one (it may not be on GitHub at all), but another commit is news.
      if (build.commit === peerOn && now() - lastCheck < PEER_CHECK_MS) return false;
      peerOn = build.commit;
      void follow(who);
      return true;
    },
    get state() {
      return { pending: pending ? { from: pending.from, to: pending.to } : null, restartWaiting, working, applying };
    },
    /** What was done, the newest last. */
    history: () => kept.history.map((entry) => ({ ...entry })),
    stop() {
      for (const timer of timers.splice(0)) clearInterval(timer);
    }
  };
}

/**
 * How what self-update says reaches the user. These lines come at quiet moments, when nobody's at the computer, so a
 * pill that's up for a second and a half is no telling at all (the review, 2026-12-17):
 *
 *   - a Mac linked to his server shows it on its screen and sends it to the server, which tells it as any line of
 *     his is (said, sent to their phone, or held till they're back). Not linked yet (he's just started again), it's
 *     kept and sent once the line opens;
 *   - otherwise (the server, a Mac on its own) it's said as any line of his is (`say`: tell.js through his clock),
 *     and shown on the screen where that can't be.
 *
 * @param {object} deps
 * @param {() => boolean} deps.linked  a Mac whose conversation is the server's
 * @param {(text:string) => boolean} deps.send  to the server: false when it can't go now
 * @param {((text:string) => boolean)|null} deps.say  told as any line of his is: false when it can't be
 * @param {(text:string) => void} deps.show  on this computer's screen
 */
export function createUpdateTeller({ linked, send, say = null, show = () => undefined, log = () => undefined }) {
  const held = [];
  const flush = () => {
    while (held.length) {
      if (!send(held[0])) return;
      held.shift();
    }
  };
  return {
    tell(text) {
      log('update: told:', text);
      if (linked()) {
        show(text);
        held.push(text);
        // Only a few, if the server's out of reach for long: the newest are the ones that matter.
        if (held.length > 10) held.splice(0, held.length - 10);
        return flush();
      }
      if (!say?.(text)) show(text);
      return undefined;
    },
    /** The line to the server opened: what was held goes. */
    flush,
    get held() {
      return held.length;
    }
  };
}
