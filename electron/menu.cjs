// App menu. Hidden on Windows/Linux (press Alt to show it) but its shortcuts always work,
// even while you're typing inside a Muse pane. Shortcuts use Shift so they don't clash with Muse's own.
const { Menu, shell, app } = require('electron');

function buildMenu({ send, isDev }) {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Add Account Slot', accelerator: 'CmdOrCtrl+Shift+N', click: () => send('add-slot') },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('settings') },
        { type: 'separator' },
        { label: 'Open Data Folder', click: () => shell.openPath(app.getPath('userData')) },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Dashboard', accelerator: 'CmdOrCtrl+Shift+D', click: () => send('tab:dashboard') },
        { label: 'Panes', accelerator: 'CmdOrCtrl+Shift+P', click: () => send('tab:panes') },
        { label: 'Flows', accelerator: 'CmdOrCtrl+Shift+F', click: () => send('tab:flows') },
        { label: 'Focus Broadcast Box', accelerator: 'CmdOrCtrl+Shift+B', click: () => send('broadcast') },
        { label: 'Refresh Sign-in Status', accelerator: 'CmdOrCtrl+Shift+R', click: () => send('refresh') },
        { label: 'Lock Now', accelerator: 'CmdOrCtrl+Shift+L', click: () => send('lock') },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(isDev ? [{ role: 'toggleDevTools' }] : []),
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

module.exports = { buildMenu };
