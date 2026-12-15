// His window on a Mac linked to his server: the server's own page (main/windows.js setCloudPage), given only this. The
// Mac's voice page has the mic and plays his voice, so the tone of both (src/voice/tone.js), about 30 frames a second
// while he listens or speaks, comes from here to the page's orb (home.js). Before 2026-12-15 nothing did, and the orb
// in the Mac's window never moved with anyone's voice (the user: "the mac app orb doesn't pulse").
// Nothing goes the other way.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jesterMacTone', {
  on: (fn) => void ipcRenderer.on('jester:tone', (_event, tone) => fn(tone))
});
