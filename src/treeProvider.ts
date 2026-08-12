import * as vscode from 'vscode';
import type { Execution } from './types';
import type { ExecutionStore } from './store';

/**
 * Sidebar tree: a flat, newest-first list of recorded executions. Colour
 * coding (green/red/neutral) comes from ThemeIcon + ThemeColor pairs so it
 * adapts to the user's theme instead of hardcoded hex colours.
 */
export class TruthLogTreeProvider implements vscode.TreeDataProvider<Execution> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private failuresOnly = false;

  constructor(private readonly store: ExecutionStore) {
    this.store.onDidChange(() => this._onDidChangeTreeData.fire());
  }

  toggleFailuresOnly(): void {
    this.failuresOnly = !this.failuresOnly;
    this._onDidChangeTreeData.fire();
  }

  isFailuresOnly(): boolean {
    return this.failuresOnly;
  }

  getTreeItem(element: Execution): vscode.TreeItem {
    const item = new vscode.TreeItem(truncateLabel(element.command));
    item.description = describeExecution(element);
    item.iconPath = iconFor(element);
    item.tooltip = tooltipFor(element);
    item.contextValue = statusOf(element);
    item.command = {
      command: 'truthlog.openOutput',
      title: 'TruthLog: Open Output',
      arguments: [element.id],
    };
    return item;
  }

  getChildren(element?: Execution): vscode.ProviderResult<Execution[]> {
    if (element) {
      return []; // flat list, no nesting
    }
    const all = this.store.getAll();
    // Only genuine failures: an unknown exit code is not evidence of failure,
    // and showing it under a "failures only" filter would be the kind of
    // confident-but-wrong claim this extension exists to catch.
    return this.failuresOnly ? all.filter((e) => statusOf(e) === 'fail') : all.slice();
  }
}

function truncateLabel(command: string, max = 80): string {
  const oneLine = command.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

function describeExecution(e: Execution): string {
  const exitText = e.exitCode === undefined ? 'unknown' : String(e.exitCode);
  const durationText = e.endedAt !== undefined ? formatDuration(e.endedAt - e.startedAt) : 'running…';
  const truncatedText = e.truncated ? ' · truncated' : '';
  return `exit ${exitText} · ${durationText}${truncatedText}`;
}

function formatDuration(ms: number): string {
  if (ms < 1000) {
    return `${ms}ms`;
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

function statusOf(e: Execution): 'pass' | 'fail' | 'unknown' {
  if (e.exitCode === undefined) {
    return 'unknown';
  }
  return e.exitCode === 0 ? 'pass' : 'fail';
}

function iconFor(e: Execution): vscode.ThemeIcon {
  switch (statusOf(e)) {
    case 'pass':
      return new vscode.ThemeIcon('pass', new vscode.ThemeColor('testing.iconPassed'));
    case 'fail':
      return new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
    case 'unknown':
      return new vscode.ThemeIcon('question', new vscode.ThemeColor('testing.iconQueued'));
  }
}

function tooltipFor(e: Execution): string {
  const lines = [
    e.command,
    `cwd: ${e.cwd ?? 'unknown'}`,
    `exit code: ${e.exitCode === undefined ? 'unknown' : e.exitCode}`,
    `started: ${new Date(e.startedAt).toLocaleString()}`,
  ];
  if (e.truncated) {
    lines.push('(output truncated at truthlog.maxOutputBytes)');
  }
  return lines.join('\n');
}
