import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Snackbar, Typography } from '@mui/material';
import { useColorScheme } from '@mui/material/styles';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionInfo, StatusValue, ThemeMode } from '@agenthouse/protocol';
import { useEnv } from './api/hooks';
import { Composer } from './components/Composer';
import { CopyCommand } from './components/CopyCommand';
import { Dashboard } from './components/Dashboard';
import { statusText } from './components/Details';
import { Graph } from './components/Graph';
import { LaunchDialog } from './components/LaunchDialog';
import { PaneGrid } from './components/PaneGrid';
import { SessionTree } from './components/SessionTree';
import { TopBar } from './components/TopBar';
import { Usage } from './components/Usage';
import { t } from './strings';
import { v } from './theme/tokens';
import { loadScreen, saveScreen, type Screen } from './workspace/dashboard';
import { makeDnd } from './workspace/dnd';
import { finished, loadNotifyDone, saveNotifyDone, statusesOf } from './workspace/notify';
import { problem, requests } from './workspace/requests';
import { isModeShortcut, paneModes, shownMode, switchedMode } from './workspace/state';
import { dispatch, launched, live, onSessions, startPage, workspace } from './workspace/stores';
import { useLive, useStore, useWorkspace } from './workspace/use';

export function App() {
  const { mode, systemMode, setMode } = useColorScheme();
  const resolved: ThemeMode = (mode === 'system' ? systemMode : mode) === 'dark' ? 'dark' : 'light';
  const { env, loading: envLoading, refresh: refreshEnv } = useEnv();
  // What to do with every session list as it arrives; set further down, once what it needs is there.
  const arrived = useRef<(list: SessionInfo[]) => void>(() => {});
  useEffect(() => onSessions((list) => arrived.current(list)), []);
  // The server is listened to, and the layout kept for a reload, for as long as the workspace is up.
  useEffect(() => startPage(), []);
  const { sessions, byId, limits, links, delegations, external, connected, asking, folders, delegates, drop } = useLive((all) => all);
  const state = useWorkspace((all) => all);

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

  // One function for as long as the page lives, reading the newest list: nothing is redrawn just because
  // the list was replaced. Whoever shows a session is redrawn with it anyway.
  const byIdRef = useRef(byId);
  byIdRef.current = byId;
  const sessionById = useCallback((id: string) => byIdRef.current.get(id), []);

  // Sessions waiting for an approval or an answer are counted in the tab title and on the bell, and
  // announced by a notification while the tab is in the background.
  useEffect(() => {
    document.title = asking.length ? `(${asking.length}) ${t.appName}` : t.appName;
  }, [asking.length]);
  // One notification per session: the next takes the place of the last one, closed first so that it shows again.
  const notes = useRef(new Map<string, Notification>());
  const announce = useCallback(
    (session: SessionInfo, body: string) => {
      if (document.visibilityState === 'visible' || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      notes.current.get(session.id)?.close();
      const note = new Notification(session.title, { body, tag: session.id });
      notes.current.set(session.id, note);
      note.onclick = () => {
        window.focus();
        openSession(session.id);
        note.close();
      };
    },
    [openSession],
  );
  const announced = useRef(new Map<string, number>());
  useEffect(() => {
    for (const session of asking) {
      if (announced.current.get(session.id) === session.status.at) continue;
      announced.current.set(session.id, session.status.at);
      announce(session, statusText(session.status));
    }
  }, [asking, announce]);

  // Finished work is announced the same way, for a user who asked for that (the bell's switch). Told
  // from one list to the next as they arrive, not from what is drawn, which may skip a list.
  const [notifyDone, setNotifyDone] = useState(() => loadNotifyDone());
  const statuses = useRef(new Map<string, StatusValue>());
  arrived.current = (list) => {
    const done = finished(statuses.current, list);
    statuses.current = statusesOf(list);
    if (!notifyDone) return;
    // How it ended, when not simply done: 오류 · rate_limit, 대기 · 중단됨.
    for (const session of done) announce(session, session.status.error || session.status.reason ? statusText(session.status) : t.workDone);
  };

  // Ctrl+`: the active pane between its terminal and its conversation, from anywhere on the page.
  // Taken before the terminal sees it, so it never reaches the CLI.
  const shown = useRef(screen);
  shown.current = screen;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Under another screen no pane is in sight to switch.
      if (!isModeShortcut(event) || shown.current !== 'workspace') return;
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

  const activePane = state.panes.find((p) => p.id === state.active);
  const activeSession = activePane ? byId.get(activePane.sessionId) : undefined;
  const noCli = env?.messages.find((m) => m.id === 'ENV_NO_CLI');

  // What the server refused or could not do, said for a moment.
  const failure = useStore(problem, (said) => said);
  // What a drop asks of the server is asked the way a button or a menu asks the same.
  const dnd = makeDnd(state, dispatch, drop, { onUnlink: (childId) => requests.link(childId, null), onDelegate: requests.delegate });

  const endSession = async (session: SessionInfo) => {
    setEnding(null);
    await requests.end(session.id);
  };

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
        limits={limits}
        env={env}
        envLoading={envLoading}
        refreshEnv={() => refreshEnv().catch(() => {})}
        mode={resolved}
        onToggleMode={() => setMode(resolved === 'dark' ? 'light' : 'dark')}
        waiting={asking}
        onOpenSession={openSession}
        notifyDone={notifyDone}
        onNotifyDone={(on) => {
          setNotifyDone(on);
          saveNotifyDone(on);
        }}
        external={external}
        // The server keeps it and tells every page: the switch moves when that comes back.
        onExternal={requests.watchExternal}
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
          <SessionTree
            sessions={sessions}
            links={links}
            onLink={requests.link}
            state={state}
            dispatch={dispatch}
            dnd={dnd}
            onNew={() => setLaunchOpen(true)}
            onEnd={(id) => setEnding(byId.get(id) ?? null)}
            // The same session comes back, shown like one just started: in the pane that has it, else in a new one.
            onResume={(id) => void requests.resume(id, resolved).then((resumed) => resumed && dispatch({ type: 'openNew', sessionId: id }))}
            onRemove={requests.remove}
            onRemoveEnded={(list) => setRemoving({ open: true, list })}
          />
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
            <PaneGrid
              state={state}
              dispatch={dispatch}
              dnd={dnd}
              sessionById={sessionById}
              mode={resolved}
              windowsBuild={env?.windowsBuild ?? null}
              onNew={() => setLaunchOpen(true)}
              links={links}
              delegations={delegations}
              onDelegate={requests.delegate}
              onDeliver={requests.deliver}
            />
            <Composer state={state} dispatch={dispatch} dnd={dnd} sessionById={sessionById} activeSession={activeSession} delegates={delegates} />
          </Box>
        </Box>
        {screen !== 'workspace' && (
          // Over the workspace, with the page's own face: whatever lies under it is covered.
          <Box sx={{ position: 'absolute', inset: 0, overflowY: 'auto', scrollbarWidth: 'thin', bgcolor: v.bg }}>
            {screen === 'dashboard' && <Dashboard sessions={sessions} links={links} limits={limits} onOpen={openSession} onNew={() => setLaunchOpen(true)} />}
            {screen === 'graph' && <Graph sessions={sessions} links={links} delegations={delegations} onOpen={openSession} onOpenAgent={openAgent} />}
            {screen === 'usage' && <Usage limits={limits} />}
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
