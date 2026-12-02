// Runs the Android Gradle wrapper by explicit path on any OS. A bare `gradlew` depends on the shell searching the
// current directory, which Windows disables when NoDefaultCurrentDirectoryInExePath is set.
// Usage: node apps/mobile/scripts/gradlew.mjs <gradle args...>
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const androidDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'android');
const windows = process.platform === 'win32';
const wrapper = join(androidDir, windows ? 'gradlew.bat' : 'gradlew');
const result = spawnSync(wrapper, process.argv.slice(2), {
  cwd: androidDir,
  stdio: 'inherit',
  shell: windows,
});
process.exit(result.status ?? 1);
