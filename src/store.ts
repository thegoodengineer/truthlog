import * as vscode from 'vscode';
import type { Execution } from './types';

const STORAGE_KEY = 'truthlog.executions';

/**
 * How long a write may sit queued. Short enough that a crash loses at most
 * this much, long enough that a burst of commands collapses into one write.
 */
const PERSIST_DEBOUNCE_MS = 1000;

function getMaxEntries(): number {
  const value = vscode.workspace.getConfiguration('truthlog').get<number>('maxEntries', 50);
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 50;
}

function isExecution(value: unknown): value is Execution {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const e = value as Record<string, unknown>;
  return (
    typeof e.id === 'string' &&
    typeof e.command === 'string' &&
    (e.cwd === undefined || typeof e.cwd === 'string') &&
    (e.exitCode === undefined || typeof e.exitCode === 'number') &&
    typeof e.startedAt === 'number' &&
    (e.endedAt === undefined || typeof e.endedAt === 'number') &&
    typeof e.output === 'string' &&
    typeof e.truncated === 'boolean'
  );
}

/**
 * Holds recorded executions in memory, newest first, persisted to
 * workspaceState so history survives a window reload. Enforces
 * truthlog.maxEntries on every insert. Per-command byte capping
 * (truthlog.maxOutputBytes) happens upstream in recorder.ts while streaming,
 * so this store never has to truncate an already-buffered giant string.
 */
export class ExecutionStore {
  private executions: Execution[];
  private persistTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChange = this._onDidChange.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly onWarning?: (message: string) => void
  ) {
    this.executions = this.loadPersisted();
  }

  /**
   * Memento.get<T>() is a compile-time cast, not a runtime check: it returns
   * whatever is actually stored under the key, however it got there
   * (corrupted state, a Settings Sync merge conflict, a future version of
   * TruthLog changing the Execution shape and the user downgrading, ...).
   * Every store method below assumes an array of well-formed Executions, so
   * trusting that blindly would let a single corrupt read crash the sidebar
   * the moment the tree view renders. Validate instead, and if it doesn't
   * hold up, reset to empty and say so - the same "don't pretend, don't
   * crash" rule this codebase already applies elsewhere (see
   * checkShellIntegrationEnabled in extension.ts).
   */
  private loadPersisted(): Execution[] {
    const raw = this.context.workspaceState.get<unknown>(STORAGE_KEY, []);
    if (Array.isArray(raw) && raw.every(isExecution)) {
      return raw;
    }
    this.onWarning?.(
      `WARNING truthlog.executions in workspaceState was not a valid array of executions ` +
        `(got ${JSON.stringify(raw)?.slice(0, 200)}); history has been reset to empty.`
    );
    return [];
  }

  getAll(): readonly Execution[] {
    return this.executions;
  }

  getById(id: string): Execution | undefined {
    return this.executions.find((e) => e.id === id);
  }

  add(execution: Execution): void {
    // Not unshift: the recorder finalizes an execution only after its output
    // stream has finished draining, so records arrive in drain-completion
    // order, which is neither the order the commands ran in nor the order
    // they finished in. Two terminals working at once are enough to put an
    // older command above a newer one. Insert by start time so the list means
    // what the view claims it means, newest first, and so trimming to
    // maxEntries drops the genuinely oldest entry.
    const index = this.executions.findIndex((e) => e.startedAt <= execution.startedAt);
    if (index === -1) {
      this.executions.push(execution);
    } else {
      this.executions.splice(index, 0, execution);
    }
    const max = getMaxEntries();
    if (this.executions.length > max) {
      this.executions.length = max;
    }
    this.schedulePersist();
    this._onDidChange.fire();
  }

  clear(): void {
    this.executions = [];
    // Not debounced: clearing is a deliberate, rare, user-initiated act, and
    // "I cleared it" should be true on disk immediately rather than a second
    // later.
    void this.flush();
    this._onDidChange.fire();
  }

  /**
   * Queues a write, at most one per PERSIST_DEBOUNCE_MS.
   *
   * persist() serializes the whole history, and every entry carries its full
   * captured output, so with the defaults a write is up to roughly 5 MB
   * (maxEntries 50 x maxOutputBytes 102400). Doing that on the synchronous
   * path of every recorded command means the cost scales with the entire
   * history rather than with the one new entry, on a path that runs constantly
   * while you work.
   *
   * If a write is already queued, this deliberately does not restart the
   * timer. A trailing debounce that resets on every change would starve
   * persistence during a burst of commands, which is exactly when there is
   * most to lose. This way a burst costs one write, and no change waits longer
   * than the interval.
   */
  private schedulePersist(): void {
    if (this.persistTimer !== undefined) {
      return;
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      void this.persist();
    }, PERSIST_DEBOUNCE_MS);
  }

  /** Cancels any queued write and persists now. */
  async flush(): Promise<void> {
    if (this.persistTimer !== undefined) {
      clearTimeout(this.persistTimer);
      this.persistTimer = undefined;
    }
    await this.persist();
  }

  /**
   * Registered in activate()'s subscriptions so a queued write is not lost to
   * a window closing or an extension update in the second after a command
   * finished.
   */
  dispose(): void {
    void this.flush();
  }

  private async persist(): Promise<void> {
    await this.context.workspaceState.update(STORAGE_KEY, this.executions);
  }
}
