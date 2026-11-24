// The page runs in a browser's tab, or in the window of the desktop app. It is
// the same page in both and asks one thing of the app, which a tab has no need of.

declare global {
  interface Window {
    /** There in the desktop app's window only (its preload script). */
    agenthouseDesktop?: { show(): void };
  }
}

/**
 * Brings the page in front of the user, who clicked a notification of it: a
 * tab by `window.focus()`; the app's window, which may be hidden in the tray
 * where no page can reach it, by the app.
 */
export function comeForward(): void {
  window.focus();
  window.agenthouseDesktop?.show();
}
