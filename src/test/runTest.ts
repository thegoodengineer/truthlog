import * as path from 'path';
import { runTests } from '@vscode/test-electron';

/**
 * Entry point for `npm test`. Launches a real VS Code Extension Development
 * Host (reusing the machine's existing VS Code install to avoid downloading
 * a second copy) and runs the Mocha suite in src/test/suite against it.
 */
async function main(): Promise<void> {
  try {
    const extensionDevelopmentPath = path.resolve(__dirname, '../../');
    const extensionTestsPath = path.resolve(__dirname, './suite/index');

    // Reuse the locally installed VS Code instead of downloading one.
    const vscodeExecutablePath =
      process.env.TRUTHLOG_TEST_VSCODE_PATH ??
      'C:\\Users\\meeta\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe';

    await runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath,
      extensionTestsPath,
      // --profile-temp: isolate this run in a disposable profile so test-only
      // config.update(..., Global) calls (maxEntries/maxOutputBytes) never
      // touch the developer's real VS Code settings.
      launchArgs: ['--disable-extensions', '--skip-welcome', '--skip-release-notes', '--profile-temp'],
    });
  } catch (err) {
    console.error('Failed to run tests');
    console.error(err);
    process.exit(1);
  }
}

void main();
