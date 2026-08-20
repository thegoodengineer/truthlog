# TruthLog

**AI coding agents frequently misreport terminal results - claiming tests passed when they failed, or a build succeeded when it exited non-zero - so TruthLog records the real exit code and raw output of every terminal command, one glance away from ground truth.**

<!-- TODO: add a screen recording here (media/demo.gif) - sidebar list, a red failing entry,
     click-to-open raw output. Kept as a comment until the file exists, because an <img> for a
     missing file renders as a broken image on GitHub and on the Marketplace page. -->

## Requirement: Shell Integration must be enabled

TruthLog is built entirely on VS Code's [Terminal Shell Integration API](https://code.visualstudio.com/docs/terminal/shell-integration). It cannot see a command, its exit code, or its output without it.

Check that this setting is **not** disabled (it's on by default):

```json
"terminal.integrated.shellIntegration.enabled": true
```

If it's off, TruthLog shows a one-time notification with a button to turn it back on. It will not silently record nothing and pretend everything is fine - if it can't see ground truth, it says so.

## What it does

- Records every command run in any VS Code integrated terminal: command text, exit code, timestamp, duration, working directory, and full stdout/stderr.
- Sidebar tree view (**TruthLog** icon in the Activity Bar) lists recent executions, newest first, colour-coded: 🟢 green = exit 0, 🔴 red = non-zero, ⚪ neutral = unknown.
- Click any entry to open its full raw output in a read-only editor tab.
- Right-click an entry and **Copy as Markdown** to put the whole record, header and raw output, on the clipboard in a fenced block, ready to paste back at an agent that claimed something else happened.
- Filter toggle to show failures only. Only non-zero exits count as failures; a command whose exit code was never reported stays out of that list, because unknown is not the same as failed.
- `TruthLog: Clear History` command from the Command Palette.

## Install

### From a `.vsix` file

1. Download the latest `.vsix` from the [Releases page](https://github.com/thegoodengineer/truthlog/releases).
2. In VS Code: Extensions view → `...` menu → **Install from VSIX...** → select the file.

   Or from the command line (replace with the filename you downloaded):

   ```bash
   code --install-extension truthlog-0.2.0.vsix
   ```

### From the Marketplace

Search for **TruthLog** in the Extensions view, or once published:

```bash
code --install-extension abhijeet.truthlog
```

## Configuration

| Setting | Default | Description |
| --- | --- | --- |
| `truthlog.maxEntries` | `50` | Maximum number of executions kept in history. Oldest entries are dropped first. |
| `truthlog.maxOutputBytes` | `102400` (100 KB) | Maximum bytes of output retained per command. Output beyond this is truncated and flagged. |

## Known limitations

**A command whose terminal you close mid-run is recorded as unknown.** VS Code fires no end event when a terminal is disposed while a command is still running, so there is no exit code to report. Rather than drop the command from history, which would make it look like nothing ran, TruthLog records what it captured with a neutral grey **unknown** row and a note in the output saying the terminal closed before the command finished. Cancelling a slow build or test run by closing its terminal is ordinary, and a history that quietly omitted those would be the exact failure this extension exists to prevent.

**Exact non-zero exit codes on PowerShell.** On a PowerShell-integrated terminal (the Windows default), VS Code's own `shellIntegration.ps1` computes the exit code it reports as `[int]!$global:?` - a 0/1 boolean derived from PowerShell's success flag, not `$LASTEXITCODE`. This means TruthLog reliably distinguishes **exit 0 (pass) from any non-zero (fail)** - the failure case this extension exists to catch - but a specific non-zero code (e.g. `3`, `127`) will display as `1` on PowerShell, because VS Code's own integration layer discards the real number before TruthLog ever sees it. Bash/zsh integration is not affected by this - `$?` there is the actual exit code. This is an upstream VS Code/PowerShell limitation, not something TruthLog can currently work around without injecting extra commands into your terminal, which it deliberately does not do.

**cmd.exe is not supported.** VS Code's shell integration is [documented as out of scope for `cmd.exe`](https://github.com/microsoft/vscode/issues/164646) - cmd.exe has no way to surface a previous command's exit code to the prompt at all, so shell integration never activates for it, regardless of the `terminal.integrated.shellIntegration.enabled` setting. TruthLog detects this per terminal (using VS Code's `terminal.state.shell` detection) and shows a one-time warning naming cmd.exe specifically when this happens, rather than leaving the sidebar silently empty. Switch the terminal to PowerShell, bash, zsh, or fish to use TruthLog.

## Privacy

Everything stays on your machine. History is kept in memory and persisted only to VS Code's local `workspaceState` (so it survives a window reload) - there is no cloud sync, no account, no telemetry, and no network call of any kind.

## Out of scope (v1)

TruthLog records raw ground truth; it does not parse or fact-check an AI agent's natural-language claims against that ground truth, sync across machines, or watch terminals outside VS Code.

## Development

```bash
npm install
npm run compile
npm test   # launches a real VS Code Extension Development Host and runs the integration suite
```

`npm test` downloads and caches a VS Code build the first time it runs. To reuse a copy you already have instead, point `TRUTHLOG_TEST_VSCODE_PATH` at its executable:

```bash
TRUTHLOG_TEST_VSCODE_PATH="/Applications/Visual Studio Code.app/Contents/MacOS/Electron" npm test
```

Both jobs run on every pull request via [GitHub Actions](.github/workflows/ci.yml): a build on Linux, Windows and macOS, and the integration suite under `xvfb` on Linux.

## License

[MIT](LICENSE) © Abhijeet
