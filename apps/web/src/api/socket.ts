// A socket to the server that is kept open: the one way the page follows anything (its events, a
// conversation, a terminal). Free of the page: what opens a socket and what waits are handed in.

/** A lost socket is tried again after this long at first, */
export const RETRY_FIRST_MS = 500;
/** and after twice as long each time it fails again, up to this. */
export const RETRY_MOST_MS = 8000;

export interface Followed<Message> {
  /** A message of the server's, in the order they came. */
  message(message: Message): void;
  /** A socket is up: the first, or another after one was lost. What the server must know of this page is said here, each time. */
  opened?(): void;
  /** The socket is gone, and another is tried. */
  lost?(): void;
}

export interface Following {
  /** Sends over the socket that is up. Without one the message is dropped and false comes back: what matters is said again in `opened`. */
  send(message: unknown): boolean;
  /** Ends it: the socket is closed, none is opened again, and nothing more is told. */
  stop(): void;
}

/** Runs `then` after a while, and returns how to call that off. */
export type Wait = (ms: number, then: () => void) => () => void;

const later: Wait = (ms, then) => {
  const timer = setTimeout(then, ms);
  return () => clearTimeout(timer);
};

/**
 * Follows what the server sends over a socket, and opens another whenever one is lost (the server
 * restarts, the machine slept): after half a second at first, then twice as long each time, eight
 * seconds at most, and from half a second again once one has opened. Messages are JSON, both ways.
 */
export function followSocket<Message>(open: () => WebSocket, on: Followed<Message>, wait: Wait = later): Following {
  let socket: WebSocket | null = null;
  let callOff = () => {};
  let delay = RETRY_FIRST_MS;
  let stopped = false;

  const connect = () => {
    const ws = open();
    socket = ws;
    ws.onopen = () => {
      delay = RETRY_FIRST_MS;
      if (!stopped) on.opened?.();
    };
    ws.onmessage = (event) => {
      // What was on its way when the following stopped is told to nobody.
      if (!stopped) on.message(JSON.parse(String(event.data)) as Message);
    };
    ws.onclose = () => {
      if (stopped) return;
      on.lost?.();
      callOff = wait(delay, connect);
      delay = Math.min(delay * 2, RETRY_MOST_MS);
    };
  };
  connect();

  return {
    send(message) {
      if (stopped || !socket || socket.readyState !== socket.OPEN) return false;
      socket.send(JSON.stringify(message));
      return true;
    },
    stop() {
      stopped = true;
      callOff();
      socket?.close();
    },
  };
}
