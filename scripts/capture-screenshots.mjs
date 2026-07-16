import { spawn } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'artifacts', 'screenshots');
const stateRoot = path.join(root, 'artifacts', 'screenshot-state');
const platform = process.platform === 'darwin' ? 'darwin' : process.platform;
const arch = process.arch;
const executable =
  process.platform === 'darwin'
    ? path.join(root, 'out', `Quarterdeck-${platform}-${arch}`, 'Quarterdeck.app', 'Contents', 'MacOS', 'Quarterdeck')
    : path.join(root, 'out', `Quarterdeck-${platform}-${arch}`, 'Quarterdeck');

const scenarios = [
  { name: 'idle', theme: 'light' },
  { name: 'two-workers', theme: 'dark' },
  { name: 'needs-attention', theme: 'light' },
];
await rm(output, { recursive: true, force: true });
await rm(stateRoot, { recursive: true, force: true });
await mkdir(output, { recursive: true, mode: 0o700 });
await mkdir(stateRoot, { recursive: true, mode: 0o700 });

for (const scenario of scenarios) {
  const dataRoot = path.join(stateRoot, scenario.name);
  const screenshot = path.join(output, `${scenario.name}.png`);
  await mkdir(dataRoot, { recursive: true, mode: 0o700 });
  await new Promise((resolve, reject) => {
    const child = spawn(
      executable,
      [
        '--demo',
        `--scenario=${scenario.name}`,
        `--screenshot-theme=${scenario.theme}`,
        `--quarterdeck-data-dir=${dataRoot}`,
        `--capture-screenshot=${screenshot}`,
      ],
      { cwd: root, stdio: 'inherit', env: { ...process.env, TZ: 'UTC', LANG: 'en_US.UTF-8' } },
    );
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Screenshot ${scenario.name} failed (${signal ?? code ?? 'unknown'})`));
    });
  });
}

console.log(`Quarterdeck window screenshots written to ${path.relative(root, output)}`);
