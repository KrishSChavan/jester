/**
 * Over the voice pill (src/main/stop-button.js): the pill clicked is his orb tapped (the user, 2026-12-08). The main
 * process decides what that does: listening, he stops; otherwise he listens.
 */

document.getElementById('bead').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'jester/stop', op: 'orb' }));
