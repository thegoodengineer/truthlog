import * as path from 'path';
import { runTests } from '@vscode/test-electron';

/**
 * Entry point for `npm test`. Launches a real VS Code Extension Development
 * Host and runs the Mocha suite in src/test/suite against it.
 */
async function main(): Promise<void> {
  try {
    const extensionDevelopmentPath = path.resolve(__dirname, '../../');
    const extensionTestsPath = path.resolve(__dirname, './suite/index');

    // Set TRUTHLOG_TEST_VSCODE_PATH to reuse an existing VS Code install and
    // skip the download. Left undefined, @vscode/test-electron downloads and
    // caches a build itself, which is what a fresh clone and CI both need.
    const vscodeExecutablePath = process.env.TRUTHLOG_TEST_VSCODE_PATH;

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
