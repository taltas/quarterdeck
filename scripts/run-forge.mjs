import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const command = process.argv[2];
if (!['package', 'make'].includes(command)) {
  console.error('Usage: node scripts/run-forge.mjs <package|make>');
  process.exit(2);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npm = spawnSync('npm', ['--version'], { encoding: 'utf8' });
if (npm.status !== 0) {
  console.error('Unable to determine the installed npm version.');
  process.exit(npm.status ?? 1);
}

const forge = path.join(root, 'node_modules', '.bin', 'electron-forge');
const result = spawnSync(forge, [command, ...process.argv.slice(3)], {
  cwd: root,
  env: {
    ...process.env,
    npm_config_user_agent: `npm/${npm.stdout.trim()} node/${process.version.slice(1)} ${process.platform} ${process.arch} workspaces/false`,
  },
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
