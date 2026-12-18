/**
 * The assistant's question (src/main/approval.js). One that asks leave has
 * Allow and Don't. One only the user can settle ("Which profile should I
 * use?") has a button for each way to answer it, and one to leave it. Any
 * click goes to the main process, which tells the waiting assistant, with the
 * id of the question it was clicked on. In a question's first half second
 * (armMs) no click is taken: one meant for what was there before isn't an answer.
 */

const $ = (id) => document.getElementById(id);
/** The question up now: its id, and when it went up. */
let asked = { id: '', text: '', at: 0, armMs: 500 };
const answer = (reply) => {
  if (Date.now() - asked.at < asked.armMs) return;
  chrome.runtime.sendMessage({ type: 'jester/approval-answer', ...reply, ...(asked.id ? { id: asked.id } : {}) });
};

function button(label, reply, kind = '', id = '') {
  const made = document.createElement('button');
  made.type = 'button';
  made.textContent = label;
  if (kind) made.className = kind;
  // Allow and Don't keep the names the page gave them: the self-test finds Allow by it (main.js selfTest).
  if (id) made.id = id;
  made.addEventListener('click', () => answer(reply));
  return made;
}

/** Its buttons: the options and "Leave it", or Allow and Don't. A new question is up from now; the same one asked again isn't. */
function show({ text, options = [], open = false, id = '', armMs = 500 }) {
  if (String(id) !== asked.id || (!id && text !== asked.text)) asked = { id: String(id), text, at: Date.now(), armMs: Number.isFinite(armMs) ? armMs : 500 };
  $('question').textContent = text;
  // A long question (an email's, naming every person it goes to: compose.js askLine, up to about 160 characters) is
  // read whole, on two lines and then three in smaller type, instead of cut at the first with "…": a recipient that's
  // clipped off the end is one the user wasn't shown. The window is the same height (src/main/approval.js).
  const length = String(text ?? '').length;
  document.body.classList.toggle('long', length > 62 && length <= 110);
  document.body.classList.toggle('longer', length > 110);
  const answers = $('answers');
  const which = open || options.length > 0;
  document.body.classList.toggle('which', which);
  document.body.classList.toggle('stacked', options.length > 0);
  $('hint').textContent = which ? (options.length ? 'or just say which' : 'say it, or type it to him') : 'or 👍, or say yes';
  answers.replaceChildren(
    ...(which
      ? [...options.map((option) => button(option, { choice: option })), button('Leave it', { choice: null }, 'quiet')]
      : [button('Allow', { approved: true }, 'primary', 'allow'), button('Don’t', { approved: false }, '', 'deny')])
  );
}

show({ text: '', armMs: 0 });

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'jester/approval-text') show(message);
});
