import { access, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const tagline = "A captain's console for Firstmate.";

describe('release metadata', () => {
  it('uses the Quarterdeck product name and exact tagline', async () => {
    const packageJson = JSON.parse(await readFile(path.join(process.cwd(), 'package.json'), 'utf8')) as {
      productName: string;
      description: string;
      engines: { node: string };
      packageManager: string;
      scripts: { postinstall: string; 'verify:package': string };
    };
    const readme = await readFile(path.join(process.cwd(), 'README.md'), 'utf8');
    expect(packageJson.productName).toBe('Quarterdeck');
    expect(packageJson.description).toBe(tagline);
    expect(packageJson.engines.node).toBe('>=22.12.0');
    expect(packageJson.packageManager).toMatch(/^npm@11\./u);
    expect(packageJson.scripts.postinstall).toBe('node node_modules/electron/install.js');
    expect(packageJson.scripts['verify:package']).toBe('node scripts/verify-package.mjs');
    expect(readme).toContain('# Quarterdeck');
    expect(readme).toContain(tagline);
  });

  it('keeps bin/quarterdeck as the sole convenient source launcher', async () => {
    const launchers = await readdir(path.join(process.cwd(), 'bin'));
    expect(launchers).toEqual(['quarterdeck']);
    const launcher = await readFile(path.join(process.cwd(), 'bin', 'quarterdeck'), 'utf8');
    expect(launcher).toContain('exec npm run start -- -- "$@"');
  });

  it('hardens the macOS package metadata and preserves Forge command arguments', async () => {
    const forgeConfig = await readFile(path.join(process.cwd(), 'forge.config.js'), 'utf8');
    const forgeRunner = await readFile(path.join(process.cwd(), 'scripts', 'run-forge.mjs'), 'utf8');
    expect(forgeConfig).toContain('NSAllowsArbitraryLoads: false');
    expect(forgeConfig).toContain('NSAllowsLocalNetworking: true');
    for (const permission of [
      'NSAudioCaptureUsageDescription',
      'NSBluetoothAlwaysUsageDescription',
      'NSBluetoothPeripheralUsageDescription',
      'NSCameraUsageDescription',
      'NSMicrophoneUsageDescription',
    ]) expect(forgeConfig).toContain(permission);
    expect(forgeConfig).toContain("['--force', '--deep', '--sign', '-', appPath]");
    expect(forgeConfig).toContain('if (_forgeConfig.packagerConfig.osxSign)');
    expect(forgeRunner).toContain('[command, ...process.argv.slice(3)]');
  });

  it('ships every required guide and screenshot link', async () => {
    const documents = [
      'architecture.md',
      'user-guide.md',
      'adapter-development.md',
      'security.md',
      'limitations-and-roadmap.md',
      'traceability.md',
    ];
    await Promise.all(documents.map((name) => access(path.join(process.cwd(), 'docs', name))));
    const matrix = JSON.parse(await readFile(path.join(process.cwd(), 'scripts', 'screenshot-matrix.json'), 'utf8')) as Array<{ id: string }>;
    const readme = await readFile(path.join(process.cwd(), 'README.md'), 'utf8');
    for (const { id } of matrix) {
      const relativePath = `docs/assets/screenshots/${id}.png`;
      expect(readme).toContain(relativePath);
      expect((await stat(path.join(process.cwd(), relativePath))).size).toBeGreaterThan(10_000);
    }
  });
});
