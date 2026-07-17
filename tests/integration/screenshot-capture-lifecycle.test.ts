import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error The executable helper is intentionally plain ESM JavaScript.
import { captureScreenshots, recoverReleaseSet, replaceReleaseSet } from '../../scripts/capture-screenshots.mjs';

interface ScreenshotCase {
  id: string;
  scenario: string;
  theme: 'light' | 'dark';
  width: number;
  height: number;
}

const temporaryRoots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quarterdeck-screenshot-lifecycle-'));
  temporaryRoots.push(root);
  return root;
}

async function fakeExecutable(root: string): Promise<string> {
  const executable = path.join(root, 'fake-quarterdeck.mjs');
  const pngModule = pathToFileURL(createRequire(import.meta.url).resolve('pngjs')).href;
  await writeFile(
    executable,
    `#!/usr/bin/env node
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pngjs from ${JSON.stringify(pngModule)};

const { PNG } = pngjs;

const value = (name) => process.argv.find((argument) => argument.startsWith(\`--\${name}=\`))?.slice(name.length + 3);
const scenario = value('scenario');
if (!process.argv.includes('--demo')) process.exit(31);
if (scenario === 'failure') process.exit(32);
if (scenario === 'timeout') setInterval(() => {}, 1_000);

const output = value('capture-screenshot');
const roots = [value('quarterdeck-data-dir'), value('user-data-dir')];
if (!output || roots.some((item) => !item)) process.exit(33);
for (const item of roots) {
  const details = await stat(item);
  if ((details.mode & 0o777) !== 0o700) process.exit(34);
}

const width = Number(value('screenshot-width'));
const height = Number(value('screenshot-height'));
const bitmapWidth = scenario === 'wrong-size' ? width + 1 : width;
await mkdir(path.dirname(output), { recursive: true });
if (scenario === 'corrupt') await writeFile(output, Buffer.from('not a complete PNG'), { mode: 0o600 });
else {
  const image = new PNG({ width: bitmapWidth, height });
  image.data.fill(0xff);
  await writeFile(output, PNG.sync.write(image), { mode: 0o600 });
}
`,
    { mode: 0o700 },
  );
  await chmod(executable, 0o700);
  return executable;
}

function screenshot(id: string, scenario = id): ScreenshotCase {
  return { id, scenario, theme: 'light', width: 760, height: 600 };
}

async function seedReleaseSet(output: string): Promise<string> {
  await mkdir(output, { recursive: true });
  const marker = path.join(output, 'existing-release.txt');
  await writeFile(marker, 'keep this release\n');
  return marker;
}

async function expectNoStagingDirectories(output: string): Promise<void> {
  const entries = await readdir(path.dirname(output));
  expect(entries.filter((entry) => entry.startsWith('.quarterdeck-screenshot-capture-'))).toEqual([]);
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('packaged screenshot capture lifecycle', () => {
  it('publishes the complete validated matrix in one replacement', async () => {
    const root = await temporaryRoot();
    const output = path.join(root, 'release', 'screenshots');
    const marker = await seedReleaseSet(output);
    const executable = await fakeExecutable(root);

    await captureScreenshots({
      root,
      output,
      executable,
      scenarios: [screenshot('first'), screenshot('second')],
      timeoutMs: 2_000,
      settleDelayMs: 0,
    });

    expect((await readdir(output)).sort()).toEqual(['first.png', 'second.png']);
    await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expectNoStagingDirectories(output);
  });

  it('keeps the prior release set when any scenario fails', async () => {
    const root = await temporaryRoot();
    const output = path.join(root, 'release', 'screenshots');
    const marker = await seedReleaseSet(output);
    const executable = await fakeExecutable(root);

    await expect(
      captureScreenshots({
        root,
        output,
        executable,
        scenarios: [screenshot('first'), screenshot('failure')],
        timeoutMs: 2_000,
        settleDelayMs: 0,
      }),
    ).rejects.toThrow('Screenshot failure failed (32)');

    expect(await readFile(marker, 'utf8')).toBe('keep this release\n');
    expect(await readdir(output)).toEqual(['existing-release.txt']);
    await expectNoStagingDirectories(output);
  });

  it('kills a hung capture at the timeout without replacing the prior release set', async () => {
    const root = await temporaryRoot();
    const output = path.join(root, 'release', 'screenshots');
    const marker = await seedReleaseSet(output);
    const executable = await fakeExecutable(root);

    await expect(
      captureScreenshots({
        root,
        output,
        executable,
        scenarios: [screenshot('hung', 'timeout')],
        timeoutMs: 100,
        settleDelayMs: 0,
      }),
    ).rejects.toThrow('Screenshot hung timed out after 100ms');

    expect(await readFile(marker, 'utf8')).toBe('keep this release\n');
    await expectNoStagingDirectories(output);
  });

  it('rejects a successful process that writes the wrong bitmap size', async () => {
    const root = await temporaryRoot();
    const output = path.join(root, 'release', 'screenshots');
    const marker = await seedReleaseSet(output);
    const executable = await fakeExecutable(root);

    await expect(
      captureScreenshots({
        root,
        output,
        executable,
        scenarios: [screenshot('invalid-bitmap', 'wrong-size')],
        timeoutMs: 2_000,
        settleDelayMs: 0,
      }),
    ).rejects.toThrow('Screenshot invalid-bitmap bitmap was 761x600; expected 760x600.');

    expect(await readFile(marker, 'utf8')).toBe('keep this release\n');
    await expectNoStagingDirectories(output);
  });

  it('rejects a corrupt PNG even when the capture process exits successfully', async () => {
    const root = await temporaryRoot();
    const output = path.join(root, 'release', 'screenshots');
    const marker = await seedReleaseSet(output);
    const executable = await fakeExecutable(root);

    await expect(
      captureScreenshots({
        root,
        output,
        executable,
        scenarios: [screenshot('corrupt-image', 'corrupt')],
        timeoutMs: 2_000,
        settleDelayMs: 0,
      }),
    ).rejects.toThrow('Screenshot corrupt-image did not produce a valid PNG.');

    expect(await readFile(marker, 'utf8')).toBe('keep this release\n');
    await expectNoStagingDirectories(output);
  });

  it('rolls back a failed publication and recovers a crash-stable backup', async () => {
    const root = await temporaryRoot();
    const output = path.join(root, 'release', 'screenshots');
    const marker = await seedReleaseSet(output);
    const staged = path.join(root, 'staged');
    await mkdir(staged, { recursive: true });
    await writeFile(path.join(staged, 'new.png'), 'new release\n');
    let renameCalls = 0;
    const failSecondRename = async (source: string, destination: string) => {
      renameCalls += 1;
      if (renameCalls === 2) throw Object.assign(new Error('injected publication failure'), { code: 'EIO' });
      await rename(source, destination);
    };

    await expect(replaceReleaseSet(staged, output, failSecondRename)).rejects.toThrow('injected publication failure');
    expect(await readFile(marker, 'utf8')).toBe('keep this release\n');
    await expect(readFile(`${output}.previous`, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    await rename(output, `${output}.previous`);
    await recoverReleaseSet(output);
    expect(await readFile(marker, 'utf8')).toBe('keep this release\n');
  });
});
