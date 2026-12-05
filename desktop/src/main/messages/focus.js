/**
 * Whether a Focus (Do Not Disturb, Sleep, Work…) is on for this Mac, so he keeps texts to himself while it is.
 *
 * macOS has no public way for an app to ask. It keeps the answer in ~/Library/DoNotDisturb/DB: Assertions.json holds
 * a record for each Focus switched on by hand (here, or on the iPhone when Focus is shared across devices), and
 * ModeConfigurations.json each Focus's schedules. Both are readable with Full Disk Access, which Messages needs
 * anyway. A schedule's weekdays are a mask with Sunday as its lowest bit (62 is Monday to Friday).
 *
 * Unreadable or unfamiliar, it's "not known", which keeps nothing quiet: a Focus he can't see is said in Settings.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FOCUS_DIR = path.join(os.homedir(), 'Library/DoNotDisturb/DB');
/** A schedule is enabled at this setting (1 is off). */
const ENABLED = 2;

/** Whether a time falls in a schedule: start and end in hours and minutes, overnight when the end comes first. */
export function inSchedule(trigger, date) {
  const start = (Number(trigger.timePeriodStartTimeHour) || 0) * 60 + (Number(trigger.timePeriodStartTimeMinute) || 0);
  const end = (Number(trigger.timePeriodEndTimeHour) || 0) * 60 + (Number(trigger.timePeriodEndTimeMinute) || 0);
  const minute = date.getHours() * 60 + date.getMinutes();
  const mask = Number.isFinite(Number(trigger.timePeriodWeekdays)) ? Number(trigger.timePeriodWeekdays) : 127;
  const on = (day) => (mask & (1 << day)) !== 0;
  if (start === end) return false;
  if (start < end) return minute >= start && minute < end && on(date.getDay());
  // Overnight: the evening part is the day it began; the morning part, the day before's.
  if (minute >= start) return on(date.getDay());
  if (minute < end) return on((date.getDay() + 6) % 7);
  return false;
}

/**
 * Whether a Focus is on, from the two files as read: true, false, or null when they say nothing that can be read.
 * @param {{assertions?:object|null, modes?:object|null, date?:Date}} files
 */
export function focusOn({ assertions = null, modes = null, date = new Date() } = {}) {
  let known = false;
  if (assertions && typeof assertions === 'object') {
    const records = assertions?.data?.[0]?.storeAssertionRecords;
    if (Array.isArray(records)) {
      known = true;
      if (records.length) return true;
    } else if (Array.isArray(assertions?.data)) known = true;
  }
  const configurations = modes?.data?.[0]?.modeConfigurations;
  if (configurations && typeof configurations === 'object') {
    known = true;
    for (const configuration of Object.values(configurations)) {
      const triggers = configuration?.triggers?.triggers;
      if (!Array.isArray(triggers)) continue;
      for (const trigger of triggers) {
        if (!/ScheduleTrigger/.test(String(trigger?.class || ''))) continue;
        if (Number(trigger.enabledSetting) !== ENABLED) continue;
        if (inSchedule(trigger, date)) return true;
      }
    }
  }
  return known ? false : null;
}

/**
 * @param {{dir?:string, fsImpl?:typeof fs, now?:() => number}} [options]
 * @returns {{on:() => boolean|null}}  on(): read now (it's two small files), null when they can't be
 */
export function createFocus({ dir = FOCUS_DIR, fsImpl = fs, now = Date.now } = {}) {
  const read = (name) => {
    try {
      return JSON.parse(fsImpl.readFileSync(path.join(dir, name), 'utf8'));
    } catch {
      return null;
    }
  };
  return {
    on() {
      const assertions = read('Assertions.json');
      const modes = read('ModeConfigurations.json');
      if (!assertions && !modes) return null;
      return focusOn({ assertions, modes, date: new Date(now()) });
    }
  };
}
