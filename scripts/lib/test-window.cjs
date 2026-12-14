// A BrowserWindow with a <webview> must be on screen for the guest to draw. Keep it
// transparent and click-through during headless Mac checks. --show is still interactive.
function present(win, show) {
  if (!show && process.platform === 'darwin') {
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    // An occluded guest still needs a compositor frame after navigation. Otherwise its first
    // scroll can remain undelivered and capturePage can return an empty image.
    win.webContents.on('did-attach-webview', (_, guest) => {
      guest.setBackgroundThrottling(false);
      guest.on('did-finish-load', () => {
        if (!guest.isDestroyed()) guest.invalidate();
      });
    });
  }
  win.showInactive();
}

module.exports = { present };
