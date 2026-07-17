import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

const roots: string[] = [];
const smokeModuleUrl = pathToFileURL(path.join(process.cwd(), 'scripts', 'smoke-opencode.mjs')).href;

interface Fixture {
  artifactsDirectory: string;
  capturePath: string;
  codeRoot: string;
  executable: string;
  signalPath: string;
}

interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  stdout: string;
}

function fakeExecutableSource(mode: string, version: string, capturePath: string, signalPath: string): string {
  return `#!/usr/bin/env node
const fs = require('node:fs');
const http = require('node:http');

const mode = ${JSON.stringify(mode)};
const version = ${JSON.stringify(version)};
const capturePath = ${JSON.stringify(capturePath)};
const signalPath = ${JSON.stringify(signalPath)};
let server;
let session;

fs.writeFileSync(capturePath, JSON.stringify({ env: process.env, pid: process.pid }));
process.on('SIGTERM', () => {
  fs.appendFileSync(signalPath, 'SIGTERM\\n');
  if (mode === 'timeout-ignore-term') return;
  if (server) server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 25).unref();
});

if (mode === 'early-exit') process.exit(17);
if (mode === 'timeout-ignore-term') setInterval(() => undefined, 1_000);
if (mode === 'overflow') {
  process.stdout.write('x'.repeat(70_000));
  setInterval(() => undefined, 1_000);
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  response.end(body);
}

if (mode === 'server') {
  server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/api/event') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      response.write('data: {"type":"server.connected","data":{"ready":true}}\\n\\n');
      return;
    }
    if (url.pathname === '/global/health') return sendJson(response, 200, { healthy: true, version });
    if (url.pathname === '/api/health') return sendJson(response, 200, { healthy: true });
    if (request.method === 'POST' && url.pathname === '/api/session') {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        session = JSON.parse(body);
        sendJson(response, 200, { data: session });
      });
      return;
    }
    if (url.pathname === '/api/session/active') return sendJson(response, 200, { data: {} });
    if (url.pathname.endsWith('/message')) return sendJson(response, 200, { data: [] });
    if (url.pathname.endsWith('/interrupt')) return sendJson(response, 200, { data: true });
    if (url.pathname.startsWith('/api/session/') && session) return sendJson(response, 200, { data: session });
    sendJson(response, 404, { error: 'not found' });
  });
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    console.log('opencode server listening http://127.0.0.1:' + address.port);
  });
}
`;
}

async function makeFixture(mode: string, version = '1.18.3'): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quarterdeck-smoke-script-'));
  roots.push(root);
  const codeRoot = path.join(root, 'firstmate-code');
  await mkdir(path.join(codeRoot, 'bin'), { recursive: true });
  await writeFile(path.join(codeRoot, 'bin', 'fm-fleet-snapshot.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const artifactsDirectory = path.join(root, 'artifacts');
  const capturePath = path.join(root, 'child.json');
  const signalPath = path.join(root, 'signals.log');
  const executable = mode === 'spawn-error' ? path.join(root, 'executable-directory') : path.join(root, 'fake-opencode');
  if (mode === 'spawn-error') {
    await mkdir(executable);
  } else {
    await writeFile(executable, fakeExecutableSource(mode, version, capturePath, signalPath), { mode: 0o700 });
    await chmod(executable, 0o700);
  }
  return { artifactsDirectory, capturePath, codeRoot, executable, signalPath };
}

async function runSmoke(fixture: Fixture, startupTimeoutMs = 1_000): Promise<RunResult> {
  const source = `
    import { runSmoke } from ${JSON.stringify(smokeModuleUrl)};
    try {
      await runSmoke({
        environment: process.env,
        artifactsDirectory: process.env.QUARTERDECK_TEST_ARTIFACTS,
        startupTimeoutMs: ${startupTimeoutMs},
        terminationGraceMs: 100,
        killWaitMs: 100,
      });
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', source], {
    env: {
      PATH: process.env.PATH ?? '',
      HOME: '/ambient/home-must-not-cross',
      TMPDIR: '/ambient/tmp-must-not-cross',
      XDG_CONFIG_HOME: '/ambient/xdg-must-not-cross',
      FM_HOME: '/ambient/firstmate-must-not-cross',
      OPENAI_API_KEY: 'openai-canary-must-not-cross',
      ANTHROPIC_API_KEY: 'anthropic-canary-must-not-cross',
      QUARTERDECK_REAL_OPENCODE_SMOKE: '1',
      QUARTERDECK_FIRSTMATE_ROOT: fixture.codeRoot,
      QUARTERDECK_OPENCODE_EXECUTABLE: fixture.executable,
      QUARTERDECK_TEST_ARTIFACTS: fixture.artifactsDirectory,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  let stdout = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });

  return new Promise((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, 5_000);
    child.once('error', reject);
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error('Hermetic smoke test process exceeded 5 seconds.'));
      else resolve({ code, signal, stderr, stdout });
    });
  });
}

function expectProcessGone(pid: number): void {
  let alive = true;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false;
    else throw error;
  }
  expect(alive).toBe(false);
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('real OpenCode smoke script', () => {
  it('matches the production OpenCode version floor', async () => {
    const versions = ['1.18.2', '1.18.3', 'v1.18.3', 'OpenCode 1.42.0', '2.0.0', '1.18.3-beta', 'unknown'];
    const source = `
      import { supportedOpenCodeVersion } from ${JSON.stringify(smokeModuleUrl)};
      console.log(JSON.stringify(${JSON.stringify(versions)}.map(supportedOpenCodeVersion)));
    `;
    const child = spawn(process.execPath, ['--input-type=module', '--eval', source], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let stdout = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    const [code] = await once(child, 'close') as [number];

    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(JSON.parse(stdout)).toEqual([false, true, true, true, false, false, false]);
  });

  it('creates a private artifacts parent, isolates the child, and reports only qualified coverage', async () => {
    const fixture = await makeFixture('server');
    const result = await runSmoke(fixture);

    expect(result).toMatchObject({ code: 0, signal: null, stderr: '' });
    expect(JSON.parse(result.stdout)).toMatchObject({
      server: 'ok',
      version: '1.18.3',
      structuredEvents: 'frame-reconnect-ok',
      providerMessage: 'not-run',
      pluginHosting: 'not-qualified',
    });
    expect((await stat(fixture.artifactsDirectory)).mode & 0o777).toBe(0o700);
    expect(await readdir(fixture.artifactsDirectory)).toEqual([]);

    const captured = JSON.parse(await readFile(fixture.capturePath, 'utf8')) as {
      env: Record<string, string>;
      pid: number;
    };
    expect(captured.env).toMatchObject({
      FM_ROOT_OVERRIDE: fixture.codeRoot,
      HOME: expect.stringMatching(/\/user-home$/u),
      TMPDIR: expect.stringMatching(/\/tmp$/u),
      XDG_CONFIG_HOME: expect.stringMatching(/\/xdg-config$/u),
      XDG_CACHE_HOME: expect.stringMatching(/\/xdg-cache$/u),
      XDG_DATA_HOME: expect.stringMatching(/\/xdg-data$/u),
      FM_HOME: expect.stringMatching(/\/firstmate-home$/u),
    });
    expect(captured.env.FM_PROJECTS_OVERRIDE).toBe(path.join(captured.env.FM_HOME!, 'projects'));
    expect(captured.env.OPENAI_API_KEY).toBeUndefined();
    expect(captured.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(captured.env.HOME).not.toContain('ambient');
    expect(await readFile(fixture.signalPath, 'utf8')).toContain('SIGTERM');
    expectProcessGone(captured.pid);
  });

  it('uses the production 1.x support floor and rejects an incompatible running server', async () => {
    const fixture = await makeFixture('server', '2.0.0');
    const result = await runSmoke(fixture);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('requires a verified OpenCode 1.x version at or above 1.18.3');
    expect(await readdir(fixture.artifactsDirectory)).toEqual([]);
    expect(await readFile(fixture.signalPath, 'utf8')).toContain('SIGTERM');
    const captured = JSON.parse(await readFile(fixture.capturePath, 'utf8')) as { pid: number };
    expectProcessGone(captured.pid);
  });

  it.each([
    ['early exit', 'early-exit', 'exited before readiness', 1_000],
    ['startup output overflow', 'overflow', 'startup output exceeded the smoke limit', 1_000],
    ['startup timeout with ignored SIGTERM', 'timeout-ignore-term', 'did not report a loopback endpoint', 500],
    ['spawn error', 'spawn-error', 'EACCES', 1_000],
  ])('bounds and cleans up after %s', async (_label, mode, message, timeout) => {
    const fixture = await makeFixture(mode);
    const result = await runSmoke(fixture, timeout);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(await readdir(fixture.artifactsDirectory)).toEqual([]);
    if (mode === 'overflow' || mode === 'timeout-ignore-term') {
      expect(await readFile(fixture.signalPath, 'utf8')).toContain('SIGTERM');
      const captured = JSON.parse(await readFile(fixture.capturePath, 'utf8')) as { pid: number };
      expectProcessGone(captured.pid);
    }
  });
});
