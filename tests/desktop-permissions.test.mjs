import test from 'node:test';
import assert from 'node:assert/strict';
import { missingFor, missingNeeded, permissionItems } from '../desktop/src/main/permission-list.js';

const pick = (items) => items.map(({ id, status, granted, action }) => ({ id, status, granted, action }));

test('a Mac asks for camera, Accessibility, microphone and screen recording, in that order', () => {
  const items = permissionItems('darwin', { camera: 'not-determined', accessibility: 'not-determined', microphone: 'denied', screen: 'granted' });
  assert.deepEqual(pick(items), [
    { id: 'camera', status: 'not-determined', granted: false, action: 'request' },
    { id: 'accessibility', status: 'not-determined', granted: false, action: 'request' },
    { id: 'microphone', status: 'denied', granted: false, action: 'open-settings' },
    { id: 'screen', status: 'granted', granted: true, action: null }
  ]);
  assert.deepEqual(items.map((item) => item.tier), ['needed', 'needed', 'recommended', 'optional']);
  assert.ok(items.every((item) => item.label && item.why));
});

test('once macOS has been answered "no", only System Settings can change it', () => {
  for (const status of ['denied', 'restricted', 'unknown']) {
    assert.equal(permissionItems('darwin', { camera: status })[0].action, 'open-settings', status);
  }
});

test('Screen Recording is asked for once, which puts Jester in its list; after that, it\'s System Settings', () => {
  const screen = (status, options) => permissionItems('darwin', { screen: status }, options).find((item) => item.id === 'screen');
  assert.equal(screen('not-determined').action, 'request');
  assert.equal(screen('denied').action, 'open-settings');
  assert.equal(screen('granted').action, null);
  // Run from source, System Settings names it Electron.
  assert.equal(screen('denied', { listedAs: 'Electron' }).listedAs, 'Electron');
  assert.equal(screen('denied').listedAs, undefined);
});

test('Screen Recording says what it’s for now: watching while he works, and a picture when words aren’t enough', () => {
  const why = permissionItems('darwin', { screen: 'denied' }).find((item) => item.id === 'screen').why;
  assert.match(why, /watch the screen while he’s working on it for you/);
  assert.match(why, /stays in this Mac’s memory, only while a task runs, and is never saved/);
  assert.match(why, /password and card fields blacked out/);
  assert.match(why, /“Watch the screen while working” in Settings turns the watching off/);
});

test('Windows has only the camera and microphone switches', () => {
  const items = permissionItems('win32', { camera: 'granted', microphone: 'denied' });
  assert.deepEqual(pick(items), [
    { id: 'camera', status: 'granted', granted: true, action: null },
    { id: 'microphone', status: 'denied', granted: false, action: 'open-settings' }
  ]);
  assert.deepEqual(permissionItems('linux', {}), []);
});

test('Settings opens by itself only while a needed permission is missing', () => {
  const missing = (statuses) => missingNeeded(permissionItems('darwin', statuses)).map((item) => item.id);
  assert.deepEqual(missing({ camera: 'granted', accessibility: 'granted', microphone: 'denied', screen: 'denied' }), []);
  assert.deepEqual(missing({ camera: 'granted', accessibility: 'not-determined' }), ['accessibility']);
  assert.deepEqual(missing({}), ['camera', 'accessibility']);
});

test('what he can’t do without follows how he’s set up: no camera with gestures off, the microphone with voice on', () => {
  const missing = (statuses, settings) => missingFor(permissionItems('darwin', statuses), settings).map((item) => item.id);
  assert.deepEqual(missing({}, {}).sort(), ['accessibility', 'camera', 'microphone']);
  assert.deepEqual(missing({}, { gesturesEnabled: false }).sort(), ['accessibility', 'microphone']);
  assert.deepEqual(missing({}, { gesturesEnabled: false, voiceEnabled: false }), ['accessibility']);
  assert.deepEqual(missing({ camera: 'granted', accessibility: 'granted', microphone: 'denied', screen: 'denied' }, {}), ['microphone']);
  assert.deepEqual(missing({ camera: 'granted', accessibility: 'granted', microphone: 'granted', screen: 'denied' }, undefined), []);
});
