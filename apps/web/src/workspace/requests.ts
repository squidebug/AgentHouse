// What the page asks of the server on the user's word. A refused or failed
// request (a delegate waiting on a dialog, the host away) leaves things as they
// are and says so for a moment, with the server's reason when there is one.
import type { DelegationInfo, LinkKind, ThemeMode } from '@agenthouse/protocol';
import { api, RequestError } from '../api/client';
import { t } from '../strings';
import { createStore } from './store';

/** What was refused or failed last, until it has been shown. */
export const problem = createStore<string | null>(null);

const failed = (label: string) => (error: unknown) => problem.set(error instanceof RequestError ? `${label} · ${error.message}` : label);

export const requests = {
  /** Work for a session delegated under another, from that one. */
  delegate: (parentId: string, childId: string, text: string): void => void api.delegate(parentId, childId, text).catch(failed(t.failure.delegate)),
  /** A delegate's answer handed to the session it works for. */
  deliver: (task: DelegationInfo, header: string): void => void api.deliver(task.id, header).catch(failed(t.failure.deliver)),
  /** A session placed under another (grouped, or delegated to), or back at the top (null). */
  link: (childId: string, parentId: string | null, kind?: LinkKind): void => void api.link(childId, parentId, kind).catch(failed(t.failure.link)),
  end: (sessionId: string): Promise<unknown> => api.end(sessionId).catch(failed(t.failure.end)),
  remove: (sessionId: string): void => void api.remove(sessionId).catch(failed(t.failure.remove)),
  removeAll: (sessionIds: string[]): void => void Promise.all(sessionIds.map((id) => api.remove(id))).catch(failed(t.failure.remove)),
  /** An ended session started again where its conversation stopped; whether it did. */
  resume: (sessionId: string, theme: ThemeMode): Promise<boolean> =>
    api.resume(sessionId, theme).then(
      () => true,
      (error: unknown) => {
        failed(t.failure.resume)(error);
        return false;
      },
    ),
  /** The sessions started outside AgentHouse are watched, or not: the server keeps it and tells every page. */
  watchExternal: (on: boolean): void => void api.watchExternal(on).catch(failed(t.failure.setting)),
};
