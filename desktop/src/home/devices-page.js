/**
 * Settings › Devices, on his website (the user, 2026-11-18: "Jester should know where he is open and if he is not and
 * what he is being used for", and the phone as "a remote"): every device of the user's he's been opened on, whether
 * he's open there now and on what, and for a computer running Jester its own switches, thrown from here. And this
 * device's notifications, from his own app (main/push.js), which took ntfy's place.
 */

const $ = (id) => document.getElementById(id);
const ask = (message) => chrome.runtime.sendMessage(message).catch(() => null);

const SCREENS = { main: 'talking with him', chats: 'in Chats', chat: 'reading a chat', tasks: 'on Tasks', controls: 'on Controls', setup: 'on Getting started' };

function ago(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

/** A device's state in a line: "Open, in front, talking with him", "Not open · last open 2 hours ago". */
export function deviceLine(device, now = Date.now()) {
  if (!device.open) return `Not open · last open ${ago(now - device.lastAt)}`;
  const parts = [];
  const computer = device.computer;
  if (computer) {
    parts.push('Connected: Jester’s hands');
    if (computer.running) parts.push(computer.doing ? `working on “${computer.doing}”` : 'working on a task');
    if (computer.asking) parts.push('waiting on a yes or no');
    if (computer.engine === 'sleeping') parts.push('asleep');
    if (Number.isFinite(computer.idleSeconds)) parts.push(computer.idleSeconds < 90 ? 'in use now' : `last touched ${ago(computer.idleSeconds * 1000)}`);
  } else {
    const screen = SCREENS[device.screen] || (String(device.screen).startsWith('settings') ? 'in Settings' : '');
    parts.push(device.front ? `Open, in front${screen ? `, ${screen}` : ''}` : 'Open, behind something else');
  }
  if (device.voice) parts.push('he hears and speaks here');
  return parts.join(' · ');
}

/**
 * What this browser can do about notifications: '' if it can take them now, else why not, in words.
 * In his iPhone app (`phone`, native/jester-phone page.js) they come through Apple instead (main/apns.js): `apns` is
 * the server's word on that ({ready}: it has Apple's key), `phoneStatus` what iOS says of notifications for the app.
 */
export function pushProblem({ agent = navigator.userAgent, standalone = false, has = 'PushManager' in globalThis && 'serviceWorker' in navigator, permission = globalThis.Notification?.permission, phone = globalThis.jesterPhone, apns = null, phoneStatus = '' } = {}) {
  const ios = /\b(iPhone|iPad|iPod)\b/.test(agent) || (/\bMacintosh\b/.test(agent) && (navigator.maxTouchPoints || 0) > 1);
  if (/\bElectron\//.test(agent)) return 'On this Mac, Jester speaks and shows what he has to tell you himself.';
  if (phone?.push) {
    if (apns && apns.ready === false) return 'Notifications on this iPhone need Jester’s server to have its Apple key.';
    if (phoneStatus === 'denied') return 'Notifications are turned off for Jester in the iPhone’s Settings (Apps › Jester › Notifications). Allow them there, then turn them on here.';
    return '';
  }
  // His iPhone app from before it took notifications (no jesterPhone.push): WebKit in an app takes no website's.
  if (/\bJesterPhone\//.test(agent)) return 'Jester’s iPhone app doesn’t take notifications yet. Jester added to your Home Screen from Safari does: keep him there for them.';
  if (ios && !standalone) return 'On an iPhone or iPad, notifications come to Jester on your Home Screen: add him there (Share › Add to Home Screen), open him from it, and turn them on here.';
  if (!has) return 'This browser can’t take notifications from a website.';
  if (permission === 'denied') return 'Notifications are turned off for Jester in this device’s settings. Allow them there, then turn them on here.';
  return '';
}

const keyBytes = (key) => Uint8Array.from(atob(String(key).replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    if (name === 'text') node.textContent = value;
    else if (name === 'class') node.className = value;
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  node.append(...children.flat().filter(Boolean));
  return node;
}

export function createDevicesPage({ onChange = () => undefined } = {}) {
  let devices = [];
  let here = '';
  let pushOn = false;
  let note = '';
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  /** His iPhone app's own notifications (native/jester-phone page.js), or null in a browser. */
  const phone = () => globalThis.jesterPhone?.push || null;
  /** The server's word on Apple's ({ready, on}), and iOS's on the app's: for pushProblem. */
  let apns = null;
  let phoneStatus = '';
  /** The app's token sent again once a launch: Apple may give the app a new one any time it opens. */
  let resent = false;
  const problem = () => pushProblem({ standalone: standalone(), apns, phoneStatus });

  /** The computer whose switches the hand and the moon on his screen throw: this one, if it's one, else the one in use. */
  const computer = () => devices.find((device) => device.here && device.computer) || devices.find((device) => device.computer) || null;
  /** @returns {Promise<{ok:boolean, why:string}>} whether the computer took it, and why not: for whoever asked to say so where they are */
  const throwSwitch = async (device, change) => {
    const reply = await ask({ type: 'jester/computer', device, change });
    const refused = reply?.ok === false && reply.why ? String(reply.why) : '';
    if (refused) note = refused;
    await load();
    return { ok: !refused, why: refused };
  };

  /** On or off for this device: from Settings › Devices, or Getting started's "Turn on" (home.js). */
  async function setPush(on) {
    note = '';
    if (phone()) return setAppPush(on);
    try {
      // Asked for as the button's pressed, before anything is waited on: a browser only asks the user then, and an
      // iPhone's only while the tap is still going on.
      const allowed = on ? Notification.requestPermission() : null;
      const registration = await navigator.serviceWorker.ready;
      if (!on) {
        await (await registration.pushManager.getSubscription())?.unsubscribe();
        await ask({ type: 'jester/push', op: 'unsubscribe' });
      } else {
        if ((await allowed) !== 'granted') throw new Error('Notifications weren’t allowed.');
        const { key } = (await ask({ type: 'jester/push', op: 'state' })) || {};
        if (!key) throw new Error('Jester’s server isn’t ready to send them yet.');
        const subscription = (await registration.pushManager.getSubscription()) || (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
        const reply = await ask({ type: 'jester/push', op: 'subscribe', subscription: subscription.toJSON() });
        if (!reply?.ok) throw new Error(reply?.error || 'Jester’s server didn’t take it.');
      }
    } catch (err) {
      note = err?.message || 'That didn’t work.';
    }
    return load();
  }

  /** In his iPhone app: iOS asked (once), and Apple's token for it handed to the server. */
  async function setAppPush(on) {
    try {
      if (!on) {
        wanted(false);
        const reply = await ask({ type: 'jester/push', op: 'apns-unsubscribe' });
        if (!reply?.ok) throw new Error('Jester’s server didn’t hear that. Try again.');
      } else {
        const given = await phone().enable();
        phoneStatus = given?.status || '';
        if (given?.status !== 'authorized' && given?.status !== 'provisional') throw new Error('Notifications weren’t allowed. Allow them for Jester in the iPhone’s Settings (Apps › Jester › Notifications), then turn them on here.');
        if (!given.token) throw new Error('The iPhone didn’t give Jester an address for notifications yet. Try again in a moment.');
        const reply = await ask({ type: 'jester/push', op: 'apns-subscribe', token: given.token, env: given.env, bundle: given.bundle });
        if (reply?.apns) apns = reply.apns;
        if (!reply?.ok) throw new Error(reply?.error || 'Jester’s server didn’t take it.');
        wanted(true);
        resent = true;
      }
    } catch (err) {
      note = err?.message || 'That didn’t work.';
    }
    return load();
  }

  /** Whether the user turned the app's notifications on here, kept on this phone (if it can keep anything). */
  function wanted(on) {
    try {
      if (on === undefined) return localStorage.getItem('jester-app-push') === 'on';
      localStorage.setItem('jester-app-push', on ? 'on' : 'off');
    } catch {
      // Not kept: the server's word (apns.on) still says.
    }
    return !!on;
  }

  /**
   * In the app, as it opens: what iOS says of its notifications, and its token sent again if they're on (Apple may
   * have changed it; the server keeps the newest, and does nothing for the same one). Not if the user turned them off.
   */
  async function refreshApp() {
    const given = await phone().state().catch(() => null);
    const before = phoneStatus;
    phoneStatus = given?.status || '';
    if (!resent && apns?.ready && (apns.on || wanted()) && given?.token && (given.status === 'authorized' || given.status === 'provisional')) {
      resent = true;
      const reply = await ask({ type: 'jester/push', op: 'apns-subscribe', token: given.token, env: given.env, bundle: given.bundle });
      if (reply?.apns) apns = reply.apns;
      if (reply?.ok && !pushOn) {
        pushOn = true;
        draw();
        onChange();
        return;
      }
    }
    if (phoneStatus !== before) {
      draw();
      onChange();
    }
  }

  function draw() {
    const list = $('devices-list');
    if (!list) return;
    const mine = devices.find((device) => device.here);
    const problem = pushProblem({ standalone: standalone(), apns, phoneStatus });
    $('push-hint').textContent = problem || (pushOn ? 'On: what he has to tell you while you’re away from your devices, a task finishing, or a yes-or-no he needs, comes here. A line that looks like a password is never sent.' : 'What he has to tell you while you’re away from your devices (a reminder, a timer, a word before class), a task finishing, or a yes-or-no he needs, can come to this device as a notification.');
    $('push-note').textContent = note;
    $('push-on').hidden = !!problem || pushOn;
    $('push-off').hidden = !pushOn;
    $('push-test').hidden = !pushOn;
    $('device-name').value = document.activeElement === $('device-name') ? $('device-name').value : mine?.name || '';
    $('device-name').disabled = !mine;
    list.replaceChildren(
      ...devices.map((device) => {
        const row = el('div', { class: 'row device' },
          el('span', {}, el('strong', { text: `${device.name}${device.here ? ' (this one)' : ''}` }), el('small', { text: `${deviceLine(device)}${device.notifies ? ' · takes notifications' : ''}` })));
        const buttons = el('span', { class: 'buttons' });
        const switches = device.computer?.switches;
        if (device.computer && device.open) {
          const asleep = device.computer.engine === 'sleeping';
          buttons.append(
            el('button', { type: 'button', text: asleep ? 'Wake' : 'Sleep', title: asleep ? 'Wake Jester on it' : 'Camera and mic off on it until he’s woken', onclick: () => throwSwitch(device.id, { sleep: !asleep }) }),
            el('button', { type: 'button', text: switches?.gestures === false ? 'Gestures on' : 'Gestures off', onclick: () => throwSwitch(device.id, { gestures: switches?.gestures === false }) }),
            device.computer.running ? el('button', { type: 'button', text: 'Stop its task', onclick: () => throwSwitch(device.id, { stop: true }) }) : null
          );
        }
        if (!device.open) buttons.append(el('button', { type: 'button', text: 'Forget', title: 'Take it off this list', onclick: async () => (await ask({ type: 'jester/devices', op: 'forget', id: device.id }), load()) }));
        if (buttons.childElementCount) row.append(buttons);
        return row;
      })
    );
    $('devices-none').hidden = devices.length > 0;
    const open = devices.filter((device) => device.open).length;
    if ($('sum-devices')) $('sum-devices').textContent = devices.length ? `${open} open` : '';
  }

  async function load() {
    const [reply, push] = await Promise.all([ask({ type: 'jester/devices', op: 'list' }), ask({ type: 'jester/push', op: 'state' })]);
    if (reply?.ok) {
      devices = reply.devices || [];
      here = reply.here || '';
    }
    pushOn = !!push?.on;
    if (push && 'apns' in push) apns = push.apns || null;
    draw();
    onChange();
    if (phone()) refreshApp();
  }

  $('push-on')?.addEventListener('click', () => setPush(true));
  $('push-off')?.addEventListener('click', () => setPush(false));
  $('push-test')?.addEventListener('click', async () => {
    const reply = await ask({ type: 'jester/push', op: 'test' });
    // In his iPhone app, one that comes while he's in front shows as his own note at the top (phone.js), not iOS's.
    note = reply?.ok ? (phone() ? 'Sent. It shows at the top now; with Jester closed or the screen locked, it comes as a notification.' : 'Sent. It shows when Jester isn’t in front, so close him or lock the screen to see it.') : reply?.error || 'It didn’t go.';
    draw();
  });
  // The password that signs a new device in (main/web-login.js): set here, on a device that's signed in.
  let login = { set: false };
  const drawLogin = (note = '') => {
    if (!$('login-hint')) return;
    $('login-hint').textContent = login.set
      ? 'A password is set: a new device signs in with it, and the key link still works. Changing it needs the current one.'
      : 'None yet: only your key link signs a device in. Set one to sign in from any browser. At least 10 characters; a few words together is easy to type and hard to guess.';
    $('login-current').hidden = !login.set;
    $('login-save').textContent = login.set ? 'Change password' : 'Set password';
    $('login-note').textContent = note;
  };
  ask({ type: 'jester/web-login', op: 'state' }).then((reply) => {
    if (reply) login = reply;
    drawLogin();
  });
  $('login-save')?.addEventListener('click', async () => {
    const reply = await ask({ type: 'jester/web-login', op: 'set', current: $('login-current').value, password: $('login-new').value });
    if (reply) login = reply;
    if (reply?.ok) $('login-current').value = $('login-new').value = '';
    drawLogin(reply?.ok ? 'Saved. A new device can sign in with it now.' : reply?.error || 'That didn’t save.');
  });
  $('device-name')?.addEventListener('change', async () => {
    const name = $('device-name').value.trim();
    if (name && here) await ask({ type: 'jester/devices', op: 'rename', id: here, name });
    load();
  });

  return { load, computer, throwSwitch, setPush, problem, get note() { return note; }, get devices() { return devices; } };
}
