/**
 * The temporary `.part` file a download streams into, opened so that a signal
 * handler can discard it synchronously.
 *
 * A signal handler that exits right away cannot wait for a stream's async
 * close, and deleting a file whose handle is still open fails on Windows (the
 * name stays in its directory until the handle closes). The file is therefore
 * opened synchronously, so it exists before any data arrives and its handle is
 * known, and discardDownloadTemp closes that handle synchronously before it
 * removes the file. The stream's later writes and close then never touch the
 * descriptor again, so they cannot reach a file that reused its number.
 */

import fs from "node:fs";
import path from "node:path";

/** Synchronous close of each download temp file this process has open, by absolute path. */
const openTemps = new Map<string, () => void>();

function discardedError(part: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`Download to ${path.basename(part)} was discarded`), {
    code: "ERR_DOWNLOAD_DISCARDED",
  });
}

export interface DownloadTemp {
  stream: fs.WriteStream;
  /** Forget the file once the download has finished or failed (the stream is closed). */
  release: () => void;
}

/** Create `part` (truncating it) and return a write stream on it that discardDownloadTemp can stop. */
export function openDownloadTemp(part: string): DownloadTemp {
  const key = path.resolve(part);
  const fd = fs.openSync(part, "w");
  let closed = false;
  // Node calls write/writev/close with a trailing callback; arguments are passed through as given.
  // biome-ignore lint/suspicious/noExplicitAny: forwards fs's overloaded callback signatures
  type Fn = (...args: any[]) => void;
  const guarded =
    (op: Fn): Fn =>
    (...args) => {
      if (!closed) return op(...args);
      const callback = args.at(-1) as (err: Error | null) => void;
      process.nextTick(callback, discardedError(part));
    };
  const stream = fs.createWriteStream(part, {
    fd,
    fs: {
      open: fs.open,
      write: guarded(fs.write as Fn),
      writev: guarded(fs.writev as Fn),
      close: (handle: number, callback: (err: Error | null) => void) => {
        if (closed) return process.nextTick(callback, null);
        closed = true;
        fs.close(handle, callback);
      },
    },
  });
  openTemps.set(key, () => {
    if (closed) return;
    closed = true;
    try {
      fs.closeSync(fd);
    } catch {
      // already closed by the OS or a failed write: nothing left to release
    }
  });
  return { stream, release: () => openTemps.delete(key) };
}

/**
 * Synchronously close `part` if this process is still writing it, then delete
 * it. Safe in a signal handler that exits right after; the interrupted download
 * fails with ERR_DOWNLOAD_DISCARDED if the process keeps running.
 */
export function discardDownloadTemp(part: string): void {
  const key = path.resolve(part);
  openTemps.get(key)?.();
  openTemps.delete(key);
  try {
    fs.rmSync(part, { force: true });
  } catch {
    // best effort: e.g. an antivirus scanner holding the file on Windows
  }
}
