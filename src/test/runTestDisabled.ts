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

    const vscodeExecutablePath =
      process.env.TRUTHLOG_TEST_VSCODE_PATH ??
      'C:\\Users\\meeta\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe';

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

    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch (err) {
    console.error('Failed to run disabled-shell-integration test');
    console.error(err);
    process.exit(1);
  }
}

void main();
