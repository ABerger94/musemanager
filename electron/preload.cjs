const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (ch, ...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('muse', {
  getState: () => invoke('state:get'),
  onChanged: (cb) => {
    const fn = () => cb();
    ipcRenderer.on('state:changed', fn);
    return () => ipcRenderer.removeListener('state:changed', fn);
  },
  onMenu: (cb) => {
    const fn = (_e, action) => cb(action);
    ipcRenderer.on('menu', fn);
    return () => ipcRenderer.removeListener('menu', fn);
  },
  lock: {
    state: () => invoke('lock:state'),
    unlock: (pin) => invoke('lock:unlock', pin),
    touchId: () => invoke('lock:touchId'),
    now: () => invoke('lock:now'),
    setPin: (opts) => invoke('lock:setPin', opts),
    setAutoLock: (current, min) => invoke('lock:setAutoLock', current, min),
    remove: (current) => invoke('lock:remove', current),
    onChange: (cb) => {
      const fn = (_e, st) => cb(st);
      ipcRenderer.on('lock:changed', fn);
      return () => ipcRenderer.removeListener('lock:changed', fn);
    },
  },
  updates: {
    state: () => invoke('updates:state'),
    check: () => invoke('updates:check'),
    install: () => invoke('updates:install'),
    openReleases: () => invoke('updates:openReleases'),
    onChange: (cb) => {
      const fn = (_e, st) => cb(st);
      ipcRenderer.on('updates:changed', fn);
      return () => ipcRenderer.removeListener('updates:changed', fn);
    },
  },
  gitupdate: {
    state: () => invoke('gitupdate:state'),
    check: () => invoke('gitupdate:check'),
    apply: () => invoke('gitupdate:apply'),
    onChange: (cb) => {
      const fn = (_e, st) => cb(st);
      ipcRenderer.on('gitupdate:changed', fn);
      return () => ipcRenderer.removeListener('gitupdate:changed', fn);
    },
  },
  backup: {
    exportFile: () => invoke('backup:export'),
    importFile: () => invoke('backup:import'),
  },
  app: {
    info: () => invoke('app:info'),
    openDataFolder: () => invoke('app:openDataFolder'),
  },
  slots: {
    create: (input) => invoke('slots:create', input),
    update: (id, patch) => invoke('slots:update', id, patch),
    remove: (id) => invoke('slots:delete', id),
    reorder: (ids) => invoke('slots:reorder', ids),
    setTeams: (id, teamIds) => invoke('slots:setTeams', id, teamIds),
    sendRole: (id) => invoke('slots:sendRole', id),
    setNetwork: (id, cfg) => invoke('slots:setNetwork', id, cfg),
  },
  teams: {
    create: (input) => invoke('teams:create', input),
    update: (id, patch) => invoke('teams:update', id, patch),
    remove: (id) => invoke('teams:delete', id),
  },
  network: {
    test: (id) => invoke('network:test', id),
  },
  profile: {
    open: (id) => invoke('profile:open', id),
    close: (id) => invoke('profile:close', id),
    clear: (id) => invoke('profile:clear', id),
    refresh: () => invoke('profile:refresh'),
  },
  panes: {
    layout: (layout) => invoke('panes:layout', layout),
    hidden: (h) => invoke('panes:hidden', h),
    reload: (id) => invoke('panes:reload', id),
    back: (id) => invoke('panes:back', id),
    home: (id) => invoke('panes:home', id),
    unload: (id) => invoke('panes:unload', id),
    mute: (id, muted) => invoke('panes:mute', id, muted),
    diagnose: (id) => invoke('panes:diagnose', id),
  },
  broadcast: (prompt, slotIds, files = []) => invoke('broadcast:send', { prompt, slotIds, files }),
  files: {
    pick: () => invoke('files:pick'),
    // A dropped file's real location on disk ('' for pasted ones, which have none)
    pathFor: (file) => {
      try {
        return webUtils.getPathForFile(file) || '';
      } catch {
        return '';
      }
    },
    grant: (paths) => invoke('files:grant', paths),
    // Pasted files: saved to the app's outbox so they can be attached like any other file
    stage: (name, data) => invoke('files:stage', { name, data }),
  },
  broadcasts: {
    list: (opts) => invoke('broadcasts:list', opts),
    get: (id) => invoke('broadcasts:get', id),
    remove: (id) => invoke('broadcasts:delete', id),
    reread: (broadcastId, slotId) => invoke('broadcasts:reread', broadcastId, slotId),
    exportCsv: (opts) => invoke('broadcasts:export', opts),
  },
  seen: (ids) => invoke('status:seen', ids),
  flows: {
    save: (f) => invoke('flows:save', f),
    remove: (id) => invoke('flows:delete', id),
  },
  runs: {
    start: (opts) => invoke('runs:start', opts),
    list: (opts) => invoke('runs:list', opts),
    get: (id) => invoke('runs:get', id),
    stop: (id) => invoke('runs:stop', id),
    decide: (id, decision) => invoke('runs:decide', id, decision),
    remove: (id) => invoke('runs:delete', id),
  },
  triggers: {
    save: (t) => invoke('triggers:save', t),
    remove: (id) => invoke('triggers:delete', id),
    runNow: (id) => invoke('triggers:runNow', id),
  },
  proposals: {
    decide: (id, accept) => invoke('proposals:decide', id, accept),
  },
  memory: {
    list: (opts) => invoke('memory:list', opts),
    add: (entry) => invoke('memory:add', entry),
    edit: (id, text) => invoke('memory:edit', id, text),
    pin: (id, on) => invoke('memory:pin', id, on),
    archive: (id) => invoke('memory:archive', id),
    decide: (id, accept) => invoke('memory:decide', id, accept),
    resolveDuplicate: (id, action, matchId) => invoke('memory:resolveDuplicate', id, action, matchId),
    history: (id) => invoke('memory:history', id),
    hardDelete: (id) => invoke('memory:hardDelete', id),
  },
  tasks: {
    list: (status) => invoke('tasks:list', status),
    create: (t) => invoke('tasks:create', t),
    claim: (id, slotId) => invoke('tasks:claim', { id, slotId }),
    status: (id, status) => invoke('tasks:status', { id, status }),
    update: (id, fields) => invoke('tasks:update', { id, ...fields }),
    comments: (id) => invoke('tasks:comments', id),
    comment: (id, text) => invoke('tasks:comment', { id, text }),
  },
  presence: {
    get: () => invoke('presence:get'),
  },
  companion: {
    state: () => invoke('companion:state'),
    setEnabled: (on) => invoke('companion:setEnabled', on),
    pair: () => invoke('companion:pair'),
    cancelPair: () => invoke('companion:cancelPair'),
    revoke: (id) => invoke('companion:revoke', id),
    setTrusted: (id, on) => invoke('companion:setTrusted', id, on),
    forgetRevoked: () => invoke('companion:forgetRevoked'),
    setHttps: (on) => invoke('companion:setHttps', on),
    setPreview: (on) => invoke('companion:setPreview', on),
  },
  shared: {
    saveText: (opts) => invoke('shared:saveText', opts),
    remove: (id) => invoke('shared:delete', id),
    open: (id) => invoke('shared:open', id),
    files: (ids) => invoke('shared:files', ids),
  },
  templates: {
    save: (t) => invoke('templates:save', t),
    remove: (id) => invoke('templates:delete', id),
  },
  settings: {
    update: (patch) => invoke('settings:update', patch),
  },
  activity: {
    list: (opts) => invoke('activity:list', opts),
    exportCsv: (opts) => invoke('activity:export', opts),
  },
});
