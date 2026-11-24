// The Node that runs this process, and how AgentHouse starts another of its own
// scripts on it. Started with `pnpm start` it is a node of the user's. Inside
// the desktop app it is Electron's own: the app's exe, which runs a script as
// Node does only while ELECTRON_RUN_AS_NODE is in its environment, and opens the
// app otherwise. That variable is for AgentHouse's own scripts (the session
// host, the relay) and for nothing else: a program of the user's that is itself
// an Electron app, such as an editor started from a session, would run as node
// with it.

/** What makes Electron's exe run a script as Node does. */
export const RUN_AS_NODE = 'ELECTRON_RUN_AS_NODE';

/** What tells a process's runtime: `process` itself, or a stand-in for it in a test. */
export interface Runtime {
  execPath: string;
  versions: { node: string; electron?: string | undefined };
}

/** Whether the runtime is the Node inside Electron; it says so as the app and as node alike. */
export function inElectron(runtime: Runtime = process): boolean {
  return typeof runtime.versions.electron === 'string';
}

/**
 * The program that runs a script of AgentHouse's own on this runtime, and what
 * its environment needs for that besides. The one place that takes the app's
 * exe for a node.
 */
export function ownNode(runtime: Runtime = process): { file: string; env: Record<string, string> } {
  return { file: runtime.execPath, env: inElectron(runtime) ? { [RUN_AS_NODE]: '1' } : {} };
}
