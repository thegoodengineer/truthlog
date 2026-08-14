import * as vscode from 'vscode';
import * as crypto from 'crypto';
import type { Execution } from './types';

export interface RecorderCallbacks {
  onExecutionRecorded(execution: Execution): void;
}

interface PendingExecution {
  id: string;
  command: string;
  cwd: string | undefined;
  /** Needed to finalize this execution if its terminal closes while it runs. */
  terminal: vscode.Terminal;
  startedAt: number;
  chunks: string[];
  bytes: number;
  truncated: boolean;
  maxBytes: number;
  /** Resolves once execution.read() has been fully drained. */
  readDone: Promise<void>;
}

function getMaxOutputBytes(): number {
  const value = vscode.workspace.getConfiguration('truthlog').get<number>('maxOutputBytes', 102400);
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 102400;
}

/**
 * The largest cut point at or below `maxBytes` that does not land inside a
 * multi-byte UTF-8 sequence. Cutting a byte budget blindly splits whatever
 * character straddles the boundary, and decoding half a sequence yields U+FFFD
 * (the replacement character): a byte that was never in the command's output.
 * Backing up over continuation bytes (10xxxxxx) lands on a character boundary,
 * so the retained text is always a true prefix of what the command printed.
 */
function utf8BoundaryBefore(buffer: Buffer, maxBytes: number): number {
  let end = Math.min(maxBytes, buffer.length);
  if (end >= buffer.length) {
    return end;
  }
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) {
    end--;
  }
  return end;
}

/**
 * Takes the longest prefix of `chunk` that fits in `maxBytes` UTF-8 bytes
 * without splitting a character. Exported for tests.
 */
export function sliceUtf8(chunk: string, maxBytes: number): string {
  if (maxBytes <= 0) {
    return '';
  }
  const buffer = Buffer.from(chunk, 'utf8');
  if (buffer.length <= maxBytes) {
    return chunk;
  }
  return buffer.subarray(0, utf8BoundaryBefore(buffer, maxBytes)).toString('utf8');
}

/**
 * Appends `chunk` to entry.chunks, respecting entry.maxBytes (measured in UTF-8
 * bytes, since maxOutputBytes is a byte budget, not a character-count budget).
 * Sets entry.truncated once the budget is exceeded and stops storing further text.
 */
function appendCapped(entry: PendingExecution, chunk: string): void {
  if (entry.truncated) {
    return;
  }
  const chunkBytes = Buffer.byteLength(chunk, 'utf8');
  if (entry.bytes + chunkBytes <= entry.maxBytes) {
    entry.chunks.push(chunk);
    entry.bytes += chunkBytes;
    return;
  }
  const remaining = entry.maxBytes - entry.bytes;
  if (remaining > 0) {
    const partial = sliceUtf8(chunk, remaining);
    if (partial.length > 0) {
      entry.chunks.push(partial);
      entry.bytes += Buffer.byteLength(partial, 'utf8');
    }
  }
  entry.truncated = true;
}

/**
 * Resolves once `promise` settles, or after `timeoutMs` elapses, whichever
 * comes first - swallowing a rejection either way, since callers only care
 * that the wait ended, not why. Used to bound the wait on `entry.readDone`
 * before finalizing a record: `read()` may never finish (e.g. a
 * backgrounded/detached child process keeping the terminal's output stream
 * open after the shell reports the command ended, or a terminal that's gone
 * by the time its stream is read), and a record that arrives with slightly
 * clipped output beats one that never arrives at all.
 *
 * Exported for tests: forcing a genuine TerminalShellExecution.read() to
 * hang isn't something this test harness can do from outside VS Code's own
 * shell integration implementation, so the bounded-wait behavior itself is
 * regression-tested directly here instead.
 */
export function waitAtMost(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  return Promise.race([
    promise.then(
      () => undefined,
      () => undefined
    ),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

/**
 * Appends one of TruthLog's own diagnostic notes (e.g. "terminal closed
 * before this command finished") unconditionally, bypassing the maxBytes cap
 * that appendCapped enforces for the command's own output. These notes are
 * small, fixed strings explaining an abnormal ending, not more of the
 * command's output competing for the same budget - if the real output already
 * filled entry.maxBytes, the note must still land, or TruthLog silently drops
 * the one piece of information that explains why the record looks the way it
 * does. That is exactly the "silently record nothing and pretend everything
 * is fine" failure this extension exists to avoid.
 */
function appendNote(entry: PendingExecution, note: string): void {
  entry.chunks.push(note);
  entry.bytes += Buffer.byteLength(note, 'utf8');
}

async function drain(execution: vscode.TerminalShellExecution, entry: PendingExecution): Promise<void> {
  try {
    for await (const chunk of execution.read()) {
      appendCapped(entry, chunk);
    }
  } catch (err) {
    // Reading can fail if the terminal is closed mid-command; don't lose what
    // was captured so far, just note the failure in the log.
    appendNote(entry, `\n[TruthLog: error reading output: ${String(err)}]`);
  }
}

/**
 * Wires the Terminal Shell Integration start/end events and buffers raw
 * output per execution. Critical ordering requirement: execution.read() must
 * be consumed starting on the START event, not the END event, or the stream
 * is already gone and output comes back empty.
 */
export function createRecorder(callbacks: RecorderCallbacks): vscode.Disposable[] {
  const pending = new Map<vscode.TerminalShellExecution, PendingExecution>();

  const startSub = vscode.window.onDidStartTerminalShellExecution(
    (e: vscode.TerminalShellExecutionStartEvent) => {
      const entry: PendingExecution = {
        id: crypto.randomUUID(),
        command: e.execution.commandLine.value,
        cwd: e.execution.cwd?.fsPath,
        terminal: e.terminal,
        startedAt: Date.now(),
        chunks: [],
        bytes: 0,
        truncated: false,
        maxBytes: getMaxOutputBytes(),
        readDone: Promise.resolve(),
      };
      // Start consuming immediately; store the drain promise so the END
      // handler can await full drainage before finalizing the record.
      entry.readDone = drain(e.execution, entry);
      pending.set(e.execution, entry);
    }
  );

  const endSub = vscode.window.onDidEndTerminalShellExecution(
    (e: vscode.TerminalShellExecutionEndEvent) => {
      const entry = pending.get(e.execution);
      pending.delete(e.execution);

      void (async () => {
        if (entry) {
          // The END event can fire slightly before the read() async
          // iterable finishes draining; wait for it so output isn't cut off.
          // Bounded, like closeSub's wait below, for the same reason: the
          // shell has already given us a real exit code here, so there is no
          // excuse for a slow-to-drain (or stuck) read() to make this row
          // never appear at all.
          await waitAtMost(entry.readDone, 1000);
        }

        const execution: Execution = {
          id: entry?.id ?? crypto.randomUUID(),
          command: e.execution.commandLine.value,
          cwd: entry?.cwd,
          exitCode: e.exitCode,
          startedAt: entry?.startedAt ?? Date.now(),
          endedAt: Date.now(),
          output: entry ? entry.chunks.join('') : '',
          truncated: entry?.truncated ?? false,
        };

        callbacks.onExecutionRecorded(execution);
      })();
    }
  );

  /**
   * Killing a terminal while a command is still running fires no end event, so
   * without this the execution sits in `pending` forever: never recorded, its
   * buffered output never released. The command ran, printed, and left no row.
   *
   * That is the one outcome this extension exists to prevent, and it is not an
   * exotic case: cancelling a slow build or test run by closing its terminal is
   * ordinary, and it is a common way for an agent to abandon a command that is
   * taking too long. Record what was captured, with exitCode undefined, which
   * already renders as the neutral grey "unknown" row. Saying "this ran and I
   * never saw how it ended" is the honest answer; showing nothing is not.
   */
  const closeSub = vscode.window.onDidCloseTerminal((terminal: vscode.Terminal) => {
    for (const [execution, entry] of [...pending]) {
      if (entry.terminal !== terminal) {
        continue;
      }
      pending.delete(execution);

      void (async () => {
        // Bounded, unlike the end handler's wait: read() may never finish on a
        // terminal that no longer exists, and a record that arrives with
        // slightly clipped output beats one that never arrives at all.
        await Promise.race([
          entry.readDone.catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 1000)),
        ]);

        appendNote(entry, '\n[TruthLog: terminal closed before this command finished; exit code never reported]');

        callbacks.onExecutionRecorded({
          id: entry.id,
          command: entry.command,
          cwd: entry.cwd,
          exitCode: undefined,
          startedAt: entry.startedAt,
          endedAt: Date.now(),
          output: entry.chunks.join(''),
          truncated: entry.truncated,
        });
      })();
    }
  });

  // Nothing is recorded on the way out: the window is going away and a write
  // racing deactivation is not worth the risk. Just release the buffers.
  const pendingCleanup = new vscode.Disposable(() => pending.clear());

  return [startSub, endSub, closeSub, pendingCleanup];
}
