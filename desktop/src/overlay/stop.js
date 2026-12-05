/**
 * The × beside the voice pill and its two choices (src/main/stop-button.js).
 * Every click goes to the main process, which says when to show the choices.
 */

const $ = (id) => document.getElementById(id);
const clicked = (op) => chrome.runtime.sendMessage({ type: 'jester/stop', op });

$('stop').addEventListener('click', () => clicked('x'));
$('hide').addEventListener('click', () => clicked('hide'));
$('end').addEventListener('click', () => clicked('stop'));

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'jester/stop-asking') document.body.classList.toggle('asking', message.asking === true);
});
