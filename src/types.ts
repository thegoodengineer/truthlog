/**
 * A single recorded terminal command execution.
 */
export interface Execution {
  id: string;
  command: string;
  cwd: string | undefined;
  /** undefined = unknown (shell integration reported no exit code) */
  exitCode: number | undefined;
  startedAt: number;
  endedAt: number | undefined;
  output: string;
  truncated: boolean;
}
