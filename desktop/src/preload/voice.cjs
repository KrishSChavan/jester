// The voice page's whole connection to the app (src/voice/voice.js): audio from
// the mic out, sounds to play in, and the tone of either for his orb. It isn't given the chrome shim the other pages
// get, having no use for settings, messages or anything else.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jesterVoice', {
  audio: (samples) => ipcRenderer.send('jester:listen-audio', samples),
  status: (report) => ipcRenderer.send('jester:voice-status', report),
  onPlay: (fn) => void ipcRenderer.on('jester:voice-play', (_event, sound) => fn(sound)),
  // The orb's tone (src/voice/tone.js): frames out, and whether the mic's is wanted in.
  tone: (frame) => ipcRenderer.send('jester:voice-tone', frame),
  onToneWant: (fn) => void ipcRenderer.on('jester:voice-tone-want', (_event, want) => fn(want))
});
