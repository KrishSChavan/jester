// Talking through the iPhone app, his model is told so (2026-12-19). It wasn't: "the screen's too bright" said to the
// phone could only be read as the Mac's (computer_settings), as nothing told his model where the words came from.
// phone-hands.js talkedFrom says whether the page with the voice is the app's; abilities.js words it for his model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhoneHands } from '../desktop/src/main/phone-hands.js';
import { abilitiesPart } from '../desktop/src/main/abilities.js';
import { PHONE_USES } from '../desktop/src/main/phone-uses.js';

let clients = 0;
const page = ({ app = true } = {}) => ({
  id: ++clients,
  role: 'page',
  macWindow: false,
  agent: app ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0) JesterPhone/1.6' : 'Mozilla/5.0 (Macintosh) Safari/605.1.15',
  device: { id: `device-${clients}-abcdef`, name: app ? 'Krish’s iPhone' : 'Browser', app },
  activeAt: 0,
  message: () => undefined
});

test('the page with the voice being the iPhone app’s is what makes it "talked from"', () => {
  let voice = null;
  const phones = createPhoneHands({ talking: () => voice });
  const phone = page();
  const tab = page({ app: false });
  assert.ok(phones.told(phone, { type: 'jester/phone-hands', kinds: {}, held: {}, uses: PHONE_USES }));
  assert.equal(phones.talkedFrom(), false, 'nobody has the voice');
  voice = tab;
  assert.equal(phones.talkedFrom(), false, 'a browser tab has it, not the app');
  voice = phone;
  assert.equal(phones.talkedFrom(), true, 'the app has it');
  phones.gone(phone);
  assert.equal(phones.talkedFrom(), false, 'the app’s page went');
});

test('his model is told the screen and the flashlight are the phone’s only while it’s talked through', () => {
  const through = abilitiesPart({ phoneDo: ['flashlight', 'brightness'], phoneTalking: true, tooled: true });
  const not = abilitiesPart({ phoneDo: ['flashlight', 'brightness'], tooled: true });
  assert.match(through, /talking to you through that app on their iPhone right now/);
  assert.match(through, /"the screen", "the brightness" and "the flashlight" mean the phone’s, unless they name the computer/);
  assert.doesNotMatch(not, /talking to you through that app/);
  assert.doesNotMatch(abilitiesPart({ phoneTalking: true, tooled: true }), /talking to you through that app/, 'no app page, nothing said');
});
