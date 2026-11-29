const { contextBridge, ipcRenderer } = require('electron');

const invoke = (ch, ...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('muse', {
  getState: () => invoke('state:get'),
  onChanged: (cb) => {
    const fn = () => cb();
    ipcRenderer.on('state:changed', fn);
    return () => ipcRenderer.removeListener('state:changed', fn);
  },
  slots: {
    create: (input) => invoke('slots:create', input),
    update: (id, patch) => invoke('slots:update', id, patch),
    remove: (id) => invoke('slots:delete', id),
    reorder: (ids) => invoke('slots:reorder', ids),
  },
  profile: {
    open: (id) => invoke('profile:open', id),
    close: (id) => invoke('profile:close', id),
    clear: (id) => invoke('profile:clear', id),
    refresh: () => invoke('profile:refresh'),
  },
  settings: {
    update: (patch) => invoke('settings:update', patch),
  },
  activity: {
    list: (opts) => invoke('activity:list', opts),
  },
});
