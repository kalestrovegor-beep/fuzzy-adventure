// Keep the preload surface intentionally minimal. The UI uses standard browser APIs.
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('desktopApp', Object.freeze({
  name: 'Fuzzy Messenger',
  version: '0.1.0'
}));
