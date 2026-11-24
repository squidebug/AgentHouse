// What the page finds in the app's window that a browser's tab does not have:
// one way to ask the app to bring that window to the front. A page cannot do it
// itself for a window that is hidden in the tray, and it asks when the user
// clicks a notification. Nothing of Node or of Electron reaches the page.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('agenthouseDesktop', { show: () => ipcRenderer.send('agenthouse:show') });
