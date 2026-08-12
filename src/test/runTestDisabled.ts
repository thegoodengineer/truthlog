import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { runTests } from '@vscode/test-electron';

/**
 * Separate entry point for the "shell integration disabled" checklist item.
 * That requires terminal.integrated.shellIntegration.enabled = false to
 * already be in effect BEFORE the extension activates, which --profile-temp
 * (a brand new, unconfigured profile) can't give us. So this pre-seeds a
 * throwaway user-data-dir's settings.json instead.
 */
async function main(): Promise<void> {
  try {
    const extensionDevelopmentPath = path.resolve(__dirname, '../../');
    const extensionTestsPath = path.resolve(__dirname, './suiteDisabled/index');

    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'truthlog-disabled-profile-'));
    const userDir = path.join(userDataDir, 'User');
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(
      path.join(userDir, 'settings.json'),
      JSON.stringify({ 'terminal.integrated.shellIntegration.enabled': false }, null, 2)
    );

    // See runTest.ts: optional, and only to skip the download.
    const vscodeExecutablePath = process.env.TRUTHLOG_TEST_VSCODE_PATH;

    await runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs: [
        '--disable-extensions',
        '--skip-welcome',
        '--skip-release-notes',
        `--user-data-dir=${userDataDir}`,
      ],
    });

    // VS Code can still hold handles inside the profile directory for a moment
    // after the host exits. On Windows that makes rmSync throw EPERM, which
    // fails a run whose tests all passed: exactly the kind of misreported exit
    // code this extension exists to catch. Retry briefly, and if the directory
    // still will not go, say so and leave it to the OS temp sweeper rather than
    // turning a clean run red.
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      console.warn(`Tests passed. Could not remove the temporary profile at ${userDataDir}: ${String(err)}`);
    }
  } catch (err) {
    console.error('Failed to run disabled-shell-integration test');
    console.error(err);
    process.exit(1);
  }
}

void main();
