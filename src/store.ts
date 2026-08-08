import * as vscode from 'vscode';
import type { Execution } from './types';

const STORAGE_KEY = 'truthlog.executions';

function getMaxEntries(): number {
  const value = vscode.workspace.getConfiguration('truthlog').get<number>('maxEntries', 50);
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 50;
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
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChange = this._onDidChange.event;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.executions = context.workspaceState.get<Execution[]>(STORAGE_KEY, []);
  }

  getAll(): readonly Execution[] {
    return this.executions;
  }

  getById(id: string): Execution | undefined {
    return this.executions.find((e) => e.id === id);
  }

  add(execution: Execution): void {
    this.executions.unshift(execution);
    const max = getMaxEntries();
    if (this.executions.length > max) {
      this.executions.length = max;
    }
    void this.persist();
    this._onDidChange.fire();
  }

  clear(): void {
    this.executions = [];
    void this.persist();
    this._onDidChange.fire();
  }

  private async persist(): Promise<void> {
    await this.context.workspaceState.update(STORAGE_KEY, this.executions);
  }
}
