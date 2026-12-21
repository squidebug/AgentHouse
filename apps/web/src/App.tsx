import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Snackbar, Typography } from '@mui/material';
import { useColorScheme } from '@mui/material/styles';
import { useCallback, useEffect, useState } from 'react';
import type { SessionInfo, ThemeMode } from '@agenthouse/protocol';
import { useEnv } from './api/hooks';
import { Composer } from './components/frame/Composer';
import { CopyCommand } from './components/parts/CopyCommand';
import { Dashboard } from './components/screens/Dashboard';
import { Graph } from './components/screens/Graph';
import { LaunchDialog } from './components/dialogs/LaunchDialog';
import { PaneGrid } from './components/frame/PaneGrid';
import { SessionTree } from './components/frame/SessionTree';
import { TopBar } from './components/frame/TopBar';
import { Usage } from './components/screens/Usage';
import { t } from './strings';
import { v } from './theme/tokens';
import { useAnnouncements } from './workspace/announce';
import { loadScreen, saveScreen, type Screen } from './workspace/dashboard';
import { loadNotifyDone, saveNotifyDone } from './workspace/notify';
import { problem, requests } from './workspace/requests';
import { useModeShortcut } from './workspace/shortcut';
import { dispatch, launched, live, startPage } from './workspace/stores';
import { useLive, useStore } from './workspace/use';

export function App() {
  const { mode, systemMode, setMode } = useColorScheme();
  const resolved: ThemeMode = (mode === 'system' ? systemMode : mode) === 'dark' ? 'dark' : 'light';
  const { env, loading: envLoading, refresh: refreshEnv } = useEnv();
  const connected = useLive((all) => all.connected);
  // Where sessions ran before, the latest first: what the launcher offers for a new one.
  const folders = useLive((all) => all.folders);

  const [launchOpen, setLaunchOpen] = useState(false);
  const [ending, setEnding] = useState<SessionInfo | null>(null);
  // Ended sessions to take off the list at once, after a yes.
  const [removing, setRemoving] = useState<{ open: boolean; list: SessionInfo[] }>({ open: false, list: [] });

  // What shows under the top bar: the workspace, or another screen laid over it (the dashboard, the graph, the plan's usage).
  const [screen, setScreen] = useState<Screen>(() => loadScreen());
  useEffect(() => saveScreen(screen), [screen]);
  // A session asked for from outside the workspace (the bell, a notification, a card of the dashboard, a node of the graph) shows there.
  const openSession = useCallback((sessionId: string) => {
    dispatch({ type: 'open', sessionId });
    setScreen('workspace');
  }, []);
  // A sub-agent asked for there shows as it does from the tree: its session's flow, with it pointed out.
  const openAgent = useCallback((sessionId: string, agentId: string) => {
    dispatch({ type: 'open', sessionId, mode: 'flow', focusAgent: agentId });
    setScreen('workspace');
  }, []);

  // Who waits for the user is announced while they look elsewhere, and with the bell's switch on,
  // work that ended. Listening before the server is, so that no list is missed.
  const [notifyDone, setNotifyDone] = useState(() => loadNotifyDone());
  useAnnouncements(notifyDone, openSession);
  // The server is listened to, and the layout kept for a reload, for as long as the workspace is up.
  useEffect(() => startPage(), []);
  useModeShortcut(screen === 'workspace');

  const noCli = env?.messages.find((m) => m.id === 'ENV_NO_CLI');

  // What the server refused or could not do, said for a moment.
  const failure = useStore(problem, (said) => said);

  const endSession = async (session: SessionInfo) => {
    setEnding(null);
    await requests.end(session.id);
  };
  // What the tree asks for: the same functions from one draw to the next, so its rows are not drawn again for them.
  const openLauncher = useCallback(() => setLaunchOpen(true), []);
  const askToEnd = useCallback((id: string) => setEnding(live.get().byId.get(id) ?? null), []);
  // The same session comes back, shown like one just started: in the pane that has it, else in a new one.
  const resume = useCallback((id: string) => void requests.resume(id, resolved).then((resumed) => resumed && dispatch({ type: 'openNew', sessionId: id })), [resolved]);
  const askToRemove = useCallback((list: SessionInfo[]) => setRemoving({ open: true, list }), []);

  return (
    <Box
      onDragOver={() => dispatch({ type: 'clearOver' })}
      onDragEnd={() => dispatch({ type: 'dragEnd' })}
      // Side by side (a window wide enough), the page is the window: the tree and the panes scroll on their
      // own, so a long tree never takes the panes off the screen. Narrower, it is a page that scrolls.
      sx={{ minHeight: '100vh', height: { md: '100vh' }, overflow: { md: 'hidden' }, display: 'flex', flexDirection: 'column', bgcolor: v.bg, color: v.on }}
    >
      <TopBar
        screen={screen}
        onScreen={setScreen}
        env={env}
        envLoading={envLoading}
        refreshEnv={() => refreshEnv().catch(() => {})}
        mode={resolved}
        onToggleMode={() => setMode(resolved === 'dark' ? 'light' : 'dark')}
        onOpenSession={openSession}
        notifyDone={notifyDone}
        onNotifyDone={(on) => {
          setNotifyDone(on);
          saveNotifyDone(on);
        }}
      />

      {(!connected || noCli) && (
        <Box role="status" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, m: '12px 16px 0', p: '10px 14px', borderRadius: '12px', bgcolor: v.warnContainer, color: v.onWarnContainer }}>
          <Typography>{connected ? noCli?.text : t.disconnected}</Typography>
          {connected && noCli?.command && <CopyCommand command={noCli.command} />}
        </Box>
      )}

      <Box sx={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <Box
          // Under another screen the workspace stays as it is, out of sight and out of reach, with every
          // pane at its size. Taken out of the layout instead, a terminal would be fitted again to a box
          // without a size (a few cells) and would tell its PTY so.
          inert={screen !== 'workspace'}
          sx={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexWrap: { xs: 'wrap', md: 'nowrap' },
            alignItems: { xs: 'flex-start', md: 'stretch' },
            gap: '12px 20px',
            p: '12px 16px 16px',
            visibility: screen === 'workspace' ? 'visible' : 'hidden',
          }}
        >
          <SessionTree onNew={openLauncher} onEnd={askToEnd} onResume={resume} onRemoveEnded={askToRemove} />
          <Box
            component="main"
            sx={{
              minWidth: 0,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
              // Its scrollbar has its place whether it shows or not: a draft growing in the composer must
              // not narrow the panes, which would resize every terminal.
              overflowY: { md: 'auto' },
              scrollbarGutter: { md: 'stable' },
              scrollbarWidth: 'thin',
              // What scrolls cuts off whatever is outside it: the padding is room for the panes' shadows and
              // the active pane's outline. The margin takes the room back and the basis grows by as much
              // (560 + 2 × (12 - 3)), so the panes are exactly as wide as they were with 3px of it.
              flex: { xs: '999 1 560px', md: '999 1 578px' },
              p: { md: '12px' },
              m: { md: '-12px' },
            }}
          >
            <PaneGrid mode={resolved} windowsBuild={env?.windowsBuild ?? null} onNew={openLauncher} />
            <Composer />
          </Box>
        </Box>
        {screen !== 'workspace' && (
          // Over the workspace, with the page's own face: whatever lies under it is covered.
          <Box sx={{ position: 'absolute', inset: 0, overflowY: 'auto', scrollbarWidth: 'thin', bgcolor: v.bg }}>
            {screen === 'dashboard' && <Dashboard onOpen={openSession} onNew={openLauncher} />}
            {screen === 'graph' && <Graph onOpen={openSession} onOpenAgent={openAgent} />}
            {screen === 'usage' && <Usage />}
          </Box>
        )}
      </Box>

      <LaunchDialog
        open={launchOpen}
        env={env}
        folders={folders}
        mode={resolved}
        onClose={() => setLaunchOpen(false)}
        onLaunched={(session) => {
          launched(session);
          dispatch({ type: 'openNew', sessionId: session.id });
          // Started from the dashboard too, a new session shows where it is worked with.
          setScreen('workspace');
          // Asked once, right after the user starts a session: approval requests notify from then on.
          if (typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
        }}
      />

      <Dialog open={Boolean(ending)} onClose={() => setEnding(null)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ fontSize: 18, fontWeight: 600 }}>{t.endSession}</DialogTitle>
        <DialogContent>
          <Typography>{ending?.title}</Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button color="inherit" onClick={() => setEnding(null)}>
            {t.cancel}
          </Button>
          <Button variant="contained" color="error" onClick={() => ending && endSession(ending)}>
            {t.endSession}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={removing.open} onClose={() => setRemoving((current) => ({ ...current, open: false }))} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ fontSize: 18, fontWeight: 600 }}>{t.removeEnded(removing.list.length)}</DialogTitle>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button color="inherit" onClick={() => setRemoving((current) => ({ ...current, open: false }))}>
            {t.cancel}
          </Button>
          <Button
            variant="contained"
            color="error"
            onClick={() => {
              setRemoving((current) => ({ ...current, open: false }));
              requests.removeAll(removing.list.map((session) => session.id));
            }}
          >
            {t.removeAll}
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar open={Boolean(failure)} message={failure} autoHideDuration={6000} onClose={() => problem.set(null)} anchorOrigin={{ vertical: 'top', horizontal: 'center' }} />
    </Box>
  );
}
