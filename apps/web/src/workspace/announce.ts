// What the page tells the user about while they look elsewhere: who waits for
// them, in the tab's title and as a notification, and (when they asked for it)
// work that ended. Which sessions those are is notify.ts's to say.
import { useCallback, useEffect, useRef } from 'react';
import type { SessionInfo, StatusValue } from '@agenthouse/protocol';
import { statusText } from '../components/parts/Details';
import { comeForward } from '../desktop';
import { t } from '../strings';
import { finished, statusesOf } from './notify';
import { onSessions } from './stores';
import { useLive } from './use';

/**
 * Announces the sessions that wait for an approval or an answer, and with `notifyDone` the ones
 * whose work ended. A click on a notification shows its session (`onOpen`).
 */
export function useAnnouncements(notifyDone: boolean, onOpen: (sessionId: string) => void): void {
  const asking = useLive((all) => all.asking);
  // How many wait is in the tab's title.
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
        comeForward();
        onOpen(session.id);
        note.close();
      };
    },
    [onOpen],
  );
  // A session is announced once for each time it comes to wait.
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
  const wanted = useRef(notifyDone);
  wanted.current = notifyDone;
  const statuses = useRef(new Map<string, StatusValue>());
  useEffect(
    () =>
      onSessions((list) => {
        const done = finished(statuses.current, list);
        statuses.current = statusesOf(list);
        if (!wanted.current) return;
        // How it ended, when not simply done: 오류 · rate_limit, 대기 · 중단됨.
        for (const session of done) announce(session, session.status.error || session.status.reason ? statusText(session.status) : t.workDone);
      }),
    [announce],
  );
}
