import { open } from 'node:fs/promises';
import { MAX_LINE_BYTES } from './tail';

// Read in pieces, giving the event loop back in between: a 10 MB transcript
// must not hold up terminals and API calls while it is parsed.
export const CHUNK_BYTES = 256 * 1024;

/** Lets whatever else waits on the event loop (terminal output, API calls) run before the next piece. */
export const yieldToOthers = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Byte range of one line in its file. */
export type LineRange = [start: number, end: number];

/**
 * One file of lines (a transcript), read from where it left off, one complete
 * line at a time with its byte range. A line that is not complete after
 * `maxLineBytes` is left out whole; the lines after it are where their ranges say.
 */
export class LineReader {
  /** File offset of the first byte not yet handed out as part of a line. */
  private offset = 0;
  private carry = Buffer.alloc(0);
  /** Inside a line that was too long to keep: up to its end, nothing is a line. */
  private skipping = false;
  /** An earlier conversation, read to its end: it no longer grows. */
  done = false;
  started = false;

  constructor(
    readonly path: string,
    private readonly maxLineBytes = MAX_LINE_BYTES,
  ) {}

  async read(onLine: (text: string, range: LineRange) => void): Promise<'read' | 'missing' | 'shrunk'> {
    let handle;
    try {
      handle = await open(this.path, 'r');
    } catch {
      return 'missing';
    }
    try {
      const { size } = await handle.stat();
      let position = this.offset + this.carry.length;
      if (size < position) return 'shrunk';
      while (position < size) {
        const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, size - position));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
        if (!bytesRead) break;
        position += bytesRead;
        const data = this.carry.length ? Buffer.concat([this.carry, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
        let start = 0;
        if (this.skipping) {
          const end = data.indexOf(10);
          start = end === -1 ? data.length : end + 1;
          this.skipping = end === -1;
        }
        for (let newline = data.indexOf(10, start); newline !== -1; newline = data.indexOf(10, start)) {
          const end = newline > start && data[newline - 1] === 13 ? newline - 1 : newline;
          if (end > start) onLine(data.toString('utf8', start, end), [this.offset + start, this.offset + end]);
          start = newline + 1;
        }
        // What is left is the start of a line still to come. Too long, it is dropped, and with it the rest
        // of that line: the offset moves past what was dropped, or every later range would be off by it.
        if (data.length - start > this.maxLineBytes) {
          start = data.length;
          this.skipping = true;
        }
        this.offset += start;
        this.carry = Buffer.from(data.subarray(start));
        await yieldToOthers();
      }
      return 'read';
    } finally {
      await handle.close();
    }
  }
}
