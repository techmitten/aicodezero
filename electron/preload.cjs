// Preload for the AppBlips window. CommonJS because sandboxed preloads cannot
// be ES modules. Exposes window.aicodezeroDesktop only to the app's own page:
// the blob: window Open in new tab creates inherits this preload, so the
// protocol check keeps the API away from it (its generated code is sandboxed
// in an iframe anyway, where preloads don't run). The main process
// re-checks the sender of every call (fromApp in main.js).
const { contextBridge, ipcRenderer } = require('electron');

if (window.location.protocol === 'appblips:') {
  const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

  contextBridge.exposeInMainWorld('aicodezeroDesktop', {
    platform: process.platform,
    projects: {
      list: call('desktop:projects:list'),
      save: call('desktop:projects:save'),
      delete: call('desktop:projects:delete'),
    },
    app: {
      quit: call('desktop:app:quit'),
    },
    appData: {
      save: call('desktop:appData:save'),
    },
    // Content-addressed files of imported codebases (projectStore.putBlobs).
    blobs: {
      put: call('desktop:blobs:put'),
      get: call('desktop:blobs:get'),
      missing: call('desktop:blobs:missing'),
    },
    mcp: {
      run: call('desktop:mcp:run'),
    },
    provider: {
      get: call('desktop:provider:get'),
      set: call('desktop:provider:set'),
      clear: call('desktop:provider:clear'),
      listModels: call('desktop:provider:models'),
    },
    updates: {
      check: call('desktop:update:check'),
      install: call('desktop:update:install'),
      // Status pushes from the updater ({ status, version }). Returns an
      // unsubscribe function.
      onStatus: (listener) => {
        const handler = (_event, state) => listener(state);
        ipcRenderer.on('desktop:update', handler);
        return () => ipcRenderer.removeListener('desktop:update', handler);
      },
    },
    folder: {
      get: call('desktop:folder:get'),
      open: call('desktop:folder:open'),
      choose: call('desktop:folder:choose'),
    },
    remix: {
      takePending: call('desktop:remix:pending'),
      onOpen: (listener) => {
        const handler = (_event, url) => listener(url);
        ipcRenderer.on('desktop:remix', handler);
        return () => ipcRenderer.removeListener('desktop:remix', handler);
      },
    },
  });
}
