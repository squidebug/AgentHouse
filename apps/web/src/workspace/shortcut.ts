// The page's one keyboard shortcut. Which key it is, and where it takes a pane,
// is state.ts's to say.
import { useEffect, useRef } from 'react';
import { isModeShortcut, paneModes, shownMode, switchedMode } from './state';
import { dispatch, live, workspace } from './stores';

/**
 * Ctrl+`: the pane that takes the typing, between its terminal and its conversation, from anywhere
 * on the page. Taken before the terminal sees it, so it never reaches the CLI. Not while the
 * workspace is out of sight (`inSight`): under another screen there is no pane to switch.
 */
export function useModeShortcut(inSight: boolean): void {
  const shown = useRef(inSight);
  shown.current = inSight;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isModeShortcut(event) || !shown.current) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const now = workspace.get();
      const pane = now.panes.find((p) => p.id === now.active);
      const session = pane ? live.get().byId.get(pane.sessionId) : undefined;
      if (!pane || !session) return;
      const modes = paneModes(pane, session);
      const next = switchedMode(shownMode(now.paneMode[pane.id], modes), modes);
      if (next) dispatch({ type: 'setMode', paneId: pane.id, mode: next });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}
