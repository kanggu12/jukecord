/**
 * Output whose reader went away: a command piped into `head` or a pager that stops reading, a `tee` that ended. Node
 * says so as an 'error' of the stream (EPIPE), and an 'error' nobody listens to ends the process with a trace of twenty
 * lines. Every Unix tool ends quietly there instead; jukecord's command and server do too.
 */

// What a write to an output nobody reads any more ends with: the pipe's own error (EOF on Windows), and a write to the
// stream Node has closed after it.
const GONE = new Set(['EPIPE', 'EOF', 'ERR_STREAM_DESTROYED']);

/** Whether an error of an output stream only says its reader went away. */
export function readerGone(error: unknown): boolean {
  return GONE.has(String((error as { code?: unknown } | null)?.code));
}

/**
 * Listens for the errors of stdout and stderr: one that says the reader went away is let go (what is still written
 * there is dropped by Node, and the process goes on to its end, with its own exit code); any other is thrown, ending
 * the process as an error nobody listened to did before.
 */
export function quietWhenReaderGoes(
  streams: readonly NodeJS.WritableStream[] = [process.stdout, process.stderr],
): void {
  for (const stream of streams) {
    stream.on('error', (error: unknown) => {
      if (readerGone(error)) return;
      throw error;
    });
  }
}
